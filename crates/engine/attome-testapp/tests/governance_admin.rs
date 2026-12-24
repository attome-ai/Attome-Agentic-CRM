//! L3-T9: a domain's steward edits only their own domain's policies. The
//! steward of another domain cannot create, edit or delete a policy there
//! (it is not even shown to them), and someone holding a lesser role in the
//! domain reads the policy but cannot change it.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::{TestApp, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::json;
use uuid::Uuid;

async fn domain(app: &TestApp, name: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO data_domain (name, owner_layer) VALUES ($1, 'customer') RETURNING id",
    )
    .bind(format!("{name} {}", Uuid::now_v7().simple()))
    .fetch_one(app.db())
    .await
    .unwrap()
}

async fn hold(app: &TestApp, domain: Uuid, user: Uuid, role: &str) {
    sqlx::query("INSERT INTO governance_role (domain_ref, user_id, role) VALUES ($1, $2, $3)")
        .bind(domain)
        .bind(user)
        .bind(role)
        .execute(app.db())
        .await
        .unwrap();
}

async fn policy_state(app: &TestApp, policy: Uuid) -> (String, i64) {
    sqlx::query_as("SELECT name_en, version::bigint FROM governance_policy WHERE id = $1")
        .bind(policy)
        .fetch_one(app.db())
        .await
        .unwrap()
}

// feature: L3
#[test]
fn steward_of_other_domain_cannot_edit_policy() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let (mine, theirs) = (
            domain(&app, "Sales data").await,
            domain(&app, "HR data").await,
        );
        let steward = seed_user(app.db(), "l3-steward").await;
        let consumer = seed_user(app.db(), "l3-consumer").await;
        hold(&app, mine, steward.id, "steward").await;
        hold(&app, theirs, consumer.id, "consumer").await;

        let (code, created) = app
            .request(
                Method::POST,
                "/api/v1/admin/governance/policies",
                Some(json!({ "domain_ref": theirs, "name_en": "Salary retention", "body_en": "Keep 7 years." })),
            )
            .await;
        assert_eq!(code, StatusCode::CREATED, "{created}");
        let policy: Uuid = created["id"].as_str().unwrap().parse().unwrap();
        let row_version = created["row_version"].clone();
        let path = format!("/api/v1/admin/governance/policies/{policy}");
        let before = policy_state(&app, policy).await;

        // The steward of another domain: the policy is not theirs to see.
        let (code, body) = app
            .request_as(
                &steward.cookie,
                Method::PATCH,
                &path,
                Some(json!({ "row_version": row_version, "name_en": "Taken over" })),
            )
            .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{body}");
        let (code, body) = app
            .request_as(
                &steward.cookie,
                Method::DELETE,
                &format!("{path}?row_version={row_version}"),
                None,
            )
            .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{body}");
        let (code, body) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                "/api/v1/admin/governance/policies",
                Some(json!({ "domain_ref": theirs, "name_en": "Planted", "body_en": "x" })),
            )
            .await;
        assert_eq!(code, StatusCode::FORBIDDEN, "{body}");

        // A consumer in the domain reads it but may not change it.
        let (code, body) = app
            .request_as(&consumer.cookie, Method::GET, &path, None)
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        let (code, body) = app
            .request_as(
                &consumer.cookie,
                Method::PATCH,
                &path,
                Some(json!({ "row_version": row_version, "name_en": "Changed" })),
            )
            .await;
        assert_eq!(code, StatusCode::FORBIDDEN, "{body}");

        assert_eq!(policy_state(&app, policy).await, before, "nothing changed");
        let planted: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM governance_policy WHERE domain_ref = $1 AND name_en = 'Planted'",
        )
        .bind(theirs)
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(planted, 0);

        // In their own domain the steward writes policies.
        let (code, body) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                "/api/v1/admin/governance/policies",
                Some(json!({ "domain_ref": mine, "name_en": "Deal retention", "body_en": "Keep 5 years." })),
            )
            .await;
        assert_eq!(code, StatusCode::CREATED, "{body}");
    });
}

// regression: a domain could not be placed under another one or taken out
// again, and the guide named a DELETE there was not.
#[test]
fn a_domain_is_placed_under_another_and_deleted_once_it_is_empty() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let base = "/api/v1/admin/governance/domains";
        let (code, customer) = app
            .request(Method::POST, base, Some(json!({ "name": "Customer" })))
            .await;
        assert_eq!(code, StatusCode::CREATED, "{customer}");
        assert_eq!(customer["governed_change"], false);
        let customer_path = format!("{base}/{}", customer["id"].as_str().unwrap());

        let (code, leads) = app
            .request(
                Method::POST,
                base,
                Some(json!({ "name": "Leads", "parent_ref": customer["id"] })),
            )
            .await;
        assert_eq!(code, StatusCode::CREATED, "{leads}");
        assert_eq!(leads["parent_ref"], customer["id"]);
        let leads_path = format!("{base}/{}", leads["id"].as_str().unwrap());

        // negative: not under its own sub-domain, nor under one that is not there.
        for parent in [leads["id"].clone(), json!(Uuid::now_v7())] {
            let (code, body) = app
                .request(
                    Method::PATCH,
                    &customer_path,
                    Some(json!({ "parent_ref": parent, "row_version": customer["row_version"] })),
                )
                .await;
            assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        }

        // negative: nor may two domains share a name.
        let (code, body) = app
            .request(Method::POST, base, Some(json!({ "name": " Leads " })))
            .await;
        assert_eq!(code, StatusCode::CONFLICT, "{body}");

        // negative: something still belongs to it.
        let delete = format!("{customer_path}?row_version={}", customer["row_version"]);
        let (code, body) = app.request(Method::DELETE, &delete, None).await;
        assert_eq!(code, StatusCode::CONFLICT, "{body}");

        // A field left out stays, `null` takes the domain out from under the other.
        let (code, renamed) = app
            .request(
                Method::PATCH,
                &leads_path,
                Some(json!({ "description": "People who asked", "row_version": leads["row_version"] })),
            )
            .await;
        assert_eq!(code, StatusCode::OK, "{renamed}");
        assert_eq!(renamed["parent_ref"], customer["id"]);
        let (code, body) = app
            .request(
                Method::PATCH,
                &leads_path,
                Some(json!({ "parent_ref": null, "row_version": renamed["row_version"] })),
            )
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["parent_ref"], json!(null));
        assert_eq!(body["name"], "Leads");
        let (code, body) = app.request(Method::DELETE, &delete, None).await;
        assert_eq!(code, StatusCode::NO_CONTENT, "{body}");
        let (code, _) = app.request(Method::GET, &customer_path, None).await;
        assert_eq!(code, StatusCode::NOT_FOUND);
    });
}

// regression: whoever administered compliance could create a domain and then
// not say who looks after it.
#[test]
fn a_compliance_administrator_names_the_people_of_a_domain() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let officer = seed_user(app.db(), "l3-officer").await;
        // A boot applies the platform changesets that bring it; a test does not.
        attome_security::db::ensure_privilege(
            app.db(),
            "admin.compliance",
            "Compliance",
            "test",
            attome_core::changeset::Layer::Platform,
        )
        .await
        .unwrap();
        let role = Uuid::now_v7();
        sqlx::query("INSERT INTO role (id, name, owner_layer) VALUES ($1, $2, 'project')")
            .bind(role)
            .bind(format!("compliance-{role}"))
            .execute(app.db())
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO role_mm_privilege (id, role_ref, privilege_ref, owner_layer) \
             SELECT uuidv7(), $1, id, 'project' FROM privilege WHERE key = 'admin.compliance'",
        )
        .bind(role)
        .execute(app.db())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO user_account_mm_role (id, user_ref, role_ref) VALUES (uuidv7(), $1, $2)",
        )
        .bind(officer.id)
        .bind(role)
        .execute(app.db())
        .await
        .unwrap();
        let owner = seed_user(app.db(), "l3-owner").await;
        let domain = domain(&app, "Finance data").await;
        let path = format!("/api/v1/admin/governance/domains/{domain}/roles");
        let owns = json!({ "user_id": owner.id, "role": "owner" });

        // negative: somebody with neither the area nor a part in it.
        let stranger = seed_user(app.db(), "l3-stranger").await;
        let (code, body) = app
            .request_as(&stranger.cookie, Method::PUT, &path, Some(owns.clone()))
            .await;
        assert_eq!(code, StatusCode::FORBIDDEN, "{body}");

        let (code, body) = app
            .request_as(&officer.cookie, Method::PUT, &path, Some(owns))
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        let (code, body) = app
            .request_as(&officer.cookie, Method::GET, &path, None)
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["items"][0]["user_id"], json!(owner.id));
    });
}
