//! F8-T5: a shop's webhook reaches the sync through the inbound hook
//! (`POST /api/v1/hooks/{name}` with a `shop_sync` handler). A signed call is
//! accepted once; its replay is refused (409) and queues nothing more; the
//! processed event queues one `shop_sync` job for the connection. An unsigned
//! or wrongly signed call is 401 and queues nothing.
//!
//! That one queued sync makes one order however often it runs is
//! `shop_sync.rs` (`a_shop_order_synced_twice_is_one_order`): the job reads
//! the shop from its cursor and upserts by source id. The job's fetch calls
//! the real platform, so it is not run here.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use base64::Engine as _;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use uuid::Uuid;

const SECRET: &str = "shop-webhook-test-secret";

const PACKS: [&str; 8] = [
    "crm",
    "sales",
    "finance",
    "regions",
    "vendor-supplier",
    "contract-management",
    "billing",
    "fulfilment",
];

fn order_body() -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../attome-integration/tests/fixtures/shop/shopify_order.json");
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn sign(body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(body);
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}

/// A Shopify connection and a hook that syncs it; returns (connection, hook name).
async fn connection_and_hook(app: &TestApp) -> (Uuid, String) {
    app.install_packs(&PACKS).await;
    // The app registers the sync job (`attome::jobs::SHOP_SYNC`); this binary
    // stands in for it, so the hook can queue one. The job itself is not run.
    let _ = attome_core::jobs::JOB_TYPES.register(
        attome_jobs::JobType::new(attome_sales::shop_run::JOB, 1),
        |_state: attome_core::EngineState, _job: attome_jobs::RegisteredJob| async move {
            Ok::<(), attome_jobs::registry::BoxError>(())
        },
    );
    let (status, connection) = app
        .request(
            Method::POST,
            "/api/v1/shop_connection",
            Some(json!({
                "name": format!("Webhook shop {}", Uuid::now_v7().simple()),
                "platform": "shopify",
                "status": "active",
                "sync_orders": true,
            })),
        )
        .await;
    assert!(
        status.is_success(),
        "create the connection: {status} {connection}"
    );
    let connection_id = Uuid::parse_str(connection["id"].as_str().unwrap()).unwrap();

    let name = format!("shop-{}", Uuid::now_v7().simple());
    let (status, hook) = app
        .request(
            Method::POST,
            "/api/v1/admin/inbound-hooks",
            Some(json!({
                "name": name,
                "auth": { "kind": "hmac", "preset": "shopify" },
                "secret": SECRET,
                "handler": { "type": "shop_sync", "connection": connection_id },
                "run_as": app.admin.id,
            })),
        )
        .await;
    assert!(status.is_success(), "create the hook: {status} {hook}");
    (connection_id, name)
}

async fn deliver(app: &TestApp, name: &str, headers: &[(&str, &str)]) -> (StatusCode, Value) {
    let mut all = vec![("content-type", "application/json")];
    all.extend_from_slice(headers);
    app.request_public(
        Method::POST,
        &format!("/api/v1/hooks/{name}"),
        &all,
        order_body(),
    )
    .await
}

async fn events(app: &TestApp, name: &str) -> Vec<Uuid> {
    sqlx::query_scalar(
        "SELECT e.id FROM inbound_hook_event e JOIN inbound_hook h ON h.id = e.hook_id \
          WHERE h.name = $1 ORDER BY e.received_at, e.id",
    )
    .bind(name)
    .fetch_all(app.db())
    .await
    .unwrap()
}

async fn sync_jobs(app: &TestApp, connection: Uuid) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM apalis.jobs WHERE dedup_key = $1")
        .bind(format!("shop-sync:{connection}"))
        .fetch_one(app.db())
        .await
        .unwrap()
}

// feature: F8
// op: call_inbound_hook
#[test]
fn replayed_webhook_creates_one_order() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let (connection, name) = connection_and_hook(&app).await;
        let body = order_body();
        let signature = sign(&body);
        let delivery = format!("wh-{}", Uuid::now_v7().simple());
        let headers = [
            ("x-shopify-hmac-sha256", signature.as_str()),
            ("x-shopify-webhook-id", delivery.as_str()),
        ];

        let (first, accepted) = deliver(&app, &name, &headers).await;
        assert_eq!(first, StatusCode::ACCEPTED, "{accepted}");
        let (replay, refused) = deliver(&app, &name, &headers).await;
        assert_eq!(
            replay,
            StatusCode::CONFLICT,
            "a replay is refused: {refused}"
        );

        let received = events(&app, &name).await;
        assert_eq!(received.len(), 1, "one inbox event for two deliveries");
        attome_api::inbound_hooks::process_event(&app.state, received[0])
            .await
            .expect("the event is processed");
        assert_eq!(sync_jobs(&app, connection).await, 1, "one sync queued");

        // A second, distinct delivery while that sync waits queues no second one.
        let other = format!("wh-{}", Uuid::now_v7().simple());
        let (status, _) = deliver(
            &app,
            &name,
            &[
                ("x-shopify-hmac-sha256", signature.as_str()),
                ("x-shopify-webhook-id", other.as_str()),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED);
        let received = events(&app, &name).await;
        assert_eq!(received.len(), 2);
        attome_api::inbound_hooks::process_event(&app.state, received[1])
            .await
            .expect("the second event is processed");
        assert_eq!(
            sync_jobs(&app, connection).await,
            1,
            "a waiting sync is not queued twice"
        );
    });
}

// feature: F8
// negative: call_inbound_hook
#[test]
fn unsigned_webhook_is_401() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let (connection, name) = connection_and_hook(&app).await;
        let delivery = format!("wh-{}", Uuid::now_v7().simple());

        let (unsigned, _) =
            deliver(&app, &name, &[("x-shopify-webhook-id", delivery.as_str())]).await;
        assert_eq!(unsigned, StatusCode::UNAUTHORIZED);

        let wrong = sign(b"another body");
        let (forged, _) = deliver(
            &app,
            &name,
            &[
                ("x-shopify-hmac-sha256", wrong.as_str()),
                ("x-shopify-webhook-id", delivery.as_str()),
            ],
        )
        .await;
        assert_eq!(forged, StatusCode::UNAUTHORIZED);

        assert!(
            events(&app, &name).await.is_empty(),
            "nothing reached the inbox"
        );
        assert_eq!(sync_jobs(&app, connection).await, 0, "nothing queued");
    });
}
