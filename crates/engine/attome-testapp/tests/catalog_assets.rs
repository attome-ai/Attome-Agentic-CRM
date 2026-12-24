//! L4-T2: the catalog asset index is filled from the metadata, keeps the
//! descriptions people wrote, and drops assets that no longer exist.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_core::changeset::Layer;
use attome_testapp::{TestApp, TestUser, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

async fn rebuild(app: &TestApp) -> attome_api::catalog_index::RebuildCounts {
    attome_api::catalog_index::rebuild_assets(&app.state)
        .await
        .unwrap()
}

/// An entity of its own with `fields`; its logical name and id.
async fn entity(app: &TestApp, prefix: &str, fields: &[Value]) -> (String, Uuid) {
    let name = format!("{prefix}_{}", &Uuid::now_v7().simple().to_string()[..12]);
    let (status, created) = app
        .request(
            Method::POST,
            "/api/v1/admin/entities",
            Some(json!({ "logicalname": name, "name": format!("Name of {name}") })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let id: Uuid = created["id"].as_str().unwrap().parse().unwrap();
    for field in fields {
        let (status, body) = app
            .request(
                Method::POST,
                &format!("/api/v1/admin/entities/{id}/fields"),
                Some(field.clone()),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
    }
    let registry = attome_core::build_registry(app.db()).await.unwrap();
    app.state.entities.swap(registry);
    (name, id)
}

/// A person whose one role holds the privileges `keys`, and reads every record
/// of `entity`, one by one and in bulk.
async fn person_with(app: &TestApp, label: &str, keys: &[&str], entity: &str) -> TestUser {
    let (status, role) = app
        .request(
            Method::POST,
            "/api/v1/admin/security/roles",
            Some(json!({ "name": format!("{label}-{}", Uuid::now_v7().simple()) })),
        )
        .await;
    assert!(status.is_success(), "{status} {role}");
    let role_id = role["id"].as_str().unwrap().to_owned();
    for key in keys {
        attome_security::db::ensure_privilege(app.db(), key, key, "test", Layer::Project)
            .await
            .unwrap();
        let (status, body) = app
            .request(
                Method::POST,
                "/api/v1/admin/security/role-grants",
                Some(json!({ "role_id": role_id, "privilege_key": key })),
            )
            .await;
        assert!(status.is_success(), "{key}: {status} {body}");
    }
    let (status, body) = app
        .request(
            Method::POST,
            "/api/v1/admin/security/role-entity-access",
            Some(json!({ "role_id": role_id, "entity": entity, "read_access_level": 3 })),
        )
        .await;
    assert!(status.is_success(), "{status} {body}");
    sqlx::query("UPDATE role SET bulk_field_mode = 0 WHERE id = $1::uuid")
        .bind(&role_id)
        .execute(app.db())
        .await
        .unwrap();
    let user = seed_user(app.db(), label).await;
    sqlx::query("INSERT INTO user_account_mm_role (user_ref, role_ref) VALUES ($1, $2::uuid)")
        .bind(user.id)
        .bind(&role_id)
        .execute(app.db())
        .await
        .unwrap();
    user
}

// feature: L4
#[test]
fn rebuild_indexes_every_kind_and_removes_deleted() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        // An entity the metadata has, a written description on it, and a row
        // for an asset that does not exist, before the rebuild.
        let entity: Option<String> = sqlx::query_scalar(
            "SELECT logicalname FROM entity_info WHERE is_active IS NOT FALSE               ORDER BY logicalname LIMIT 1",
        )
        .fetch_optional(app.db())
        .await
        .unwrap();
        let Some(entity) = entity else {
            return;
        };
        sqlx::query(
            "INSERT INTO catalog_asset (kind, ref, name_en) VALUES ('view', 'no-such-view', 'Gone')              ON CONFLICT (kind, ref) DO NOTHING",
        )
        .execute(app.db())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO catalog_asset (kind, ref, description_en, description_status)              VALUES ('entity', $1, 'Written by a person', 'reviewed')              ON CONFLICT (kind, ref) DO UPDATE SET description_en = EXCLUDED.description_en,                     description_status = 'reviewed'",
        )
        .bind(&entity)
        .execute(app.db())
        .await
        .unwrap();

        let counts = rebuild(&app).await;
        assert!(counts.indexed > 0);
        assert!(counts.written > 0);
        assert!(counts.removed >= 1);

        let kinds: Vec<String> =
            sqlx::query_scalar("SELECT DISTINCT kind FROM catalog_asset ORDER BY kind")
                .fetch_all(app.db())
                .await
                .unwrap();
        for kind in ["agent_tool", "attribute", "entity"] {
            assert!(kinds.iter().any(|k| k == kind), "{kind} in {kinds:?}");
        }
        let gone: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM catalog_asset WHERE kind = 'view' AND ref = 'no-such-view'",
        )
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(gone, 0);
        let (description, status): (Option<String>, String) = sqlx::query_as(
            "SELECT description_en, description_status FROM catalog_asset \
              WHERE kind = 'entity' AND ref = $1",
        )
        .bind(&entity)
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(description.as_deref(), Some("Written by a person"));
        assert_eq!(status, "reviewed");
        let searchable: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM catalog_asset \
              WHERE kind = 'entity' AND ref = $1 AND search IS NOT NULL",
        )
        .bind(&entity)
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(searchable, 1, "the entity has a search vector");
    });
}

/// An asset carries its entity's data domain, its label and its Arabic name;
/// what a person wrote is found by the search; and a rebuild leaves alone what
/// did not change.
// feature: L4
// regression: no asset ever had a domain or an Arabic name, a description was
// never found, and every rebuild wrote the whole index again.
#[test]
fn an_asset_carries_its_domain_label_and_both_names() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let (name, id) = entity(
            &app,
            "cad",
            &[
                json!({ "logicalname": "mobile", "name": "Mobile", "field_type": "text" }),
                json!({ "logicalname": "status", "name": "Status", "field_type": "text" }),
            ],
        )
        .await;
        let domain: Uuid = sqlx::query_scalar(
            "INSERT INTO data_domain (name, owner_layer) VALUES ($1, 'customer') RETURNING id",
        )
        .bind(format!("Domain of {name}"))
        .fetch_one(app.db())
        .await
        .unwrap();
        sqlx::query("UPDATE entity_info SET domain_ref = $1 WHERE id = $2")
            .bind(domain)
            .bind(id)
            .execute(app.db())
            .await
            .unwrap();
        // The classification a field had before there were labels counts.
        sqlx::query(
            "UPDATE attribute_info SET data_classification = 'personal' \
              WHERE entity_ref = $1 AND logicalname = 'mobile'",
        )
        .bind(id)
        .execute(app.db())
        .await
        .unwrap();
        rebuild(&app).await;

        let read = async |reference: String| -> (Option<Uuid>, Option<String>, Option<String>) {
            sqlx::query_as(
                "SELECT domain_ref, label, name_ar FROM catalog_asset \
                  WHERE kind IN ('entity', 'attribute') AND ref = $1",
            )
            .bind(reference)
            .fetch_one(app.db())
            .await
            .unwrap()
        };
        assert_eq!(read(name.clone()).await, (Some(domain), None, None));
        let mobile = read(format!("{name}.mobile")).await;
        assert_eq!(mobile.0, Some(domain));
        assert_eq!(mobile.1.as_deref(), Some("personal"));
        let status = read(format!("{name}.status")).await;
        assert_eq!(status.1, None, "an ordinary field has no label");
        assert_eq!(status.2.as_deref(), Some("الحالة"));

        // A description is found from the moment it is written.
        let (_, listed) = app
            .request(
                Method::GET,
                &format!("/api/v1/catalog/assets?kind=entity&ref={name}"),
                None,
            )
            .await;
        assert_eq!(listed["total"], 1, "{listed}");
        let asset = listed["items"][0]["id"].as_str().unwrap().to_owned();
        let word = format!("zebra{}", &Uuid::now_v7().simple().to_string()[20..]);
        let (status, drafted) = app
            .request_with(
                Method::PATCH,
                &format!("/api/v1/catalog/assets/{asset}/description"),
                &[("if-match", "\"0\"")],
                Some(json!({ "description_en": format!("The {word} we counted.") })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{drafted}");
        let found = async |word: &str| -> Value {
            let (status, page) = app
                .request(
                    Method::GET,
                    &format!("/api/v1/catalog/assets?q={word}"),
                    None,
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{page}");
            page["total"].clone()
        };
        assert_eq!(found(&word).await, 1);
        assert_eq!(found(&word[..word.len() - 3]).await, 1, "while it is typed");

        // A rebuild keeps it, and writes nothing that did not change.
        let written = async || -> chrono::DateTime<chrono::Utc> {
            sqlx::query_scalar("SELECT updated_at FROM catalog_asset WHERE id = $1::uuid")
                .bind(&asset)
                .fetch_one(app.db())
                .await
                .unwrap()
        };
        let before = written().await;
        rebuild(&app).await;
        assert_eq!(written().await, before, "an unchanged asset is left alone");
        assert_eq!(found(&word).await, 1, "the description stays");

        // An emptied description goes, and the one of the metadata comes back.
        let (status, cleared) = app
            .request_with(
                Method::PATCH,
                &format!("/api/v1/catalog/assets/{asset}/description"),
                &[("if-match", "\"1\"")],
                Some(json!({ "description_en": "", "description_ar": "" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{cleared}");
        assert_eq!(cleared["description_status"], "missing", "{cleared}");
        assert_eq!(found(&word).await, 0);
    });
}

/// L4-T3: a person with `metadata.read` and read access to an entity sees
/// its readable attributes in the catalogue; a sensitive attribute, or one
/// labelled as such, without its field grant is never named, not in the list,
/// not in the fields, not in the profile and not in the lineage. Without `metadata.read` the catalogue is
/// refused.
// feature: L4
// negative: catalog_get_asset
#[test]
fn hidden_attribute_never_listed() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let (name, _) = entity(
            &app,
            "cat",
            &[
                json!({ "logicalname": "title", "name": "title", "field_type": "text" }),
                json!({ "logicalname": "secret_code", "name": "secret_code",
                        "field_type": "text", "is_sensitive": true }),
                json!({ "logicalname": "base_salary", "name": "base_salary",
                        "field_type": "number", "sensitivity": "financial" }),
            ],
        )
        .await;
        rebuild(&app).await;
        // Its profile has a summary of all three.
        sqlx::query(
            "INSERT INTO data_profile \
                 (entity_logicalname, created_by, status, row_count, fields, completed_at) \
             VALUES ($1, $2, 'completed', 3, $3, now())",
        )
        .bind(&name)
        .bind(app.admin.id)
        .bind(json!([
            { "field": "title", "null_pct": 0 },
            { "field": "secret_code", "null_pct": 0 },
            { "field": "base_salary", "null_pct": 0 }
        ]))
        .execute(app.db())
        .await
        .unwrap();

        // A role with metadata.read and read access to the entity.
        let read_key = format!("{name}.read");
        let reader = person_with(
            &app,
            "catalog-reader",
            &["metadata.read", read_key.as_str()],
            &name,
        )
        .await;

        // The listing shows the entity to this reader, and not the attribute.
        let (status, listed) = app
            .request_as(
                &reader.cookie,
                Method::GET,
                &format!("/api/v1/catalog/assets?kind=entity&ref={name}"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        assert_eq!(listed["total"], 1, "{listed}");
        let path = format!(
            "/api/v1/catalog/assets/{}",
            listed["items"][0]["id"].as_str().unwrap()
        );
        for kept_back in ["secret_code", "base_salary"] {
            let (_, hidden) = app
                .request_as(
                    &reader.cookie,
                    Method::GET,
                    &format!("/api/v1/catalog/assets?ref={name}.{kept_back}"),
                    None,
                )
                .await;
            assert_eq!(hidden["total"], 0, "{hidden}");
        }

        let (status, detail) = app
            .request_as(&reader.cookie, Method::GET, &path, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        let names: Vec<&str> = detail["fields"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|f| f["logicalname"].as_str())
            .collect();
        assert!(names.contains(&"title"), "{detail}");
        assert!(detail["profile"].to_string().contains("title"), "{detail}");
        // regression: the profile named it all the same, and a label alone did
        // not keep an attribute back.
        assert!(!detail.to_string().contains("secret_code"), "{detail}");
        assert!(!detail.to_string().contains("base_salary"), "{detail}");

        // Whoever looks after the catalogue sees that it is there, without the
        // privilege of its readers and without the values of the records.
        // regression: the menu offered them the page, which refused them.
        let keeper = person_with(
            &app,
            "catalog-keeper",
            &["admin.compliance", read_key.as_str()],
            &name,
        )
        .await;
        let (status, kept) = app
            .request_as(&keeper.cookie, Method::GET, &path, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{kept}");
        assert!(kept["fields"].to_string().contains("secret_code"), "{kept}");
        assert!(
            !kept["profile"].to_string().contains("secret_code"),
            "{kept}"
        );
        // They write a description and approve it.
        let version = &kept["asset"]["row_version"];
        let (status, drafted) = app
            .request_as_with(
                &keeper.cookie,
                Method::PATCH,
                &format!("{path}/description"),
                &[("if-match", &format!("\"{version}\""))],
                Some(json!({ "description_en": "One row per case." })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{drafted}");
        let (status, approved) = app
            .request_as_with(
                &keeper.cookie,
                Method::POST,
                &format!("{path}/description/approve"),
                &[("if-match", &format!("\"{}\"", drafted["row_version"]))],
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{approved}");
        assert_eq!(approved["description_status"], "reviewed", "{approved}");

        // An administrator sees every attribute.
        let (status, full) = app.request(Method::GET, &path, None).await;
        assert_eq!(status, StatusCode::OK);
        assert!(full["fields"].to_string().contains("secret_code"), "{full}");
        assert!(
            full["profile"].to_string().contains("secret_code"),
            "{full}"
        );

        // Without metadata.read the catalogue is refused.
        let outsider = seed_user(app.db(), "catalog-outsider").await;
        let (status, _) = app
            .request_as(&outsider.cookie, Method::GET, &path, None)
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    });
}
