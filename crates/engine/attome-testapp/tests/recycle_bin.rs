//! A18-T7: the recycle bin through its routes: a deleted record is listed by
//! its name with the reason somebody gave, and comes back alone or with the
//! whole operation it went in. A record that was erased is an empty row and is
//! offered to nobody.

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

/// A fresh record type whose records are called by their `title`.
async fn entity(app: &TestApp) -> String {
    let name = format!("rb_{}", &Uuid::now_v7().simple().to_string()[..12]);
    let (status, created) = app
        .request(
            Method::POST,
            "/api/v1/admin/entities",
            Some(json!({ "logicalname": name, "name": name, "primary_name_attribute": "title" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["id"].as_str().unwrap();
    let (status, body) = app
        .request(
            Method::POST,
            &format!("/api/v1/admin/entities/{id}/fields"),
            Some(json!({ "logicalname": "title", "name": "title", "field_type": "text" })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    name
}

async fn record(app: &TestApp, entity: &str, title: &str) -> Uuid {
    let (status, created) = app
        .request(
            Method::POST,
            &format!("/api/v1/{entity}"),
            Some(json!({ "title": title })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    created["id"].as_str().unwrap().parse().unwrap()
}

async fn delete(app: &TestApp, entity: &str, id: Uuid, query: &str) {
    let (status, body) = app
        .request(
            Method::DELETE,
            &format!("/api/v1/{entity}/{id}{query}"),
            None,
        )
        .await;
    assert!(status.is_success(), "{status}: {body}");
}

/// What the bin of `entity` holds, by the records' names.
async fn bin(app: &TestApp, entity: &str) -> Vec<Value> {
    let (status, page) = app
        .request(Method::GET, &format!("/api/v1/{entity}/deleted"), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let mut items = page["items"].as_array().unwrap().clone();
    assert_eq!(page["total"], items.len(), "{page}");
    items.sort_by_key(|item| item["label"].as_str().map(str::to_owned));
    items
}

async fn is_live(app: &TestApp, entity: &str, id: Uuid) -> bool {
    sqlx::query_scalar(&format!("SELECT is_active FROM \"{entity}\" WHERE id = $1"))
        .bind(id)
        .fetch_one(app.db())
        .await
        .unwrap()
}

// feature: A18
#[test]
fn what_was_deleted_is_listed_and_comes_back() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        record(&app, &entity, "kept").await;
        let gone = record(&app, &entity, "gone").await;
        assert!(bin(&app, &entity).await.is_empty());

        delete(&app, &entity, gone, "?reason=entered%20twice").await;
        let listed = bin(&app, &entity).await;
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert_eq!(listed[0]["id"], json!(gone), "{listed:?}");
        assert_eq!(listed[0]["label"], "gone", "{listed:?}");
        assert_eq!(listed[0]["reason"], "entered twice", "{listed:?}");
        assert_eq!(listed[0]["deleted_by"], json!(app.admin.id), "{listed:?}");
        assert_eq!(listed[0]["operation_kind"], "request", "{listed:?}");

        let (status, body) = app
            .request(
                Method::POST,
                "/api/v1/bin/restore",
                Some(json!({ "items": [{ "entity": entity, "id": gone }] })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body, json!({ "restored": 1, "failed": [] }));
        assert!(is_live(&app, &entity, gone).await);
        assert!(bin(&app, &entity).await.is_empty());

        // Out again, and back with the operation: the undo after a delete.
        delete(&app, &entity, gone, "").await;
        let operation = bin(&app, &entity).await[0]["operation_id"].clone();
        let operation = operation.as_str().expect("the operation it went in");
        let (status, body) = app
            .request(
                Method::POST,
                &format!("/api/v1/bin/operations/{operation}/restore"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["restored"], 1, "{body}");
        assert!(is_live(&app, &entity, gone).await);
    });
}

// regression: every refusal was said to be a record it points at that is gone.
#[test]
fn a_refused_restore_says_why_in_the_readers_language() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let gone = record(&app, &entity, "gone").await;
        delete(&app, &entity, gone, "").await;
        // A rule that is newer than the delete: titles of one letter.
        sqlx::query(&format!(
            "ALTER TABLE \"{entity}\" ADD CONSTRAINT short_title \
             CHECK (length(title) = 1 OR is_active IS NOT TRUE)"
        ))
        .execute(app.db())
        .await
        .unwrap();
        let restore = async |language: &str| {
            let items = json!({ "items": [{ "entity": entity, "id": gone }] });
            let headers = [("accept-language", language)];
            app.request_with(Method::POST, "/api/v1/bin/restore", &headers, Some(items))
                .await
        };

        let (status, body) = restore("en").await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["restored"], 0, "{body}");
        let failure = &body["failed"][0];
        assert_eq!(failure["code"], "invalid", "{body}");
        let said = failure["message"].as_str().unwrap_or_default();
        assert!(said.contains("no longer allowed"), "{body}");
        let (_, body) = restore("ar").await;
        let said = body["failed"][0]["message"].as_str().unwrap_or_default();
        assert!(said.contains("لا يمكن استعادته"), "{body}");
    });
}

// feature: A18
#[test]
fn an_erased_record_is_offered_to_nobody() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let erased = record(&app, &entity, "erased").await;
        let gone = record(&app, &entity, "gone").await;
        for id in [erased, gone] {
            delete(&app, &entity, id, "").await;
        }
        assert_eq!(bin(&app, &entity).await.len(), 2);

        // What emptying a record for good leaves behind: the row, and its
        // deletion marked as purged.
        sqlx::query("UPDATE deletion SET purged_at = now() WHERE entity = $1 AND record_id = $2")
            .bind(&entity)
            .bind(erased)
            .execute(app.db())
            .await
            .unwrap();
        let listed = bin(&app, &entity).await;
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert_eq!(listed[0]["id"], json!(gone), "{listed:?}");
    });
}
