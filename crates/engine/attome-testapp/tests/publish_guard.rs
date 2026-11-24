//! AA14-T9: a view's publish preview plans its query against the
//! deployment's current data (nothing runs) and warns when reading what it
//! matches would be slow; a quick view's preview says nothing about cost.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

const SLOW: &str = "This view reads about";

async fn create_query(app: &TestApp, entity: &str, entity_id: Uuid, sql: String) -> Uuid {
    let (status, created) = app
        .request(
            Method::POST,
            "/api/v1/admin/queries",
            Some(json!({
                "name": format!("{entity} {}", Uuid::now_v7().simple()),
                "entity_logical_name": entity_id,
                "required_privilege": format!("{entity}.read"),
                "sql_query": sql,
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    created["id"].as_str().unwrap().parse().unwrap()
}

/// A view draft over `query`; its publish preview.
async fn preview(app: &TestApp, entity_id: Uuid, query: Uuid) -> Value {
    let id = Uuid::now_v7();
    let (status, body) = app
        .request(
            Method::POST,
            &format!("/api/v1/admin/model/view/{id}/commands"),
            Some(json!({
                "base_hash": "",
                "name": format!("view {}", id.simple()),
                "commands": [
                    { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                    { "op": "set", "path": "/query", "value": query.to_string() }
                ]
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, report) = app
        .request(
            Method::GET,
            &format!("/api/v1/admin/model/view/{id}/impact"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{report}");
    report
}

fn warns_slow(report: &Value) -> bool {
    report["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w.as_str().is_some_and(|w| w.starts_with(SLOW)))
}

// feature: AA14
#[test]
fn a_slow_view_warns_in_its_publish_preview() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = format!("pg_{}", &Uuid::now_v7().simple().to_string()[..12]);
        let (status, created) = app
            .request(
                Method::POST,
                "/api/v1/admin/entities",
                Some(json!({ "logicalname": entity, "name": entity })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{created}");
        let entity_id: Uuid = created["id"].as_str().unwrap().parse().unwrap();

        // Every row joined with every other, four times over.
        let slow = create_query(
            &app,
            &entity,
            entity_id,
            format!(
                "SELECT a.id FROM \"{entity}\" a CROSS JOIN \"{entity}\" b \
                 CROSS JOIN \"{entity}\" c CROSS JOIN \"{entity}\" d"
            ),
        )
        .await;
        let report = preview(&app, entity_id, slow).await;
        assert!(warns_slow(&report), "a slow view warns: {report}");

        // One row by its key.
        let quick = create_query(
            &app,
            &entity,
            entity_id,
            format!(
                "SELECT id FROM \"{entity}\" WHERE id = '00000000-0000-0000-0000-000000000000'"
            ),
        )
        .await;
        let report = preview(&app, entity_id, quick).await;
        assert!(!warns_slow(&report), "a quick view does not: {report}");
    });
}
