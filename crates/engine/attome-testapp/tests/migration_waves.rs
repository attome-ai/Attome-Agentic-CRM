//! A24-T4: a migration's waves against an in-memory source. A full load
//! creates the source's accounts and contacts (the metadata first, through
//! the admin primitives), each contact linked to its account by the source
//! key; a record keeps its source creator and creation time. A catch-up
//! load then reads only what changed since the full load began: the changed
//! account is updated in place (its creation time kept) and the new contact
//! is linked, with no duplicate. The imports go on one record type after the
//! other, a link to a record that comes later is set at the end, and taking
//! the load back takes such a record back too.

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

/// A project that reads the in-memory source, and its drafted mapping.
async fn drafted(app: &TestApp, tag: &str, model: Value) -> (String, Value) {
    let (status, project) = app
        .request(
            Method::POST,
            "/api/v1/admin/migration-projects",
            // It names its system and no entity.
            Some(json!({
                "name": format!("waves {tag}"),
                "source_kind": "connector",
                "source_ref": "memory-source",
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{project}");
    let project = project["id"].as_str().unwrap().to_owned();
    let (status, doc) = app
        .request(
            Method::POST,
            &format!("/api/v1/admin/migration-projects/{project}/model-mapping/draft"),
            Some(json!({ "source_model": model })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{doc}");
    (project, doc["mapping"].clone())
}

/// Whether the validation of import `job` waits in the queue.
async fn let_go(app: &TestApp, job: Uuid) -> bool {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM apalis.jobs \
                        WHERE job::text LIKE '%import_validate%' AND job::text LIKE '%' || $1 || '%')",
    )
    .bind(job.to_string())
    .fetch_one(app.db())
    .await
    .unwrap()
}

async fn status_of(app: &TestApp, job: Uuid) -> (String, Value) {
    sqlx::query_as("SELECT status, counts FROM import_job WHERE id = $1")
        .bind(job)
        .fetch_one(app.db())
        .await
        .unwrap()
}

/// Starts the project's next wave and runs it from `source`, then writes the
/// imports it staged in the order the wave lets them go, and sets the links
/// that had to wait. Answers the wave and how many turns its imports took.
async fn wave(app: &TestApp, project: &str, source: &mut Memory) -> (Value, usize) {
    let (status, row) = app
        .request(
            Method::POST,
            &format!("/api/v1/admin/migration-projects/{project}/waves"),
            Some(json!({})),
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
    let run = async |phase: Phase, job: &PhaseJob| {
        import_jobs::run(&app.state, phase, job)
            .await
            .unwrap_or_else(|e: AppError| panic!("{} {}: {e}", job.job_id, phase.as_str()));
    };
    for job_id in &jobs {
        let stage = PhaseJob {
            stage_only: true,
            ..PhaseJob::whole(*job_id)
        };
        run(Phase::Stage, &stage).await;
        assert_eq!(status_of(app, *job_id).await.0, "staged", "it waits");
    }
    let mut turns = 0;
    let mut left = jobs;
    while attome_api::migration_links::advance(&app.state, wave_id)
        .await
        .expect("the wave goes on")
        .is_some()
    {
        turns += 1;
        // negative: no second load starts while this one is being written.
        let (status, refused) = app
            .request(
                Method::POST,
                &format!("/api/v1/admin/migration-projects/{project}/waves"),
                Some(json!({})),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{refused}");
        let mut waiting = Vec::new();
        for job_id in left {
            if !let_go(app, job_id).await {
                waiting.push(job_id);
                continue;
            }
            for phase in [Phase::Validate, Phase::Apply] {
                run(phase, &PhaseJob::whole(job_id)).await;
            }
            let (status, counts) = status_of(app, job_id).await;
            assert_eq!(status, "applied", "{job_id}: {counts}");
        }
        left = waiting;
    }
    assert!(left.is_empty(), "every import had its turn");
    let ctx = attome_security::resolve_uncached(app.db(), app.admin.id)
        .await
        .expect("the administrator's access");
    while attome_api::migration_links::fill(&app.state, &ctx, wave_id)
        .await
        .expect("the links are set")
    {}
    (row, turns)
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

        let (project, mapping) = drafted(
            &app,
            tag,
            json!({
                "entities": [
                    // Named before the accounts its records link to.
                    { "name": contact, "label": "Contact", "custom": true,
                      "fields": [field("Surname", "text", None),
                                 field("AccountId", "lookup", Some(&account))] },
                    { "name": account, "label": "Account", "custom": true,
                      "fields": [field("Title", "text", None),
                                 field("ParentId", "lookup", Some(&account))] },
                ],
                "users": [{ "id": "005C", "name": "Creator", "email": creator_email, "active": true }],
            }),
        )
        .await;
        let mapping = &mapping;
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
        let parent = target(mapping, &account, Some("ParentId"));

        let long_ago: DateTime<Utc> = "2020-06-01T00:00:00Z".parse().unwrap();
        let mut source = Memory::default();
        // The first account's parent comes after it, the second's never.
        for (id, name, parent) in [("001A", "Acme", "001B"), ("001B", "Globex", "001X")] {
            source.put(
                &account,
                id,
                long_ago,
                json!({
                    "Title": name,
                    "ParentId": parent,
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
        let (first, turns) = wave(&app, &project, &mut source).await;
        assert_eq!(first["kind"], "full", "{first}");
        assert_eq!(turns, 2, "the accounts, then the contacts");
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
        // regression: a row was refused for good when its link pointed to a
        // record that came later in the load.
        assert_eq!(acme[&parent], accounts["001B"]["id"], "linked at the end");
        assert_eq!(accounts["001B"][&parent], Value::Null, "never sent");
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
                "ParentId": "001B",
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
        let (second, _) = wave(&app, &project, &mut source).await;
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

// regression: a record whose link was set after its import counted as changed
// by somebody, so taking the load back left it.
#[test]
fn taking_a_load_back_takes_back_records_linked_at_its_end() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let tag = &Uuid::now_v7().simple().to_string()[20..];
        let place = format!("Wv{tag}Place");
        let (project, mapping) = drafted(
            &app,
            tag,
            json!({ "entities": [
                { "name": place, "label": "Place", "custom": true,
                  "fields": [field("Title", "text", None),
                             field("ParentId", "lookup", Some(&place))] },
            ] }),
        )
        .await;
        let table = target(&mapping, &place, None);
        let parent = target(&mapping, &place, Some("ParentId"));
        let mut source = Memory::default();
        for (id, above) in [("p1", "p2"), ("p2", ""), ("p3", "p1")] {
            source.put(
                &place,
                id,
                Utc::now(),
                json!({ "Title": id, "ParentId": above }),
            );
        }
        let (row, _) = wave(&app, &project, &mut source).await;
        let places = by_source_id(&app, &table).await;
        assert_eq!(places["p1"][&parent], places["p2"]["id"]);
        assert_eq!(places["p3"][&parent], places["p1"]["id"]);

        // Somebody changes one of them; it stays.
        let (status, body) = app
            .request_with(
                Method::PATCH,
                &format!("/api/v1/{table}/{}", places["p2"]["id"].as_str().unwrap()),
                &[("If-Match", &format!("\"{}\"", places["p2"]["row_version"]))],
                Some(json!({ (target(&mapping, &place, Some("Title"))): "Changed" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let wave_id = row["id"].as_str().unwrap();
        let (status, taken) = app
            .request(
                Method::POST,
                &format!("/api/v1/admin/migration-projects/{project}/waves/{wave_id}/rollback"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{taken}");
        assert_eq!(taken["undone"], 1, "{taken}");
        let job: Uuid = sqlx::query_scalar(
            "SELECT import_job_id FROM migration_wave_import WHERE wave_id = $1::uuid",
        )
        .bind(wave_id)
        .fetch_one(app.db())
        .await
        .unwrap();
        import_jobs::run(&app.state, Phase::Undo, &PhaseJob::whole(job))
            .await
            .expect("the import is undone");
        let (_, counts) = status_of(&app, job).await;
        assert_eq!(counts["undo"]["reverted"], 2, "{counts}");
        let left: Vec<String> = by_source_id(&app, &table).await.into_keys().collect();
        assert_eq!(left, ["p2"], "{counts}");
    });
}
