//! A20-T3/T4: the workbench says where each name stands in a language, and a
//! translated file changes only the names that are different in it.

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

/// A type nobody else uses, with these text fields.
async fn new_type(app: &TestApp, name: &str, fields: &[(&str, &str)]) -> String {
    let entity = format!("wb_{}", &Uuid::now_v7().simple().to_string()[..12]);
    let (status, created) = app
        .request(
            Method::POST,
            "/api/v1/admin/entities",
            Some(json!({ "logicalname": entity, "name": name })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let path = format!(
        "/api/v1/admin/entities/{}/fields",
        created["id"].as_str().unwrap()
    );
    for (field, name) in fields {
        let (status, made) = app
            .request(
                Method::POST,
                &path,
                Some(json!({ "logicalname": field, "name": name, "field_type": "text" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{made}");
    }
    entity
}

/// A stored translation, as an app's changeset or the drafting job writes it.
async fn store(app: &TestApp, kind: &str, reference: &str, text: &str, layer: &str, status: &str) {
    sqlx::query(
        "INSERT INTO metadata_label (object_kind, object_ref, locale, display_name, owner_layer, status) \
         VALUES ($1, $2, 'ar', $3, $4, $5)",
    )
    .bind(kind)
    .bind(reference)
    .bind(text)
    .bind(layer)
    .bind(status)
    .execute(app.db())
    .await
    .unwrap();
}

/// Sends `units` (key, translation) as an administrator's XLIFF file.
async fn import(app: &TestApp, units: &[(&str, &str)]) -> Value {
    let units: String = units
        .iter()
        .map(|(key, target)| {
            format!(
                "<unit id=\"{key}\"><segment><source>-</source><target>{target}</target></segment></unit>"
            )
        })
        .collect();
    let file = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <xliff xmlns=\"urn:oasis:names:tc:xliff:document:2.0\" version=\"2.0\" srcLang=\"en\" \
         trgLang=\"ar\"><file id=\"attome-labels\">{units}</file></xliff>"
    );
    let (status, result) = app
        .request_public(
            Method::POST,
            "/api/v1/admin/entities/labels/xliff",
            &[
                ("cookie", app.admin.cookie.as_str()),
                ("origin", "http://localhost:4200"),
                ("sec-fetch-site", "same-origin"),
                ("content-type", "text/plain; charset=utf-8"),
            ],
            file.into_bytes(),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    result
}

async fn row(app: &TestApp, key: &str) -> Value {
    let (status, page) = app
        .request(
            Method::GET,
            "/api/v1/admin/entities/labels/workbench?locale=ar",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["key"] == key)
        .cloned()
        .unwrap_or_else(|| panic!("no row for {key}"))
}

// regression: a translator's file came back with every name in it; the ones an
// app had brought along were written again, and the whole file was refused.
#[test]
fn a_returned_file_writes_only_the_names_that_changed() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let fields = [("remarks", "Description"), ("charge", "Flux charge")];
        let entity = new_type(&app, "Flux capacitor", &fields).await;
        store(
            &app,
            "entity",
            &entity,
            "مكثف التدفق",
            "product",
            "reviewed",
        )
        .await;
        let (own, built_in, new) = (
            format!("entity:{entity}"),
            format!("attribute:{entity}.remarks"),
            format!("attribute:{entity}.charge"),
        );

        let shipped = row(&app, &own).await;
        assert_eq!(
            (&shipped["status"], &shipped["owner_layer"]),
            (&json!("reviewed"), &json!("product")),
            "{shipped}"
        );
        let word = row(&app, &built_in).await;
        assert_eq!(word["status"], "built_in", "{word}");
        assert_eq!(word["owner_layer"], Value::Null);
        let word = word["target"].as_str().unwrap().to_owned();
        assert_eq!(row(&app, &new).await["status"], "untranslated");

        let result = import(
            &app,
            &[(&own, "مكثف التدفق"), (&built_in, &word), (&new, "شحنة")],
        )
        .await;
        assert_eq!(
            (&result["imported"], &result["skipped"], &result["errors"]),
            (&json!(1), &json!(2), &json!([])),
            "{result}"
        );
        assert_eq!(row(&app, &new).await["target"], "شحنة");
        assert_eq!(row(&app, &built_in).await["status"], "built_in");

        // negative: a name that belongs to an app is not changed here, and
        // nothing else in the file is written.
        let result = import(&app, &[(&own, "شيء آخر"), (&new, "حمولة")]).await;
        assert_eq!(result["imported"], 0, "{result}");
        assert!(
            result["errors"][0].as_str().unwrap().contains("product"),
            "{result}"
        );
        assert_eq!(row(&app, &new).await["target"], "شحنة");
    });
}

// regression: the drafting job writes under the customer layer, a person's
// change goes to another one, and accepting a draft was always refused.
#[test]
fn a_person_takes_over_a_draft() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let entity = new_type(&app, "Flux capacitor", &[("charge", "Flux charge")]).await;
        let reference = format!("{entity}.charge");
        let key = format!("attribute:{reference}");
        store(&app, "attribute", &reference, "شحنة", "customer", "draft").await;
        let draft = row(&app, &key).await;
        assert_eq!(
            (&draft["status"], &draft["owner_layer"]),
            (&json!("draft"), &Value::Null),
            "{draft}"
        );

        let result = import(&app, &[(&key, "شحنة")]).await;
        assert_eq!(result["imported"], 1, "{result}");
        let accepted = row(&app, &key).await;
        assert_eq!(accepted["status"], "reviewed", "{accepted}");
        assert_eq!(accepted["owner_layer"], "project");
    });
}
