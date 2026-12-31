//! F7-T1: the portal shop. Only orderable products marked sold on the portal
//! with a price for the account are on sale; a cart holds quantities, not
//! prices; checkout writes a draft order re-priced now, and asks for
//! approval above the limit.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_sales::commerce::{cart, catalogue, checkout, orders, set_line};
use attome_testapp::TestApp;
use attome_types::AppError;
use axum::http::Method;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use uuid::Uuid;

const PACKS: [&str; 7] = [
    "crm",
    "sales",
    "finance",
    "regions",
    "vendor-supplier",
    "contract-management",
    "billing",
];

async fn install(app: &TestApp) {
    for pack in PACKS {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packs")
            .join(pack)
            .join("changesets");
        let mut files: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .collect();
        files.sort();
        for file in &files {
            let value: Value =
                serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
            attome_api::changeset::boot::apply_pack_document(&app.state, &value)
                .await
                .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
        }
    }
}

async fn set(app: &TestApp, key: &str, value: Value) {
    let (status, body) = app
        .request(
            Method::PUT,
            &format!("/api/v1/admin/settings/{key}"),
            Some(json!({ "scope": "deployment", "value": value })),
        )
        .await;
    assert!(status.is_success(), "{key}: {status} {body}");
}

/// An account, a product on sale at 100 SAR on the active list, and one
/// that is orderable but not sold on the portal; returns (account, on sale,
/// hidden).
async fn shop(app: &TestApp) -> (Uuid, Uuid, Uuid) {
    let account: Uuid =
        sqlx::query_scalar("INSERT INTO account (name) VALUES ('Buyer') RETURNING id")
            .fetch_one(app.db())
            .await
            .unwrap();
    let mut products = Vec::new();
    for (name, visible) in [("Widget", true), ("Hidden part", false)] {
        let product: Uuid = sqlx::query_scalar(
            "INSERT INTO product (name, sku, is_orderable, portal_visible) \
             VALUES ($1, $1, true, $2) RETURNING id",
        )
        .bind(name)
        .bind(visible)
        .fetch_one(app.db())
        .await
        .unwrap();
        products.push(product);
    }
    let list: Uuid = sqlx::query_scalar(
        "INSERT INTO price_list (name, currency, is_active_list) VALUES ('Retail', 'SAR', true) \
         RETURNING id",
    )
    .fetch_one(app.db())
    .await
    .unwrap();
    for product in &products {
        sqlx::query(
            "INSERT INTO price_list_item (price_list_ref, product_ref, price) VALUES ($1, $2, 100)",
        )
        .bind(list)
        .bind(product)
        .execute(app.db())
        .await
        .unwrap();
    }
    (account, products[0], products[1])
}

// feature: F8
#[test]
fn the_shop_is_off_until_commerce_enabled_is_set() {
    // F8-T12: every portal shop route answers 404 unless this is on
    // (`attome_portal::router::commerce::shopper`), and it defaults to off.
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app).await;
        // The app is shared with the other tests, which turn the shop on, so
        // "off by default" is the catalogue's default, not the live value.
        let descriptor = attome_core::setting_registry()
            .get("commerce.enabled")
            .expect("commerce.enabled is in the catalogue");
        assert_eq!((descriptor.default)(), json!(false), "off by default");
        set(&app, "commerce.enabled", json!(false)).await;
        assert!(!attome_sales::commerce::enabled(&app.state), "off");
        set(&app, "commerce.enabled", json!(true)).await;
        assert!(attome_sales::commerce::enabled(&app.state));
        set(&app, "commerce.enabled", json!(false)).await;
        assert!(!attome_sales::commerce::enabled(&app.state), "off again");
    });
}

// feature: F7
#[test]
fn only_products_on_sale_reach_the_cart() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app).await;
        set(&app, "commerce.enabled", json!(true)).await;
        let (account, on_sale, hidden) = shop(&app).await;
        let portal_user = Uuid::now_v7();

        // Other tests on the shared app add products of their own, so this
        // one checks its own two.
        let listed = catalogue(&app.state, account, None).await.unwrap();
        assert!(listed.iter().any(|p| p.product_id == on_sale), "{listed:?}");
        assert!(listed.iter().all(|p| p.product_id != hidden), "{listed:?}");

        let refused = set_line(&app.state, portal_user, account, hidden, Decimal::from(1)).await;
        assert!(matches!(refused, Err(AppError::NotFound)), "{refused:?}");

        let cart_now = set_line(&app.state, portal_user, account, on_sale, Decimal::from(3))
            .await
            .unwrap();
        assert_eq!(cart_now.lines.len(), 1);
        assert_eq!(
            Decimal::from_str_exact(&cart_now.total).unwrap(),
            Decimal::from(300)
        );
        assert!(cart_now.can_check_out);

        let emptied = set_line(&app.state, portal_user, account, on_sale, Decimal::ZERO)
            .await
            .unwrap();
        assert!(emptied.lines.is_empty());
    });
}

// feature: F7
// regression: the 101st product was left out of the basket without a word.
#[test]
fn a_full_basket_says_so() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app).await;
        set(&app, "commerce.enabled", json!(true)).await;
        let (account, held, _) = shop(&app).await;
        let (_, another, _) = shop(&app).await;
        let shopper = Uuid::now_v7();
        let basket = set_line(&app.state, shopper, account, held, Decimal::ONE)
            .await
            .unwrap()
            .cart_id;
        sqlx::query(
            "INSERT INTO commerce_cart_line (cart_id, product_id, quantity) \
             SELECT $1, gen_random_uuid(), 1 FROM generate_series(2, $2)",
        )
        .bind(basket)
        .bind(attome_sales::commerce::MAX_LINES)
        .execute(app.db())
        .await
        .unwrap();

        let refused = set_line(&app.state, shopper, account, another, Decimal::ONE).await;
        assert!(
            matches!(refused, Err(AppError::Translated { .. })),
            "{refused:?}"
        );
        // What it holds already can still change.
        let changed = set_line(&app.state, shopper, account, held, Decimal::from(4))
            .await
            .unwrap();
        let line = changed.lines.iter().find(|l| l.product_id == held);
        assert_eq!(line.map(|l| l.quantity.as_str()), Some("4"));
    });
}

// feature: F7
#[test]
fn checkout_makes_a_draft_order_and_asks_approval_above_the_limit() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app).await;
        set(&app, "commerce.enabled", json!(true)).await;
        set(&app, "commerce.approval_limit", json!(250)).await;
        let (account, on_sale, _) = shop(&app).await;
        let portal_user = Uuid::now_v7();
        set_line(&app.state, portal_user, account, on_sale, Decimal::from(3))
            .await
            .unwrap();
        let service = attome_security::resolve_uncached(app.db(), app.admin.id)
            .await
            .unwrap();

        let done = checkout(
            &app.state,
            &service,
            "portal user p6",
            portal_user,
            account,
            None,
            None,
        )
        .await
        .unwrap();
        assert!(done.needs_approval, "345 is above the 250 limit");
        assert_eq!(
            Decimal::from_str_exact(&done.total).unwrap(),
            Decimal::from(345),
            "what the customer pays: 300 and the VAT on it"
        );
        let sums: Vec<Option<String>> = sqlx::query_scalar(
            "SELECT ARRAY[subtotal::text, tax_total::text, grand_total::text] \
               FROM \"order\" WHERE id = $1",
        )
        .bind(done.order_id)
        .fetch_one(app.db())
        .await
        .unwrap();
        let sums: Vec<f64> = sums
            .into_iter()
            .map(|sum| sum.unwrap().parse().unwrap())
            .collect();
        assert_eq!(sums, [300.0, 45.0, 345.0], "the order is added up");
        let (status, owner): (Option<String>, Option<Uuid>) =
            sqlx::query_as("SELECT status::text, account_ref FROM \"order\" WHERE id = $1")
                .bind(done.order_id)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(status.as_deref(), Some("draft"));
        assert_eq!(owner, Some(account));
        let lines: i64 = sqlx::query_scalar("SELECT count(*) FROM order_line WHERE order_ref = $1")
            .bind(done.order_id)
            .fetch_one(app.db())
            .await
            .unwrap();
        assert_eq!(lines, 1);

        // The cart is closed: checking out again finds nothing to order.
        let again = checkout(
            &app.state,
            &service,
            "portal user p6",
            portal_user,
            account,
            None,
            None,
        )
        .await;
        assert!(
            matches!(again, Err(AppError::Translated { .. })),
            "{again:?}"
        );
        assert!(
            cart(&app.state, portal_user, account)
                .await
                .unwrap()
                .cart_id
                .is_none()
        );
    });
}

/// One GET through the portal router with no credential.
async fn portal_get(router: &axum::Router, path: &str) -> axum::http::StatusCode {
    tower::ServiceExt::oneshot(
        router.clone(),
        axum::http::Request::builder()
            .uri(path)
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await
    .unwrap()
    .status()
}

// feature: F8
#[test]
fn no_shop_route_answers_while_the_shop_is_off() {
    // F8-T12: with commerce.enabled off every shop route is 404 before it
    // looks at the caller, so the shop's existence does not show; on, the
    // signed-in routes ask for a sign-in and the public ones answer.
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app).await;
        let (_, on_sale, _) = shop(&app).await;
        let keyword = format!("shop{}", &Uuid::now_v7().simple().to_string()[..10]);
        sqlx::query(
            "INSERT INTO webportal (name, keyword, portal_type, is_enabled) \
             VALUES ('Shop', $1, 'authenticated', true)",
        )
        .bind(&keyword)
        .execute(app.db())
        .await
        .unwrap();
        // The app is shared, and other tests leave the shop on.
        set(&app, "commerce.enabled", json!(false)).await;
        let router = app.portal_router();
        let signed_in = ["catalogue", "cart", "orders"];
        let public = [
            "shipping?country=SA".to_owned(),
            format!("products/{on_sale}/reviews"),
        ];

        for route in signed_in
            .iter()
            .map(|r| (*r).to_owned())
            .chain(public.clone())
        {
            let path = format!("/{keyword}/api/v1/shop/{route}");
            assert_eq!(portal_get(&router, &path).await, 404, "off: {path}");
        }
        let guest = format!("/{keyword}/api/v1/shop/guest/catalogue");
        assert_eq!(portal_get(&router, &guest).await, 404, "off: {guest}");

        set(&app, "commerce.enabled", json!(true)).await;
        for route in signed_in {
            let path = format!("/{keyword}/api/v1/shop/{route}");
            assert_eq!(
                portal_get(&router, &path).await,
                401,
                "on, signed out: {path}"
            );
        }
        for route in public {
            let path = format!("/{keyword}/api/v1/shop/{route}");
            assert_eq!(portal_get(&router, &path).await, 200, "on: {path}");
        }
        // Guest checkout needs its own guest account as well.
        assert_eq!(
            portal_get(&router, &guest).await,
            404,
            "no guest account: {guest}"
        );
    });
}

// feature: F8
#[test]
fn shoppers_see_only_their_own_cart_and_orders() {
    // F8-T12: a cart is the signed-in person's, and the orders listed are
    // their account's; a second shopper on another account sees neither.
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app).await;
        set(&app, "commerce.enabled", json!(true)).await;
        let (account_a, on_sale, _) = shop(&app).await;
        let account_b: Uuid =
            sqlx::query_scalar("INSERT INTO account (name) VALUES ('Other buyer') RETURNING id")
                .fetch_one(app.db())
                .await
                .unwrap();
        let (shopper_a, shopper_b) = (Uuid::now_v7(), Uuid::now_v7());

        set_line(&app.state, shopper_a, account_a, on_sale, Decimal::from(2))
            .await
            .unwrap();
        assert_eq!(
            cart(&app.state, shopper_a, account_a)
                .await
                .unwrap()
                .lines
                .len(),
            1
        );
        let b_cart = cart(&app.state, shopper_b, account_b).await.unwrap();
        assert!(
            b_cart.cart_id.is_none() && b_cart.lines.is_empty(),
            "{b_cart:?}"
        );
        // Nor does a second person on the same account share the cart.
        let colleague = cart(&app.state, Uuid::now_v7(), account_a).await.unwrap();
        assert!(colleague.lines.is_empty(), "{colleague:?}");

        let service = attome_security::resolve_uncached(app.db(), app.admin.id)
            .await
            .unwrap();
        let done = checkout(
            &app.state,
            &service,
            "portal user a",
            shopper_a,
            account_a,
            None,
            None,
        )
        .await
        .unwrap();
        let a_orders = orders(&app.state, account_a).await.unwrap();
        assert!(a_orders.iter().any(|o| o.id == done.order_id));
        let b_orders = orders(&app.state, account_b).await.unwrap();
        assert!(
            b_orders.iter().all(|o| o.id != done.order_id),
            "another account's order leaked: {b_orders:?}"
        );
        assert!(b_orders.is_empty());
    });
}
