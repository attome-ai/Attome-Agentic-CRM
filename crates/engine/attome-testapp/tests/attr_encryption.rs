//! Q19-T1: an encrypted attribute is stored sealed, reads back in clear
//! through the record API and `query/execute`, answers equality through its
//! blind index, refuses a range, and cannot be turned off later.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_config::KeyRing;
use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

const NATIONAL_ID: &str = "784-1990-1234567-1";

async fn start() -> Option<TestApp> {
    TestApp::start_with(|config| {
        config.storage.attribute_encryption_key = KeyRing::single("07".repeat(32));
    })
    .await
}

/// An entity with `national_id`, encrypted in `mode`: its name and its id.
async fn entity(app: &TestApp, mode: &str) -> (String, String, String) {
    let name = format!("enc_{}", &Uuid::now_v7().simple().to_string()[..12]);
    let (status, created) = app
        .request(
            Method::POST,
            "/api/v1/admin/entities",
            Some(json!({ "logicalname": name, "name": name })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["id"].as_str().unwrap().to_owned();
    let (status, field) = app
        .request(
            Method::POST,
            &format!("/api/v1/admin/entities/{id}/fields"),
            Some(json!({
                "logicalname": "national_id", "name": "National id", "field_type": "text",
                "sensitivity": "personal", "options": { "encryption": { "mode": mode } },
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{field}");
    let registry = attome_core::build_registry(app.db()).await.unwrap();
    app.state.entities.swap(registry);
    (name, id, field["id"].as_str().unwrap().to_owned())
}

async fn create(app: &TestApp, entity: &str, value: &str) -> String {
    let (status, record) = app
        .request(
            Method::POST,
            &format!("/api/v1/{entity}"),
            Some(json!({ "national_id": value })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{record}");
    record["id"].as_str().unwrap().to_owned()
}

async fn query(app: &TestApp, entity: &str, op: &str, value: Value) -> (StatusCode, Value) {
    app.request(
        Method::POST,
        "/api/v1/query/execute",
        Some(json!({ "entity": entity,
                     "filters": [{ "field": "national_id", "op": op, "value": value }] })),
    )
    .await
}

fn stored(row: &Value) -> &str {
    row["national_id"].as_str().unwrap()
}

// feature: Q19
#[test]
fn randomised_value_is_sealed_at_rest_and_reads_in_clear() {
    attome_testkit::run_shared(async {
        let Some(app) = start().await else {
            return;
        };
        let (name, _, _) = entity(&app, "randomised").await;
        let first = create(&app, &name, NATIONAL_ID).await;
        let second = create(&app, &name, NATIONAL_ID).await;

        let at_rest: Vec<String> = sqlx::query_scalar(&format!(
            "SELECT national_id FROM {} ORDER BY id",
            attome_core::quote_ident(&name)
        ))
        .fetch_all(app.db())
        .await
        .unwrap();
        assert_eq!(at_rest.len(), 2);
        assert_ne!(at_rest[0], at_rest[1], "equal values look different");
        assert!(at_rest.iter().all(|value| !value.contains("784")));

        let (status, read) = app
            .request(Method::GET, &format!("/api/v1/{name}/{first}"), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{read}");
        assert_eq!(stored(&read["data"]), NATIONAL_ID, "{read}");

        // Update seals the new value for the same row.
        let (_, current) = app
            .request(Method::GET, &format!("/api/v1/{name}/{second}"), None)
            .await;
        let version = current["row_version"].to_string();
        let if_match = format!("\"{}\"", version.trim_matches('"'));
        let (status, updated) = app
            .request_with(
                Method::PATCH,
                &format!("/api/v1/{name}/{second}"),
                &[("if-match", if_match.as_str())],
                Some(json!({ "national_id": "changed" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{updated}");
        assert_eq!(stored(&updated["data"]), "changed", "{updated}");

        let (status, refused) = query(&app, &name, "eq", json!(NATIONAL_ID)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");

        // The audit trail records the change, never the value.
        let leaked: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM audit_detail WHERE old_value LIKE '%784%' \
                 OR new_value LIKE '%784%' OR new_value = 'changed'",
        )
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(leaked, 0, "a clear value reached the audit trail");

        // AB8-T7: the upgrade check opens stored values, and a wrong key shows.
        let right = KeyRing::single("07".repeat(32));
        let (opened, failed) = attome_records::attr_crypto::sample_open(app.db(), &right)
            .await
            .unwrap();
        assert!(opened >= 2, "{opened} opened");
        assert_eq!(failed, 0);
        let wrong = KeyRing::single("08".repeat(32));
        let (_, failed) = attome_records::attr_crypto::sample_open(app.db(), &wrong)
            .await
            .unwrap();
        assert!(failed >= 2, "{failed} failed under a wrong key");
    });
}

// feature: Q19
#[test]
fn deterministic_value_answers_equality_through_its_blind_index() {
    attome_testkit::run_shared(async {
        let Some(app) = start().await else {
            return;
        };
        let (name, _, _) = entity(&app, "deterministic").await;
        let id = create(&app, &name, NATIONAL_ID).await;
        create(&app, &name, "someone else").await;

        let (status, found) = query(&app, &name, "eq", json!(NATIONAL_ID.to_uppercase())).await;
        assert_eq!(status, StatusCode::OK, "{found}");
        let records = found["data"]["records"].as_array().unwrap();
        assert_eq!(records.len(), 1, "{found}");
        assert_eq!(records[0]["id"], json!(id));
        assert_eq!(stored(&records[0]), NATIONAL_ID, "a list reads in clear");

        let (_, others) = query(&app, &name, "neq", json!(NATIONAL_ID)).await;
        assert_eq!(others["data"]["records"].as_array().unwrap().len(), 1);
        let (_, listed) = query(&app, &name, "in", json!([NATIONAL_ID, "someone else"])).await;
        assert_eq!(listed["data"]["records"].as_array().unwrap().len(), 2);

        let (status, range) = query(&app, &name, "gt", json!("a")).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{range}");
    });
}

// feature: Q19
#[test]
fn encryption_needs_a_label_and_cannot_be_changed_later() {
    attome_testkit::run_shared(async {
        let Some(app) = start().await else {
            return;
        };
        let (_, entity_id, field_id) = entity(&app, "randomised").await;
        let fields = format!("/api/v1/admin/entities/{entity_id}/fields");
        let (status, refused) = app
            .request(
                Method::POST,
                &fields,
                Some(json!({
                    "logicalname": "plain", "name": "Plain", "field_type": "text",
                    "options": { "encryption": { "mode": "randomised" } },
                })),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");

        let (status, refused) = app
            .request(
                Method::PATCH,
                &format!("{fields}/{field_id}"),
                Some(json!({ "options": {} })),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    });
}

// feature: Q19
#[test]
fn rotation_moves_values_and_blind_indexes_to_the_new_key() {
    attome_testkit::run_shared(async {
        let Some(app) = start().await else {
            return;
        };
        let (name, _, _) = entity(&app, "deterministic").await;
        create(&app, &name, NATIONAL_ID).await;
        let table = attome_core::quote_ident(&name);
        let index = format!("SELECT national_id__bidx FROM {table}");
        let before: String = sqlx::query_scalar(&index)
            .fetch_one(app.db())
            .await
            .unwrap();

        let mut ring = KeyRing::single("07".repeat(32));
        ring.keys.insert("next".to_owned(), "09".repeat(32));
        ring.active_key_id = "next".to_owned();
        let first = attome_records::attr_crypto::rewrap_attributes(app.db(), &ring)
            .await
            .unwrap();
        assert!(first.rewrapped >= 1, "{first:?}");
        assert_eq!(first.failed, 0, "{first:?}");

        let after: String = sqlx::query_scalar(&index)
            .fetch_one(app.db())
            .await
            .unwrap();
        assert_ne!(after, before, "the blind index moves with the value");
        let stored: String = sqlx::query_scalar(&format!("SELECT national_id FROM {table}"))
            .fetch_one(app.db())
            .await
            .unwrap();
        assert_eq!(
            attome_auth::envelope::stored_key_id(&stored).as_deref(),
            Some("next")
        );

        let again = attome_records::attr_crypto::rewrap_attributes(app.db(), &ring)
            .await
            .unwrap();
        assert_eq!(again.rewrapped, 0, "a finished rotation has nothing left");
    });
}

// regression: an import that recognises records by an encrypted field compared
// the sealed text, found nobody and added every row again.
#[test]
fn an_import_recognises_records_by_an_encrypted_field() {
    attome_testkit::run_shared(async {
        let Some(app) = start().await else {
            return;
        };
        let (name, _, _) = entity(&app, "deterministic").await;
        create(&app, &name, NATIONAL_ID).await;
        let job = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO import_job (id, entity_logicalname, storage_key, file_name, file_sha256, \
                                     mapping, match_mode, match_columns, status, created_by) \
             VALUES ($1, $2, 'imports/ids.csv', 'ids.csv', $3, '{}', 'upsert', '{national_id}', \
                     'staged', $4)",
        )
        .bind(job)
        .bind(&name)
        .bind(job.to_string())
        .bind(app.admin.id)
        .execute(app.db())
        .await
        .expect("insert an import job");
        let names = attome_document::import_stage::header_names(&["national_id".into()]);
        let rows = [NATIONAL_ID, "784-1985-7654321-2"].map(|id| vec![id.to_owned()]);
        attome_document::import_stage::stage_rows(app.db(), job, &names, &rows, 1_000, None)
            .await
            .expect("stage the rows");
        attome_records::import_validate::validate(&app.state, job)
            .await
            .expect("validate");
        let actions: Vec<Option<String>> =
            sqlx::query_scalar("SELECT action FROM import_stage WHERE job_id = $1 ORDER BY row_no")
                .bind(job)
                .fetch_all(app.db())
                .await
                .expect("read the staged rows");
        assert_eq!(actions, [Some("update".into()), Some("create".into())]);
    });
}

// negative: a field sealed anew at every write has nothing to compare.
#[test]
fn a_randomly_sealed_field_is_refused_as_a_key() {
    attome_testkit::run_shared(async {
        let Some(app) = start().await else {
            return;
        };
        let (name, _, _) = entity(&app, "randomised").await;
        let registry = app.state.entities.load();
        let attrs = &registry.get(&name).expect("the entity").attrs;
        let refused = attome_records::import_validate::match_fields(&["national_id".into()], attrs);
        assert!(
            matches!(refused, Err(attome_types::AppError::Translated { .. })),
            "{refused:?}"
        );
    });
}
