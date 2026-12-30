//! A23-T8: the import routes: an upload found again by its file's hash, an
//! apply over the policy's row limit waiting for approval, a preview that
//! masks sensitive attributes, and the way a person takes: match the columns,
//! see what is wrong, send the rows back corrected.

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

const BOUNDARY: &str = "attome-import-test";

/// A fresh entity with a text `title`, a number `level` and a sensitive
/// text `secret_code`.
async fn entity(app: &TestApp) -> String {
    let name = format!("ir_{}", &Uuid::now_v7().simple().to_string()[..12]);
    let (status, created) = app
        .request(
            Method::POST,
            "/api/v1/admin/entities",
            Some(json!({ "logicalname": name, "name": name })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id = created["id"].as_str().unwrap().to_owned();
    for field in [
        json!({ "logicalname": "title", "name": "title", "field_type": "text" }),
        json!({ "logicalname": "level", "name": "level", "field_type": "number" }),
        json!({ "logicalname": "secret_code", "name": "secret_code", "field_type": "text",
                "is_sensitive": true }),
    ] {
        let (status, body) = app
            .request(
                Method::POST,
                &format!("/api/v1/admin/entities/{id}/fields"),
                Some(field),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
    }
    let registry = attome_core::build_registry(app.db()).await.unwrap();
    app.state.entities.swap(registry);
    name
}

/// A multipart body with the file `name` holding `csv`, and `options`.
fn multipart(name: &str, csv: &str, options: &Value) -> Vec<u8> {
    format!(
        "--{BOUNDARY}\r\n\
         Content-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\
         Content-Type: text/csv\r\n\r\n\
         {csv}\r\n\
         --{BOUNDARY}\r\n\
         Content-Disposition: form-data; name=\"options\"\r\n\r\n\
         {options}\r\n\
         --{BOUNDARY}--\r\n"
    )
    .into_bytes()
}

async fn upload(app: &TestApp, entity: &str, csv: &str, options: Value) -> (StatusCode, Value) {
    let content_type = format!("multipart/form-data; boundary={BOUNDARY}");
    app.request_public(
        Method::POST,
        &format!("/api/v1/{entity}/imports"),
        &[
            ("cookie", app.admin.cookie.as_str()),
            ("origin", "http://localhost:4200"),
            ("sec-fetch-site", "same-origin"),
            ("content-type", content_type.as_str()),
        ],
        multipart("rows.csv", csv, &options),
    )
    .await
}

/// Stages and validates job `id` here, instead of waiting for the worker.
async fn stage_and_validate(app: &TestApp, id: Uuid) {
    attome_document::import_stage::stage(&app.state, id)
        .await
        .expect("stage");
    attome_records::import_validate::validate(&app.state, id)
        .await
        .expect("validate");
}

fn job_id(body: &Value) -> Uuid {
    body["job_id"].as_str().unwrap().parse().unwrap()
}

// feature: A23
// negative: POST /api/v1/{entity}/imports
#[test]
fn same_file_returns_existing_job() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let csv = "title,level\nfirst,1\nsecond,2";
        let (status, first) = upload(&app, &entity, csv, json!({"dry_run": true})).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{first}");
        assert_eq!(first["existing"], false, "{first}");
        let (status, again) = upload(&app, &entity, csv, json!({"dry_run": true})).await;
        assert_eq!(status, StatusCode::OK, "{again}");
        assert_eq!(again["existing"], true, "{again}");
        assert_eq!(job_id(&again), job_id(&first));

        let (status, listed) = app
            .request(Method::GET, &format!("/api/v1/{entity}/imports"), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        assert_eq!(listed["total"], 1, "{listed}");
        let (status, job) = app
            .request(
                Method::GET,
                &format!("/api/v1/{entity}/imports/{}", job_id(&first)),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{job}");
        assert_eq!(job["file_name"], "rows.csv", "{job}");
        // Not a CSV or XLSX file: refused.
        let content_type = format!("multipart/form-data; boundary={BOUNDARY}");
        let (status, _) = app
            .request_public(
                Method::POST,
                &format!("/api/v1/{entity}/imports"),
                &[
                    ("cookie", app.admin.cookie.as_str()),
                    ("origin", "http://localhost:4200"),
                    ("sec-fetch-site", "same-origin"),
                    ("content-type", content_type.as_str()),
                ],
                multipart("rows.json", "{}", &json!({})),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    });
}

// feature: A23
// negative: apply_import
#[test]
fn large_import_needs_approval() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let (status, policy) = app
            .request_with(
                Method::PUT,
                &format!("/api/v1/admin/imports/policy/{entity}"),
                &[("if-match", "\"0\"")],
                Some(json!({"approval_over_rows": 2, "sensitive_needs_approval": false})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{policy}");
        assert_eq!(policy["row_version"], 1, "{policy}");
        // A stale version is refused.
        let (status, _) = app
            .request_with(
                Method::PUT,
                &format!("/api/v1/admin/imports/policy/{entity}"),
                &[("if-match", "\"0\"")],
                Some(json!({"approval_over_rows": 5})),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT);

        let (status, created) = upload(
            &app,
            &entity,
            "title,level\na,1\nb,2\nc,3",
            json!({"dry_run": true}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{created}");
        let id = job_id(&created);
        stage_and_validate(&app, id).await;
        let (status, applied) = app
            .request(
                Method::POST,
                &format!("/api/v1/{entity}/imports/{id}/apply"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{applied}");
        assert_eq!(applied["status"], "awaiting_approval", "{applied}");
        assert!(applied["approval_request_id"].is_string(), "{applied}");
        let stored: String = sqlx::query_scalar("SELECT status FROM import_job WHERE id = $1")
            .bind(id)
            .fetch_one(app.db())
            .await
            .unwrap();
        assert_eq!(stored, "awaiting_approval");
        // Applying again while it waits is refused.
        let (status, _) = app
            .request(
                Method::POST,
                &format!("/api/v1/{entity}/imports/{id}/apply"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT);
    });
}

// feature: A23
#[test]
fn preview_masks_sensitive_fields() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let (status, created) = upload(
            &app,
            &entity,
            "title,secret_code\nfirst,S-1234\nsecond,",
            json!({"dry_run": true}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{created}");
        let id = job_id(&created);
        stage_and_validate(&app, id).await;
        let (status, preview) = app
            .request(
                Method::GET,
                &format!("/api/v1/{entity}/imports/{id}/preview?limit=10"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{preview}");
        let rows = preview["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 2, "{preview}");
        assert_eq!(rows[0]["mapped"]["title"], "first", "{preview}");
        assert_eq!(rows[0]["mapped"]["secret_code"], "•••", "{preview}");
        assert!(
            preview["masked"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m == "secret_code"),
            "{preview}"
        );
        assert!(!preview.to_string().contains("S-1234"), "{preview}");
    });
}

/// Asks a step of import `id`: `apply`, `dry-run`.
async fn act(app: &TestApp, entity: &str, id: Uuid, step: &str) -> (StatusCode, Value) {
    app.request(
        Method::POST,
        &format!("/api/v1/{entity}/imports/{id}/{step}"),
        None,
    )
    .await
}

/// Changes the options of import `id`.
async fn change(app: &TestApp, entity: &str, id: Uuid, options: Value) -> (StatusCode, Value) {
    app.request(
        Method::PATCH,
        &format!("/api/v1/{entity}/imports/{id}"),
        Some(options),
    )
    .await
}

/// The rows a preview with `query` shows.
async fn rows(app: &TestApp, entity: &str, id: Uuid, query: &str) -> Vec<Value> {
    let (status, preview) = app
        .request(
            Method::GET,
            &format!("/api/v1/{entity}/imports/{id}/preview?{query}"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    preview["rows"].as_array().unwrap().clone()
}

/// Title and level of `entity`'s live records, by title.
async fn records(app: &TestApp, entity: &str) -> Vec<(String, Option<f64>)> {
    sqlx::query_as(&format!(
        "SELECT title, level::float8 FROM \"{entity}\" WHERE is_active = TRUE ORDER BY title"
    ))
    .fetch_all(app.db())
    .await
    .unwrap()
}

/// `Heading` fills the title, `Level` the level.
fn matched() -> Value {
    json!({ "columns": [
        { "source": "Heading", "target": "title" },
        { "source": "Level", "target": "level" },
    ] })
}

// feature: A23
// negative: PATCH /api/v1/{entity}/imports/{id}
// negative: POST /api/v1/{entity}/imports/{id}/apply
#[test]
fn a_file_is_matched_checked_and_sent_back_corrected() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        // Its first heading is no field's name, so it waits for its columns.
        let (status, created) = upload(
            &app,
            &entity,
            "Heading,Level\nfirst,1\nsecond,many\nthird,3",
            json!({"stage_only": true}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{created}");
        let id = job_id(&created);
        attome_document::import_stage::stage(&app.state, id)
            .await
            .expect("stage");
        let (status, body) = app
            .request(
                Method::GET,
                &format!("/api/v1/{entity}/imports/{id}/columns"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let columns = body["columns"].as_array().unwrap();
        assert_eq!(columns[0]["name"], "Heading", "{body}");
        assert_eq!(columns[0]["suggested"], Value::Null, "{body}");
        assert_eq!(columns[1]["suggested"], "level", "{body}");
        assert_eq!(columns[1]["samples"], json!(["1", "many", "3"]), "{body}");

        // A field the record type does not have is refused.
        let nowhere = json!({"mapping": {"columns": [{"source": "Heading", "target": "nowhere"}]}});
        let (status, body) = change(&app, &entity, id, nowhere).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        let whole = json!({"mapping": matched(), "all_or_nothing": true});
        let (status, body) = change(&app, &entity, id, whole).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["mapping"], matched(), "{body}");
        let (status, body) = act(&app, &entity, id, "dry-run").await;
        assert_eq!(status, StatusCode::ACCEPTED, "{body}");
        let validate = attome_records::import_validate::validate;
        validate(&app.state, id).await.expect("validate");

        // Only the wrong row is asked for, with what the file says there.
        let wrong = rows(&app, &entity, id, "status=invalid").await;
        assert_eq!(wrong.len(), 1, "{wrong:?}");
        assert_eq!(wrong[0]["row_no"], 2, "{wrong:?}");
        assert_eq!(wrong[0]["given"], json!({"level": "many"}), "{wrong:?}");

        // All or nothing is refused while a row is wrong, and nothing is lost.
        let (status, body) = act(&app, &entity, id, "apply").await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(records(&app, &entity).await.is_empty());
        let (status, body) = change(&app, &entity, id, json!({"all_or_nothing": false})).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["status"], "staged", "it is checked anew: {body}");
        validate(&app.state, id).await.expect("validate again");
        let (status, body) = act(&app, &entity, id, "apply").await;
        assert_eq!(status, StatusCode::ACCEPTED, "{body}");
        let counts = attome_records::import_apply::apply(&app.state, id)
            .await
            .expect("apply");
        assert_eq!((counts.applied, counts.apply_failed), (2, 0));

        // The wrong row comes back corrected, as a file of its own that says
        // which import it belongs to.
        let (status, created) = upload(
            &app,
            &entity,
            "attome_row,Heading,Level,error,fix\n2,second,2,The value is not a number.,",
            json!({"dry_run": true, "source_job_id": id, "mapping": matched()}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{created}");
        let fixed = job_id(&created);
        stage_and_validate(&app, fixed).await;
        let (status, body) = act(&app, &entity, fixed, "apply").await;
        assert_eq!(status, StatusCode::ACCEPTED, "{body}");
        attome_records::import_apply::apply(&app.state, fixed)
            .await
            .expect("apply the corrected row");
        let titled = |title: &str, level: f64| (title.to_owned(), Some(level));
        assert_eq!(
            records(&app, &entity).await,
            [
                titled("first", 1.0),
                titled("second", 2.0),
                titled("third", 3.0)
            ]
        );

        // Both stand in the list of every import, the newest first.
        let (status, listed) = app
            .request(
                Method::GET,
                &format!("/api/v1/admin/imports?entity={entity}"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        assert_eq!(listed["total"], 2, "{listed}");
        assert_eq!(listed["items"][0]["id"], json!(fixed), "{listed}");
        assert_eq!(
            listed["items"][0]["counts"]["source_job_id"],
            json!(id),
            "{listed}"
        );
        assert_eq!(listed["items"][1]["status"], "applied", "{listed}");
    });
}

// feature: A23
#[test]
fn an_exported_file_changes_the_records_it_names() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let (status, record) = app
            .request(
                Method::POST,
                &format!("/api/v1/{entity}"),
                Some(json!({ "title": "before", "level": 1 })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{record}");
        let (id, version) = (record["id"].as_str().unwrap(), &record["row_version"]);
        let (status, created) = upload(
            &app,
            &entity,
            &format!("id,row_version,title\n{id},{version},after"),
            json!({"dry_run": true}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{created}");
        let job = job_id(&created);
        stage_and_validate(&app, job).await;
        let checked = rows(&app, &entity, job, "limit=10").await;
        assert_eq!(checked[0]["action"], "update", "{checked:?}");
        // Asked for over the API it would wait for an approval: no columns were
        // chosen, and the type has a sensitive field.
        attome_records::import_apply::apply(&app.state, job)
            .await
            .expect("apply");
        // The same record, and what the file does not hold stays.
        assert_eq!(
            records(&app, &entity).await,
            [("after".to_owned(), Some(1.0))]
        );
    });
}

// feature: A23
#[test]
fn repeats_and_links_to_nobody_are_found_before_applying() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let of_type: Uuid = sqlx::query_scalar("SELECT id FROM entity_info WHERE logicalname = $1")
            .bind(&entity)
            .fetch_one(app.db())
            .await
            .unwrap();
        let (status, body) = app
            .request(
                Method::POST,
                &format!("/api/v1/admin/entities/{of_type}/fields"),
                Some(
                    json!({ "logicalname": "above", "name": "above", "field_type": "lookup",
                            "lookup_entity_ref": of_type }),
                ),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let (status, created) = upload(
            &app,
            &entity,
            "title,above\nonce,\ntwice,\ntwice,\nlinked,nobody",
            json!({"dry_run": true, "match_columns": ["title"]}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{created}");
        let id = job_id(&created);
        stage_and_validate(&app, id).await;
        let numbers = |rows: &[Value]| -> Vec<i64> {
            rows.iter().map(|r| r["row_no"].as_i64().unwrap()).collect()
        };
        let repeats = rows(&app, &entity, id, "duplicates=true").await;
        assert_eq!(numbers(&repeats), [3], "{repeats:?}");
        let wrong = rows(&app, &entity, id, "status=invalid").await;
        assert_eq!(numbers(&wrong), [4], "{wrong:?}");
        assert_eq!(
            wrong[0]["error"]["errors"][0]["code"], "missing_lookup",
            "{wrong:?}"
        );

        // The person may let such a row in without its link.
        let mapping = json!({"mapping": {"ignore_missing_links": true}});
        let (status, body) = change(&app, &entity, id, mapping).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        attome_records::import_validate::validate(&app.state, id)
            .await
            .expect("validate again");
        assert!(rows(&app, &entity, id, "status=invalid").await.is_empty());
        let all = rows(&app, &entity, id, "limit=10").await;
        assert!(all[3]["mapped"].get("above").is_none(), "{:?}", all[3]);
    });
}

// feature: A23
// negative: POST /api/v1/{entity}/imports
#[test]
fn a_text_encoding_nobody_knows_is_refused() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = entity(&app).await;
        let csv = "title,level\nfirst,1";
        let (status, body) = upload(&app, &entity, csv, json!({"encoding": "klingon"})).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        let (status, body) = upload(
            &app,
            &entity,
            csv,
            json!({"encoding": "windows-1256", "dry_run": true}),
        )
        .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{body}");
    });
}
