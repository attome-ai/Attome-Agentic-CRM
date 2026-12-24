//! L2-T4: a new quality issue goes to the entity's domain steward with a due
//! date from the target, its owner moves it through its statuses (accepting
//! needs a reason), and a reader of profiles who may not read the entity
//! sees none of its issues. L2-T10: the list's total counts only the issues
//! of records the caller may read, so it never gives away an entity-wide
//! count to someone who reads only part of the entity.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use chrono::{DateTime, Utc};
use serde_json::json;
use uuid::Uuid;

async fn install(app: &TestApp, pack: &str) {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../packs")
        .join(pack)
        .join("changesets");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .flatten()
        .map(|e| e.path())
        .collect();
    files.sort();
    for file in &files {
        let value: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(file).expect("read"))
                .expect("pack changeset JSON");
        attome_api::changeset::boot::apply_pack_document(&app.state, &value)
            .await
            .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
    }
}

async fn grant(app: &TestApp, user: Uuid, key: &str) {
    attome_security::db::ensure_privilege(
        app.db(),
        key,
        key,
        "test grant",
        attome_core::changeset::Layer::Project,
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO user_account_mm_privilege (id, user_ref, privilege_ref, is_active, created_at) \
         SELECT uuidv7(), $1, id, true, now() FROM privilege WHERE key = $2",
    )
    .bind(user)
    .bind(key)
    .execute(app.db())
    .await
    .unwrap();
}

// feature: L2
// negative: PATCH /api/v1/admin/data/quality/issues/{id}
#[test]
fn issues_assigned_and_hidden_from_non_readers() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app, "crm").await;
        let steward = attome_testapp::seed_user(app.db(), "issue-steward").await;
        grant(&app, steward.id, "metadata.read").await;
        grant(&app, steward.id, "account.read").await;
        let outsider = attome_testapp::seed_user(app.db(), "issue-outsider").await;
        grant(&app, outsider.id, "metadata.read").await;

        let domain: Uuid = sqlx::query_scalar(
            "INSERT INTO data_domain (name, owner_layer) VALUES ($1, 'customer') RETURNING id",
        )
        .bind(format!("Issue domain {}", Uuid::now_v7().simple()))
        .fetch_one(app.db())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO governance_role (domain_ref, user_id, role) VALUES ($1, $2, 'steward')",
        )
        .bind(domain)
        .bind(steward.id)
        .execute(app.db())
        .await
        .unwrap();
        sqlx::query("UPDATE entity_info SET domain_ref = $1 WHERE logicalname = 'account'")
            .bind(domain)
            .execute(app.db())
            .await
            .unwrap();

        // regression: a day limit, once set, could not be taken away.
        for (body, limit) in [
            (
                json!({"issue_sla_days": 3, "timeliness_days": 30}),
                json!(30),
            ),
            (json!({"issue_sla_days": 3}), json!(null)),
        ] {
            let (status, target) = app
                .request(
                    Method::PUT,
                    "/api/v1/admin/data/quality/targets/account",
                    Some(body),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{target}");
            assert_eq!(target["timeliness_days"], limit, "{target}");
        }

        let ctx = app
            .state
            .base
            .security
            .resolve(app.admin.id)
            .await
            .expect("ctx");
        let (account, _) = attome_records::entity_crud::create_record_for(
            &app.state,
            &ctx,
            app.admin.id,
            "account",
            json!({"name": "Issue Co"}),
        )
        .await
        .expect("account");
        let issue: Uuid = sqlx::query_scalar(
            "INSERT INTO quality_issue (entity_logicalname, period, dimension, record_id, \
                                        field_logicalname, detail) \
             VALUES ('account', to_char(now(), 'YYYY-MM-DD'), 'completeness', $1, 'phone', \
                     'phone is empty') RETURNING id",
        )
        .bind(account)
        .fetch_one(app.db())
        .await
        .unwrap();

        let meta = app.state.entities.load().get("account").cloned().unwrap();
        attome_api::quality::routing::assign_open(app.db(), &meta)
            .await
            .expect("assign");
        let (owner, detected, due): (Option<Uuid>, DateTime<Utc>, Option<DateTime<Utc>>) =
            sqlx::query_as("SELECT owner_id, detected_at, due_at FROM quality_issue WHERE id = $1")
                .bind(issue)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(owner, Some(steward.id), "the domain steward owns it");
        assert_eq!(
            due.unwrap() - detected,
            chrono::Duration::days(3),
            "due in the target's days"
        );

        let (status, listed) = app
            .request(
                Method::GET,
                &format!(
                    "/api/v1/admin/data/quality/issues?entity=account&status=open,in_progress&owner_id={}",
                    steward.id
                ),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        assert!(
            listed["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["id"] == issue.to_string()),
            "{listed}"
        );
        // negative: a status nobody knows.
        let (status, _) = app
            .request(
                Method::GET,
                "/api/v1/admin/data/quality/issues?status=open,lost",
                None,
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let (status, hidden) = app
            .request_as(
                &outsider.cookie,
                Method::GET,
                "/api/v1/admin/data/quality/issues?entity=account",
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{hidden}");
        assert!(
            hidden["items"].as_array().unwrap().is_empty(),
            "a reader who may not read accounts sees none of their issues: {hidden}"
        );

        let path = format!("/api/v1/admin/data/quality/issues/{issue}");
        let (status, _) = app
            .request_as(
                &outsider.cookie,
                Method::PATCH,
                &path,
                Some(json!({"status": "in_progress"})),
            )
            .await;
        assert_eq!(
            status,
            StatusCode::FORBIDDEN,
            "only who looks after it works it"
        );
        // regression: a domain's other stewards could not work its issues.
        let second = attome_testapp::seed_user(app.db(), "issue-second").await;
        grant(&app, second.id, "account.read").await;
        sqlx::query(
            "INSERT INTO governance_role (domain_ref, user_id, role) VALUES ($1, $2, 'steward')",
        )
        .bind(domain)
        .bind(second.id)
        .execute(app.db())
        .await
        .unwrap();
        let (status, _) = app
            .request_as(
                &second.cookie,
                Method::PATCH,
                &path,
                Some(json!({"status": "in_progress"})),
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, _) = app
            .request_as(
                &steward.cookie,
                Method::PATCH,
                &path,
                Some(json!({"status": "accepted"})),
            )
            .await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "accepting needs a reason"
        );
        let (status, _) = app
            .request_as(
                &steward.cookie,
                Method::PATCH,
                &path,
                Some(json!({"status": "accepted", "accepted_reason": "legacy rows"})),
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, reason): (String, Option<String>) =
            sqlx::query_as("SELECT status, accepted_reason FROM quality_issue WHERE id = $1")
                .bind(issue)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(status, "accepted");
        assert_eq!(reason.as_deref(), Some("legacy rows"));
    });
}

/// A role that reads `entity` at `level` (0 none, 1 team, 2 unit, 3 all),
/// given to `user`.
async fn read_at(app: &TestApp, user: Uuid, entity: &str, level: i16) {
    let role = Uuid::now_v7();
    sqlx::query("INSERT INTO role (id, name, owner_layer) VALUES ($1, $2, 'project')")
        .bind(role)
        .bind(format!("quality-reader-{role}"))
        .execute(app.db())
        .await
        .unwrap();
    let key = format!("{entity}.read");
    attome_security::db::ensure_privilege(
        app.db(),
        &key,
        &key,
        "test grant",
        attome_core::changeset::Layer::Project,
    )
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO role_mm_privilege (id, role_ref, privilege_ref, owner_layer)          SELECT uuidv7(), $1, id, 'project' FROM privilege WHERE key = $2",
    )
    .bind(role)
    .bind(&key)
    .execute(app.db())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO role_mm_entity_access             (id, role_ref, entity_ref, read_access_level, write_access_level, delete_access_level, owner_layer)          SELECT uuidv7(), $1, id, $3, 0, 0, 'project' FROM entity_info WHERE logicalname = $2",
    )
    .bind(role)
    .bind(entity)
    .bind(level)
    .execute(app.db())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO user_account_mm_role (id, user_ref, role_ref) VALUES (uuidv7(), $1, $2)",
    )
    .bind(user)
    .bind(role)
    .execute(app.db())
    .await
    .unwrap();
}

// feature: L2
#[test]
fn no_entity_totals_without_full_read() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app, "crm").await;
        let ctx = app
            .state
            .base
            .security
            .resolve(app.admin.id)
            .await
            .expect("ctx");
        // Two accounts the administrator owns, each with an open issue.
        let tag = Uuid::now_v7().simple().to_string();
        for n in 0..2 {
            let (account, _) = attome_records::entity_crud::create_record_for(
                &app.state,
                &ctx,
                app.admin.id,
                "account",
                json!({"name": format!("Totals {tag} {n}")}),
            )
            .await
            .expect("account");
            sqlx::query(
                "INSERT INTO quality_issue (entity_logicalname, period, dimension, record_id,                                             field_logicalname, detail)                  VALUES ('account', $2, 'completeness', $1, 'phone', 'phone is empty')",
            )
            .bind(account)
            .bind(format!("totals-{tag}"))
            .execute(app.db())
            .await
            .unwrap();
        }
        let list = "/api/v1/admin/data/quality/issues?entity=account&status=open&page_size=100";
        let mine = |body: &serde_json::Value| {
            body["items"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|i| i["period"] == format!("totals-{tag}"))
                .count()
        };

        // Someone who reads only their own team's accounts owns none of these.
        let partial = attome_testapp::seed_user(app.db(), "totals-partial").await;
        grant(&app, partial.id, "metadata.read").await;
        read_at(&app, partial.id, "account", 1).await;
        let (status, seen) = app
            .request_as(&partial.cookie, Method::GET, list, None)
            .await;
        assert_eq!(status, StatusCode::OK, "{seen}");
        assert_eq!(mine(&seen), 0, "{seen}");
        let shown = seen["items"].as_array().unwrap().len() as i64;
        assert_eq!(
            seen["total"].as_i64(),
            Some(shown),
            "the total counts only what the caller may see: {seen}"
        );

        // Someone who reads every account sees both, and a total to match.
        let full = attome_testapp::seed_user(app.db(), "totals-full").await;
        grant(&app, full.id, "metadata.read").await;
        read_at(&app, full.id, "account", 3).await;
        let (status, seen) = app.request_as(&full.cookie, Method::GET, list, None).await;
        assert_eq!(status, StatusCode::OK, "{seen}");
        assert_eq!(mine(&seen), 2, "{seen}");
        assert!(seen["total"].as_i64().unwrap() >= 2, "{seen}");
    });
}

// feature: L2
// regression: a problem that lasted got a new open issue every day, and no
// issue was ever closed once its check passed.
#[test]
fn a_problem_has_one_issue_until_it_is_solved() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        install(&app, "crm").await;
        let ctx = app
            .state
            .base
            .security
            .resolve(app.admin.id)
            .await
            .expect("ctx");
        let mut ids = Vec::new();
        for name in ["Twice A", "Twice B"] {
            let (id, _) = attome_records::entity_crud::create_record_for(
                &app.state,
                &ctx,
                app.admin.id,
                "account",
                json!({ "name": name }),
            )
            .await
            .expect("account");
            ids.push(id);
        }
        ids.sort();
        let (a, b) = (ids[0], ids[1]);
        let rule: Uuid = sqlx::query_scalar(
            "INSERT INTO match_rule (entity_logicalname, name, fields, threshold, created_by) \
             VALUES ('account', 'same name twice', '[]'::jsonb, 0.9, $1) RETURNING id",
        )
        .bind(app.admin.id)
        .fetch_one(app.db())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO duplicate_candidate \
                 (entity_logicalname, record_a, record_b, match_rule_id, score) \
             VALUES ('account', $1, $2, $3, 0.95)",
        )
        .bind(a)
        .bind(b)
        .bind(rule)
        .execute(app.db())
        .await
        .unwrap();
        // Found on an earlier day, and still so today.
        sqlx::query(
            "INSERT INTO quality_issue (entity_logicalname, period, dimension, record_id, \
                                        related_record_id, detail) \
             VALUES ('account', 'earlier', 'uniqueness', $1, $2, 'a pair')",
        )
        .bind(a)
        .bind(b)
        .execute(app.db())
        .await
        .unwrap();

        let rescore = async || {
            let mut after = None;
            loop {
                after = attome_api::quality::incremental::rescan_step(&app.state, "account", after)
                    .await
                    .expect("rescan");
                if after.is_none() {
                    break;
                }
            }
        };
        let states = async |record: Uuid| -> Vec<String> {
            sqlx::query_scalar(
                "SELECT status FROM quality_issue \
                  WHERE entity_logicalname = 'account' AND dimension = 'uniqueness' \
                    AND record_id = $1 ORDER BY detected_at, id",
            )
            .bind(record)
            .fetch_all(app.db())
            .await
            .unwrap()
        };
        rescore().await;
        assert_eq!(states(a).await, ["open"], "the earlier issue stands");
        assert_eq!(states(b).await, ["open"], "the other record gets its own");

        // One accepted as it is stays quiet.
        sqlx::query(
            "UPDATE quality_issue SET status = 'accepted', accepted_reason = 'known' \
              WHERE dimension = 'uniqueness' AND record_id = $1",
        )
        .bind(b)
        .execute(app.db())
        .await
        .unwrap();
        rescore().await;
        assert_eq!(states(b).await, ["accepted"]);

        // The pair is settled: nothing is wrong any more.
        sqlx::query(
            "UPDATE duplicate_candidate SET status = 'dismissed' \
              WHERE entity_logicalname = 'account' AND record_a = $1",
        )
        .bind(a)
        .execute(app.db())
        .await
        .unwrap();
        rescore().await;
        assert_eq!(states(a).await, ["resolved"]);
        assert_eq!(states(b).await, ["accepted"]);
    });
}
