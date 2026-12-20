//! The production authoring lock on metadata writes outside the authoring
//! gate's route prefixes: the model API (`/api/v1/admin/model`; the AI build
//! tools share the same check, `require_authoring_open`). On the
//! production profile, with no break-glass window open, each is refused with
//! `metadata_authoring_locked`; on development the same calls go through to
//! their own checks (owner decision, 2026-12-20).

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test code: a failed step should panic with its message"
)]

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

/// The metadata writes the lock covers, each with a body its handler accepts
/// far enough to reach the check.
fn writes() -> Vec<(&'static str, Value)> {
    vec![
        ("/api/v1/admin/model/import", json!({ "files": [] })),
        (
            "/api/v1/admin/model/blueprint/apply",
            json!({ "files": [] }),
        ),
        (
            "/api/v1/admin/model/blueprint/rollback",
            json!({ "items": [] }),
        ),
        ("/api/v1/admin/model/apps/locked_app/retire", json!({})),
    ]
}

fn locked(body: &Value) -> bool {
    body["code"] == "metadata_authoring_locked"
        || body["result"]["code"] == "metadata_authoring_locked"
        || body.to_string().contains("metadata_authoring_locked")
}

// feature: Y1
#[test]
fn production_refuses_model_api_and_build_tool_writes() {
    attome_testkit::run_shared(async {
        let Some(app) =
            TestApp::start_with(|c| c.app.deployment_profile = "production".to_owned()).await
        else {
            return;
        };
        for (path, body) in writes() {
            let (status, answer) = app.request(Method::POST, path, Some(body)).await;
            assert!(
                status == StatusCode::FORBIDDEN && locked(&answer),
                "POST {path} on production must be refused by the authoring lock: {status} {answer}"
            );
        }
    });
}

// feature: Y1
#[test]
fn development_is_not_locked() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        for (path, body) in writes() {
            let (status, answer) = app.request(Method::POST, path, Some(body)).await;
            assert!(
                !locked(&answer),
                "POST {path} on development must not meet the authoring lock: {status} {answer}"
            );
        }
    });
}
