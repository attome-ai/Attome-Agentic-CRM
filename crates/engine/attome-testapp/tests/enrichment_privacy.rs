//! D24-T10: enrichment's privacy gates. Contact enrichment is off until the
//! deployment names a live record of processing that states its lawful
//! basis; the free sources run until they are switched off.
//!
//! Its own binary: it changes deployment settings other tests read.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_sales::enrichment::privacy::{CONTACT_DATA_SETTING, FREE_SOURCES_SETTING};
use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

async fn put_setting(app: &TestApp, key: &str, value: Value) -> (StatusCode, Value) {
    app.request(
        Method::PUT,
        &format!("/api/v1/admin/settings/{key}"),
        Some(json!({ "scope": "deployment", "value": value })),
    )
    .await
}

async fn processing_record(app: &TestApp, extra: Value) -> Uuid {
    let mut body = json!({ "name": "Prospect research", "purpose": "Find buyers' contacts" });
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    let (status, created) = app
        .request(Method::POST, "/api/v1/processing_activity", Some(body))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    created["id"].as_str().unwrap().parse().unwrap()
}

// feature: D24
// negative: PUT /api/v1/admin/settings/{key}
#[test]
fn contact_provider_needs_lawful_basis() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["privacy"]).await;
        assert!(!attome_sales::enrichment::privacy::contact_data_on(
            &app.state
        ));

        // On with no record of processing, or one that does not exist.
        let (status, body) =
            put_setting(&app, CONTACT_DATA_SETTING, json!({ "enabled": true })).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        let (status, body) = put_setting(
            &app,
            CONTACT_DATA_SETTING,
            json!({ "enabled": true, "processing_activity": Uuid::now_v7().to_string() }),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");

        // A record that states no lawful basis is not enough.
        let bare = processing_record(&app, json!({})).await;
        let (status, body) = put_setting(
            &app,
            CONTACT_DATA_SETTING,
            json!({ "enabled": true, "processing_activity": bare.to_string() }),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(body.to_string().contains("lawful basis"), "{body}");
        assert!(!attome_sales::enrichment::privacy::contact_data_on(
            &app.state
        ));

        // One that does switches it on; switching off always passes.
        let covered = processing_record(&app, json!({ "lawful_basis": "consent" })).await;
        let (status, body) = put_setting(
            &app,
            CONTACT_DATA_SETTING,
            json!({ "enabled": true, "processing_activity": covered.to_string() }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(attome_sales::enrichment::privacy::contact_data_on(
            &app.state
        ));
        let (status, body) =
            put_setting(&app, CONTACT_DATA_SETTING, json!({ "enabled": false })).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(!attome_sales::enrichment::privacy::contact_data_on(
            &app.state
        ));
    });
}

// feature: D24
#[test]
fn free_sources_switched_off_do_not_run() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let ctx = attome_security::resolver::resolve_uncached(app.db(), app.admin.id)
            .await
            .unwrap();
        let ids = [Uuid::now_v7()];
        let estimate =
            attome_sales::enrichment::queue::estimate(&app.state, &ctx, "account", &ids, "website")
                .await;
        assert!(estimate.is_ok(), "on by default: {estimate:?}");

        let (status, body) = put_setting(&app, FREE_SOURCES_SETTING, json!(false)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let refused =
            attome_sales::enrichment::queue::estimate(&app.state, &ctx, "account", &ids, "website")
                .await
                .expect_err("off");
        assert!(refused.to_string().contains("switched off"), "{refused}");

        let (status, body) = put_setting(&app, FREE_SOURCES_SETTING, json!(true)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
    });
}
