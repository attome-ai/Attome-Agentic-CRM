//! J5-T3: setting a WhatsApp template's variable map writes its declared
//! Configuration + Update event, naming the template's number. The audit
//! emission harness (`crates/apps/attome/tests/audit_coverage_emission.rs`)
//! does not mount the integration engine, so this is the route's emission
//! proof. A stale `If-Match` is 409 and a variable the template does not
//! have is refused, both writing nothing.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::json;
use uuid::Uuid;

async fn events(app: &TestApp, system: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM audit_ingest WHERE payload->>'category' = 'Configuration' \
           AND payload->>'operation' = 'Update' AND payload->>'record_id' = $1",
    )
    .bind(system.to_string())
    .fetch_one(app.db())
    .await
    .unwrap()
}

// feature: J5
// op: put_whatsapp_template_variables
#[test]
fn mapping_template_variables_is_audited() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        // The route reads only the template; its number is named by id.
        let system = Uuid::now_v7();
        let template: Uuid = sqlx::query_scalar(
            "INSERT INTO whatsapp_template (system_id, name, language, category, components, variables) \
             VALUES ($1, 'order_ready', 'en', 'UTILITY', '[]', ARRAY['body.1']) RETURNING id",
        )
        .bind(system)
        .fetch_one(app.db())
        .await
        .unwrap();
        let path = format!("/api/v1/admin/integrations/whatsapp/templates/{template}/variables");

        let (status, body) = app
            .request_with(
                Method::PUT,
                &path,
                &[("if-match", "\"7\"")],
                Some(json!({"variable_map": {"body.1": "first_name"}})),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "a stale row_version: {body}");
        let (status, body) = app
            .request_with(
                Method::PUT,
                &path,
                &[("if-match", "\"0\"")],
                Some(json!({"variable_map": {"body.9": "first_name"}})),
            )
            .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "a variable the template lacks: {body}"
        );
        assert_eq!(events(&app, system).await, 0, "refusals write nothing");

        let (status, body) = app
            .request_with(
                Method::PUT,
                &path,
                &[("if-match", "\"0\"")],
                Some(json!({"variable_map": {"body.1": "first_name"}})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["row_version"], 1);
        assert_eq!(events(&app, system).await, 1, "one Configuration event");
    });
}
