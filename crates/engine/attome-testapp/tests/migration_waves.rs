//! A24-T4: a migration's waves against an in-memory source. A full load
//! creates the source's accounts and contacts (the metadata first, through
//! the admin primitives), each contact linked to its account by the source
//! key; a record keeps its source creator and creation time. A catch-up
//! load then reads only what changed since the full load began: the changed
//! account is updated in place (its creation time kept) and the new contact
//! is linked, with no duplicate.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::collections::BTreeMap;

use attome_document::import_jobs::{self, Phase, PhaseJob};
use attome_integration::connector::adapters::migration_source::{
    RateLimit, RecordPage, SourceConnector, SourceFile, SourceFuture, SourceModel, SourceRecord,
    SourceUser,
};
use attome_testapp::{TestApp, seed_user};
use attome_types::AppError;
use axum::http::{Method, StatusCode};
use chrono::{DateTime, Utc};
use serde_json::{Map, Value, json};
use uuid::Uuid;

/// The source: records per entity, read whole or changed after `since`.
#[derive(Default)]
struct Memory {
    records: BTreeMap<String, Vec<SourceRecord>>,
}

impl Memory {
    fn put(&mut self, entity: &str, id: &str, modified: DateTime<Utc>, fields: Value) {
        let Value::Object(mut fields) = fields else {
            panic!("fields are an object");
        };
        fields.insert("Id".into(), json!(id));
        let list = self.records.entry(entity.to_owned()).or_default();
        list.retain(|r| r.id != id);
        list.push(SourceRecord {
            id: id.to_owned(),
            modified_at: Some(modified.to_rfc3339()),
            fields,
        });
    }
}

impl SourceConnector for Memory {
    fn describe_model<'a>(&'a mut self) -> SourceFuture<'a, SourceModel> {
        Box::pin(async { Ok(SourceModel::default()) })
    }

    fn read_records<'a>(
        &'a mut self,
        entity: &'a str,
        since: Option<DateTime<Utc>>,
        _cursor: Option<&'a str>,
    ) -> SourceFuture<'a, RecordPage> {
        let records = self
            .records
            .get(entity)
            .into_iter()
            .flatten()
            .filter(|r| {
                let modified = r
                    .modified_at
                    .as_deref()
                    .and_then(|m| DateTime::parse_from_rfc3339(m).ok())
                    .map(|m| m.with_timezone(&Utc));
                match (since, modified) {
                    (Some(since), Some(modified)) => modified > since,
                    _ => true,
                }
            })
            .cloned()
            .collect();
        Box::pin(async move {
            Ok(RecordPage {
                records,
                next: None,
            })
        })
    }

    fn read_files<'a>(
        &'a mut self,
        _entity: &'a str,
        _record_id: &'a str,
    ) -> SourceFuture<'a, Vec<SourceFile>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn read_users<'a>(&'a mut self) -> SourceFuture<'a, Vec<SourceUser>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn rate_limit(&self) -> RateLimit {
        RateLimit::default()
    }
}

fn field(name: &str, attome_type: &str, lookup: Option<&str>) -> Value {
    json!({
        "name": name, "label": name, "source_type": attome_type, "attome_type": attome_type,
        "required": false, "lookup_target": lookup, "choices": [], "multi": false
    })
}

/// The mapping's target for source entity `source`, and for its field `of`.
fn target(mapping: &Value, source: &str, of: Option<&str>) -> String {
    let entity = mapping["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["source"] == source)
        .unwrap_or_else(|| panic!("{source} is mapped: {mapping}"));
    let name = match of {
        None => &entity["target"],
        Some(f) => &entity["attributes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["source"] == f)
            .unwrap_or_else(|| panic!("{source}.{f} is mapped: {entity}"))["target"],
    };
    name.as_str().unwrap().to_owned()
}

/// Starts the project's next wave and runs it from `source`, then stages,
/// validates and applies the imports it queued, in their order.
async fn wave(app: &TestApp, project: &str, source: &mut Memory) -> Value {
    let (status, row) = app
        .request(
            Method::POST,
            &format!("/api/v1/admin/migration-projects/{project}/waves"),
            Some(json!({ "system": "memory-source" })),
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{row}");
    let wave_id: Uuid = row["id"].as_str().unwrap().parse().unwrap();
    attome_api::migration_run::run_wave_with(&app.state, wave_id, "salesforce", source)
        .await
        .expect("the wave loads");
    let jobs: Vec<Uuid> = sqlx::query_scalar(
        "SELECT import_job_id FROM migration_wave_import WHERE wave_id = $1 ORDER BY seq",
    )
    .bind(wave_id)
    .fetch_all(app.db())
    .await
    .unwrap();
    assert!(!jobs.is_empty(), "the wave queued its imports");
    for job_id in jobs {
        let job = PhaseJob {
            job_id,
            dry_run: false,
        };
        for phase in [Phase::Stage, Phase::Validate, Phase::Apply] {
            import_jobs::run(&app.state, phase, &job)
                .await
                .unwrap_or_else(|e: AppError| panic!("{job_id} {}: {e}", phase.as_str()));
        }
        let (status, counts): (String, Value) =
            sqlx::query_as("SELECT status, counts FROM import_job WHERE id = $1")
                .bind(job_id)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(status, "applied", "{job_id}: {counts}");
    }
    row
}

/// The live records of `table`, by their source id.
async fn by_source_id(app: &TestApp, table: &str) -> BTreeMap<String, Map<String, Value>> {
    let rows: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT to_jsonb(t) FROM \"{table}\" t WHERE is_active = TRUE"
    ))
    .fetch_all(app.db())
    .await
    .unwrap();
    rows.into_iter()
        .map(|r| {
            let Value::Object(r) = r else { unreachable!() };
            let key = r["salesforce_id"].as_str().unwrap_or_default().to_owned();
            (key, r)
        })
        .collect()
}

fn time_of(value: &Value) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value.as_str().unwrap())
        .unwrap()
        .with_timezone(&Utc)
}

// feature: A24
#[test]
fn full_load_then_catch_up_keeps_links_and_history() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let tag = &Uuid::now_v7().simple().to_string()[20..];
        let account = format!("Wv{tag}Account");
        let contact = format!("Wv{tag}Contact");
        let creator = seed_user(app.db(), "wave-creator").await;
        let creator_email: String =
            sqlx::query_scalar("SELECT email FROM user_account WHERE id = $1")
                .bind(creator.id)
                .fetch_one(app.db())
                .await
                .unwrap();

        // A project (its target entity is any existing one: the waves read
        // the model mapping) and its drafted mapping.
        let (status, holder) = app
            .request(
                Method::POST,
                "/api/v1/admin/entities",
                Some(json!({ "logicalname": format!("wvp_{tag}"), "name": "Wave project" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{holder}");
        let registry = attome_core::build_registry(app.db()).await.unwrap();
        app.state.entities.swap(registry);
        let (status, project) = app
            .request(
                Method::POST,
                "/api/v1/admin/migration-projects",
                Some(json!({
                    "name": format!("waves {tag}"),
                    "source_kind": "connector",
                    "target_entity": format!("wvp_{tag}"),
                })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{project}");
        let project = project["id"].as_str().unwrap().to_owned();
        let (status, doc) = app
            .request(
                Method::POST,
                &format!("/api/v1/admin/migration-projects/{project}/model-mapping/draft"),
                Some(json!({ "source_model": {
                    "entities": [
                        { "name": account, "label": "Account", "custom": true,
                          "fields": [field("Title", "text", None)] },
                        { "name": contact, "label": "Contact", "custom": true,
                          "fields": [field("Surname", "text", None),
                                     field("AccountId", "lookup", Some(&account))] },
                    ],
                    "users": [{ "id": "005C", "name": "Creator", "email": creator_email, "active": true }],
                } })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{doc}");
        let mapping = &doc["mapping"];
        assert_eq!(
            mapping["users"][0]["target"],
            json!(creator.id.to_string()),
            "the source person maps by email"
        );
        let account_table = target(mapping, &account, None);
        let contact_table = target(mapping, &contact, None);
        let title = target(mapping, &account, Some("Title"));
        let surname = target(mapping, &contact, Some("Surname"));
        let link = target(mapping, &contact, Some("AccountId"));

        let long_ago: DateTime<Utc> = "2020-06-01T00:00:00Z".parse().unwrap();
        let mut source = Memory::default();
        for (id, name) in [("001A", "Acme"), ("001B", "Globex")] {
            source.put(
                &account,
                id,
                long_ago,
                json!({
                    "Title": name,
                    "CreatedDate": "2020-01-02T03:04:05.000+0000",
                    "CreatedById": "005C",
                }),
            );
        }
        source.put(
            &contact,
            "003A",
            long_ago,
            json!({ "Surname": "Sara", "AccountId": "001A" }),
        );

        // The full load.
        let first = wave(&app, &project, &mut source).await;
        assert_eq!(first["kind"], "full", "{first}");
        let accounts = by_source_id(&app, &account_table).await;
        assert_eq!(accounts.len(), 2, "{accounts:?}");
        let acme = &accounts["001A"];
        assert_eq!(acme[&title], "Acme");
        assert_eq!(
            time_of(&acme["created_at"]),
            "2020-01-02T03:04:05Z".parse::<DateTime<Utc>>().unwrap(),
            "the source's creation time"
        );
        assert_eq!(acme["created_by"], json!(creator.id.to_string()));
        let contacts = by_source_id(&app, &contact_table).await;
        assert_eq!(contacts.len(), 1, "{contacts:?}");
        assert_eq!(contacts["003A"][&surname], "Sara");
        assert_eq!(
            contacts["003A"][&link], acme["id"],
            "linked by the source key"
        );

        // A catch-up: one account changed, one contact added.
        let now = Utc::now();
        source.put(
            &account,
            "001A",
            now,
            json!({
                "Title": "Acme Holdings",
                "CreatedDate": "2020-01-02T03:04:05.000+0000",
                "CreatedById": "005C",
            }),
        );
        source.put(
            &contact,
            "003B",
            now,
            json!({ "Surname": "Omar", "AccountId": "001B" }),
        );
        let second = wave(&app, &project, &mut source).await;
        assert_eq!(second["kind"], "catch_up", "{second}");
        let accounts = by_source_id(&app, &account_table).await;
        assert_eq!(accounts.len(), 2, "updated in place: {accounts:?}");
        assert_eq!(accounts["001A"][&title], "Acme Holdings");
        assert_eq!(accounts["001A"]["id"], acme["id"]);
        assert_eq!(
            time_of(&accounts["001A"]["created_at"]),
            time_of(&acme["created_at"]),
            "an update keeps the creation time"
        );
        assert_eq!(accounts["001B"][&title], "Globex", "unchanged, not re-read");
        let contacts = by_source_id(&app, &contact_table).await;
        assert_eq!(contacts.len(), 2, "{contacts:?}");
        assert_eq!(contacts["003B"][&link], accounts["001B"]["id"]);
        assert_eq!(contacts["003A"][&link], acme["id"]);
    });
}
