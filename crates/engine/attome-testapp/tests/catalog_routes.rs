//! L4-T4: the asset catalogue routes end to end: search with facets, the
//! asset page, a drafted then approved description (each with If-Match),
//! and an access request decided by the owner with a role grant, which the
//! people who look after the data and the person who asked are told of. L4-T5:
//! the personal data map. L4-T8: a non-owner never decides a request.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::{TestApp, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

// feature: L4
// negative: PATCH /api/v1/catalog/assets/{id}/description, POST /api/v1/catalog/assets/{id}/description/approve, POST /api/v1/catalog/assets/{id}/access-requests, POST /api/v1/catalog/access-requests/{id}/decide
#[test]
fn search_page_describe_and_request_access() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let token = format!("catalogview{}", &Uuid::now_v7().simple().to_string()[..10]);
        let asset: Uuid = sqlx::query_scalar(
            "INSERT INTO catalog_asset (kind, ref, name_en, label, search) \
             VALUES ('view', $1, $1, 'finance', to_tsvector('simple', $1)) RETURNING id",
        )
        .bind(&token)
        .fetch_one(app.db())
        .await
        .unwrap();

        // Search: the asset, and the facets over what the words match.
        let (status, page) = app
            .request(
                Method::GET,
                &format!("/api/v1/catalog/assets?q={token}"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert_eq!(page["total"], 1, "{page}");
        assert_eq!(page["items"][0]["id"], json!(asset), "{page}");
        assert_eq!(page["items"][0]["ref"], json!(token), "{page}");
        assert!(
            page["facets"]["kind"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f["value"] == "view" && f["count"] == 1),
            "{page}"
        );
        assert_eq!(page["facets"]["label"][0]["value"], "finance", "{page}");
        assert_eq!(page["items"][0]["node"], json!(format!("view:{token}")));
        let (_, narrowed) = app
            .request(
                Method::GET,
                &format!("/api/v1/catalog/assets?q={token}&kind=entity"),
                None,
            )
            .await;
        assert_eq!(narrowed["total"], 0, "{narrowed}");
        // regression: a choice took every other one out of its own list.
        assert_eq!(narrowed["facets"]["kind"][0]["value"], "view", "{narrowed}");

        // The asset page: facts this kind has none of are null.
        let (status, view) = app
            .request(
                Method::GET,
                &format!("/api/v1/catalog/assets/{asset}"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{view}");
        assert_eq!(view["asset"]["id"], json!(asset));
        assert_eq!(view["asset"]["label"], "finance");
        assert_eq!(view["fields"], Value::Null);
        assert_eq!(view["terms"], Value::Null);
        assert_eq!(view["certification"], Value::Null);

        // A description is drafted with If-Match, then approved.
        let description = format!("/api/v1/catalog/assets/{asset}/description");
        let (status, body) = app
            .request(
                Method::PATCH,
                &description,
                Some(json!({"description_en": "Monthly revenue by branch."})),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        let (status, drafted) = app
            .request_with(
                Method::PATCH,
                &description,
                &[("if-match", "\"0\"")],
                Some(json!({"description_en": "Monthly revenue by branch.", "description_ar": "الإيراد الشهري لكل فرع."})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{drafted}");
        assert_eq!(drafted["description_status"], "draft");
        assert_eq!(drafted["row_version"], 1);
        let (status, body) = app
            .request_with(
                Method::PATCH,
                &description,
                &[("if-match", "\"0\"")],
                Some(json!({"description_en": "Stale."})),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");

        let outsider = seed_user(app.db(), "catalog-outsider").await;
        let approve = format!("/api/v1/catalog/assets/{asset}/description/approve");
        let (status, _) = app
            .request_as(&outsider.cookie, Method::POST, &approve, None)
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "not everyone approves");
        let (status, approved) = app
            .request_with(Method::POST, &approve, &[("if-match", "\"1\"")], None)
            .await;
        assert_eq!(status, StatusCode::OK, "{approved}");
        assert_eq!(approved["description_status"], "reviewed");

        // Access: asked once, decided by the owner, who grants a role.
        let requests = format!("/api/v1/catalog/assets/{asset}/access-requests");
        let (status, request) = app
            .request(
                Method::POST,
                &requests,
                Some(json!({"reason": "Monthly board pack"})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{request}");
        assert_eq!(request["status"], "pending");
        let (status, body) = app
            .request(Method::POST, &requests, Some(json!({"reason": "Again"})))
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");

        let (status, role) = app
            .request(
                Method::POST,
                "/api/v1/admin/security/roles",
                Some(json!({"name": format!("Catalog readers {token}")})),
            )
            .await;
        assert!(status.is_success(), "{role}");
        let role_id = role["id"].as_str().unwrap().to_owned();
        let decide = format!(
            "/api/v1/catalog/access-requests/{}/decide",
            request["id"].as_str().unwrap()
        );
        let (status, _) = app
            .request_as(
                &outsider.cookie,
                Method::POST,
                &decide,
                Some(json!({"grant": true, "role_id": role_id})),
            )
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "only the owner decides");
        let (status, decided) = app
            .request(
                Method::POST,
                &decide,
                Some(json!({"grant": true, "role_id": role_id})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{decided}");
        assert_eq!(decided["status"], "granted");
        let held: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM user_account_mm_role \
              WHERE user_ref = $1 AND role_ref = $2::uuid AND is_deleted = false)",
        )
        .bind(app.admin.id)
        .bind(&role_id)
        .fetch_one(app.db())
        .await
        .unwrap();
        assert!(held, "the role is granted through the role-grant path");
        let (status, body) = app
            .request(Method::POST, &decide, Some(json!({"grant": false})))
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");

        // The export stays off until the deployment turns it on.
        let (status, _) = app
            .request(Method::GET, "/api/v1/catalog/export", None)
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    });
}

// feature: L4
// regression: a field classified as personal, but without a confirmed label,
// was missing from the map.
#[test]
fn personal_data_map_lists_labelled_attribute_and_reader() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let name = format!("pdm_{}", &Uuid::now_v7().simple().to_string()[..12]);
        let (status, created) = app
            .request(
                Method::POST,
                "/api/v1/admin/entities",
                Some(json!({ "logicalname": name, "name": name })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{created}");
        let entity_id = Uuid::parse_str(created["id"].as_str().unwrap()).unwrap();
        for field in ["phone", "mobile", "notes"] {
            let (status, body) = app
                .request(
                    Method::POST,
                    &format!("/api/v1/admin/entities/{entity_id}/fields"),
                    Some(json!({ "logicalname": field, "name": field, "field_type": "text" })),
                )
                .await;
            assert_eq!(status, StatusCode::CREATED, "{body}");
        }
        sqlx::query(
            "UPDATE attribute_info SET sensitivity = 'personal', sensitivity_confirmed = true \
              WHERE entity_ref = $1 AND logicalname = 'phone'",
        )
        .bind(entity_id)
        .execute(app.db())
        .await
        .unwrap();
        sqlx::query(
            "UPDATE attribute_info SET data_classification = 'personal' \
              WHERE entity_ref = $1 AND logicalname = 'mobile'",
        )
        .bind(entity_id)
        .execute(app.db())
        .await
        .unwrap();
        let report = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO metadata_reference (from_kind, from_ref, from_label, to_entity, to_attribute) \
             VALUES ('query', $1, 'Monthly contact report', $2, 'phone'), \
                    ('workflow', $3, 'Welcome flow', $2, '')",
        )
        .bind(report)
        .bind(&name)
        .bind(Uuid::now_v7())
        .execute(app.db())
        .await
        .unwrap();

        // Walk the whole map: other tests label too.
        let mut found: Vec<Value> = Vec::new();
        for page in 1..=50 {
            let (status, body) = app
                .request(
                    Method::GET,
                    &format!("/api/v1/catalog/personal-data-map?page={page}&page_size=100"),
                    None,
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{body}");
            let items = body["items"].as_array().unwrap().clone();
            found.extend(items.iter().filter(|i| i["entity"] == json!(name)).cloned());
            if items.len() < 100 {
                break;
            }
        }
        found.sort_by_key(|i| i["attribute"].to_string());
        let attributes: Vec<&Value> = found.iter().map(|i| &i["attribute"]).collect();
        assert_eq!(attributes, ["mobile", "phone"], "only the personal ones");
        assert_eq!(found[0]["label"], "personal");
        let item = &found[1];
        assert_eq!(item["label"], "personal");
        assert_eq!(item["entity_name"], json!(name));
        let used_by = item["used_by"].as_array().unwrap();
        assert!(
            used_by.iter().any(|r| r["id"] == json!(report)
                && r["label"] == "Monthly contact report"
                && r["whole_entity"] == false),
            "{item}"
        );
        assert!(
            used_by
                .iter()
                .any(|r| r["kind"] == "workflow" && r["whole_entity"] == true),
            "{item}"
        );

        // The rollup flags an entity nobody reads or writes as unused.
        let now = chrono::Utc::now();
        assert!(attome_api::catalog_admin::is_unused(None, 0, 0, now));
        assert!(!attome_api::catalog_admin::is_unused(Some(now), 0, 0, now));
        assert!(!attome_api::catalog_admin::is_unused(None, 0, 2, now));
    });
}

/// What `user` was told: the pages of their notices with the subjects.
async fn notices(app: &TestApp, user: Uuid) -> Vec<(Option<String>, Option<String>)> {
    sqlx::query_as(
        "SELECT route, subject FROM notification_dispatch WHERE recipient_user_ref = $1 \
          ORDER BY created_at, id",
    )
    .bind(user)
    .fetch_all(app.db())
    .await
    .unwrap()
}

/// A request for access reaches the steward of the data: as a notice, in the
/// list of requests and in their inbox. The person who asked hears the answer.
// feature: L4
// regression: a request was stored, and nobody was ever told or could list it.
// negative: GET /api/v1/catalog/access-requests
#[test]
fn a_request_for_access_reaches_the_steward_and_the_answer_the_person() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let name = format!("car_{}", &Uuid::now_v7().simple().to_string()[..12]);
        let (status, created) = app
            .request(
                Method::POST,
                "/api/v1/admin/entities",
                Some(json!({ "logicalname": name, "name": name })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{created}");
        let steward = seed_user(app.db(), "catalog-asked-steward").await;
        let person = seed_user(app.db(), "catalog-asking").await;
        let domain: Uuid = sqlx::query_scalar(
            "INSERT INTO data_domain (name, owner_layer) VALUES ($1, 'customer') RETURNING id",
        )
        .bind(format!("Domain of {name}"))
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
        sqlx::query("UPDATE entity_info SET domain_ref = $1 WHERE logicalname = $2")
            .bind(domain)
            .bind(&name)
            .execute(app.db())
            .await
            .unwrap();
        // The steward reads the type; whoever reads it holds this privilege.
        let reads = format!("{name}.read");
        sqlx::query(
            "INSERT INTO privilege (key, name, owner_layer) VALUES ($1, $1, 'customer') \
             ON CONFLICT (key) DO NOTHING",
        )
        .bind(&reads)
        .execute(app.db())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO user_account_mm_privilege (user_ref, privilege_ref) \
             SELECT $1, id FROM privilege WHERE key = $2",
        )
        .bind(steward.id)
        .bind(&reads)
        .execute(app.db())
        .await
        .unwrap();
        let index = async |kind: &str, reference: String| -> Uuid {
            sqlx::query_scalar(
                "INSERT INTO catalog_asset (kind, ref, parent_ref, name_en) \
                 VALUES ($1, $2, $3, 'IBAN list') RETURNING id",
            )
            .bind(kind)
            .bind(reference)
            .bind(&name)
            .fetch_one(app.db())
            .await
            .unwrap()
        };
        let asset = index("view", Uuid::now_v7().to_string()).await;
        let hidden = index("attribute", format!("{name}.iban")).await;
        // The person may read the catalogue, and nothing else.
        sqlx::query(
            "INSERT INTO user_account_mm_privilege (user_ref, privilege_ref) \
             SELECT $1, id FROM privilege WHERE key = 'metadata.read'",
        )
        .bind(person.id)
        .execute(app.db())
        .await
        .unwrap();

        // negative: what the catalogue does not show them is not there for them.
        let (status, _) = app
            .request_as(
                &person.cookie,
                Method::POST,
                &format!("/api/v1/catalog/assets/{hidden}/access-requests"),
                Some(json!({ "reason": "Refund by bank transfer" })),
            )
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(notices(&app, steward.id).await.is_empty());

        let (status, request) = app
            .request_as(
                &person.cookie,
                Method::POST,
                &format!("/api/v1/catalog/assets/{asset}/access-requests"),
                Some(json!({ "reason": "Refund by bank transfer" })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{request}");
        let told = notices(&app, steward.id).await;
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(
            told[0].0.as_deref(),
            Some("/xrm/admin/data/catalog?tab=requests")
        );
        assert!(told[0].1.as_deref().unwrap().contains("IBAN"), "{told:?}");

        let list = "/api/v1/catalog/access-requests?status=pending&page_size=200";
        let waiting = async |cookie: &str| -> Vec<Value> {
            let (status, page) = app.request_as(cookie, Method::GET, list, None).await;
            assert_eq!(status, StatusCode::OK, "{page}");
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|item| item["id"] == request["id"])
                .cloned()
                .collect()
        };
        let theirs = waiting(&steward.cookie).await;
        assert_eq!(theirs.len(), 1);
        assert_eq!(theirs[0]["asset"]["id"], json!(asset));
        assert_eq!(theirs[0]["reason"], "Refund by bank transfer");
        assert_eq!(theirs[0]["can_grant"], true);
        assert_eq!(waiting(&app.admin.cookie).await.len(), 1);
        assert_eq!(waiting(&person.cookie).await.len(), 0, "only who decides");
        let (status, _) = app
            .request(
                Method::GET,
                "/api/v1/catalog/access-requests?status=lost",
                None,
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

        // Of the roles that let someone read the type, a steward is offered
        // those that carry nothing they do not hold themselves.
        let mut made = Vec::new();
        for (what, carries) in [
            ("reads", vec![reads.as_str()]),
            ("reads-more", vec![reads.as_str(), "metadata.read"]),
            ("everything", vec![reads.as_str(), "system.admin"]),
            ("other", vec!["metadata.read"]),
        ] {
            let role: Uuid = sqlx::query_scalar(
                "INSERT INTO role (name, owner_layer) VALUES ($1, 'customer') RETURNING id",
            )
            .bind(format!("{what} {name}"))
            .fetch_one(app.db())
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO role_mm_privilege (role_ref, privilege_ref, owner_layer) \
                 SELECT $1, id, 'customer' FROM privilege WHERE key = ANY($2)",
            )
            .bind(role)
            .bind(&carries)
            .execute(app.db())
            .await
            .unwrap();
            made.push(json!(role));
        }
        let roles = format!(
            "/api/v1/catalog/access-requests/{}/roles",
            request["id"].as_str().unwrap()
        );
        let offered = async |cookie: &str| -> Vec<Value> {
            let (status, page) = app.request_as(cookie, Method::GET, &roles, None).await;
            assert_eq!(status, StatusCode::OK, "{page}");
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|role| role["id"].clone())
                .filter(|role| made.contains(role))
                .collect()
        };
        assert_eq!(offered(&steward.cookie).await, made[..1]);
        // The smallest role first; never full administration, nor one that
        // does not give the access.
        assert_eq!(offered(&app.admin.cookie).await, made[..2]);
        // negative: GET /api/v1/catalog/access-requests/{id}/roles
        let (status, _) = app
            .request_as(&person.cookie, Method::GET, &roles, None)
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        // negative: POST /api/v1/catalog/access-requests/{id}/decide
        // regression: a steward gave themselves a role by answering their own
        // request. Somebody else gives it; they may still take it back.
        let own: Uuid = sqlx::query_scalar(
            "INSERT INTO catalog_access_request (asset_id, requester_id, reason) \
             VALUES ($1, $2, 'I look after this list') RETURNING id",
        )
        .bind(hidden)
        .bind(steward.id)
        .fetch_one(app.db())
        .await
        .unwrap();
        let listed = waiting(&steward.cookie).await;
        let mine = listed.iter().find(|one| one["id"] == json!(own)).unwrap();
        assert_eq!(mine["can_grant"], false);
        let own = format!("/api/v1/catalog/access-requests/{own}");
        let (status, page) = app
            .request_as(&steward.cookie, Method::GET, &format!("{own}/roles"), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        assert_eq!(page["items"], json!([]));
        let (status, answer) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                &format!("{own}/decide"),
                Some(json!({ "grant": true, "role_id": made[0] })),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
        assert!(answer.to_string().contains("yourself"), "{answer}");
        let gave: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM user_account_mm_role WHERE user_ref = $1 AND is_deleted = false",
        )
        .bind(steward.id)
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(gave, 0);
        let (status, answer) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                &format!("{own}/decide"),
                Some(json!({ "grant": false })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{answer}");

        let (status, refused) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                &format!(
                    "/api/v1/catalog/access-requests/{}/decide",
                    request["id"].as_str().unwrap()
                ),
                Some(json!({ "grant": false })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{refused}");
        assert_eq!(waiting(&steward.cookie).await.len(), 0);
        let heard = notices(&app, person.id).await;
        assert_eq!(heard.len(), 1, "{heard:?}");
        assert_eq!(
            heard[0].0,
            Some(format!("/xrm/admin/data/catalog?id={asset}"))
        );
    });
}

// feature: L4
#[test]
fn non_owner_cannot_decide_access_request() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let token = format!("catalogowner{}", &Uuid::now_v7().simple().to_string()[..10]);
        let steward = seed_user(app.db(), "catalog-steward").await;
        let other_steward = seed_user(app.db(), "catalog-other-steward").await;
        let mut domains = Vec::new();
        for (suffix, user) in [("a", steward.id), ("b", other_steward.id)] {
            let domain: Uuid = sqlx::query_scalar(
                "INSERT INTO data_domain (name, owner_layer) VALUES ($1, 'customer') RETURNING id",
            )
            .bind(format!("{token}-{suffix}"))
            .fetch_one(app.db())
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO governance_role (domain_ref, user_id, role) VALUES ($1, $2, 'steward')",
            )
            .bind(domain)
            .bind(user)
            .execute(app.db())
            .await
            .unwrap();
            domains.push(domain);
        }
        let asset: Uuid = sqlx::query_scalar(
            "INSERT INTO catalog_asset (kind, ref, name_en, domain_ref, search) \
             VALUES ('view', $1, $1, $2, to_tsvector('simple', $1)) RETURNING id",
        )
        .bind(&token)
        .bind(domains[0])
        .fetch_one(app.db())
        .await
        .unwrap();

        let (status, request) = app
            .request(
                Method::POST,
                &format!("/api/v1/catalog/assets/{asset}/access-requests"),
                Some(json!({"reason": "Quarter close"})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{request}");
        let request_id = Uuid::parse_str(request["id"].as_str().unwrap()).unwrap();
        let (status, role) = app
            .request(
                Method::POST,
                "/api/v1/admin/security/roles",
                Some(json!({"name": format!("Catalog owners {token}")})),
            )
            .await;
        assert!(status.is_success(), "{role}");
        let role_id = Uuid::parse_str(role["id"].as_str().unwrap()).unwrap();
        // The role carries a privilege no steward holds, so granting it is
        // above a steward's own ceiling (throwaway database).
        sqlx::query(
            "INSERT INTO role_mm_privilege (role_ref, privilege_ref, owner_layer) \
             SELECT $1, id, 'customer' FROM privilege WHERE key = 'system.admin'",
        )
        .bind(role_id)
        .execute(app.db())
        .await
        .unwrap();
        let decide = format!("/api/v1/catalog/access-requests/{request_id}/decide");
        let state = |app: TestApp| async move {
            sqlx::query_as::<_, (String, Option<Uuid>)>(
                "SELECT status, decided_by FROM catalog_access_request WHERE id = $1",
            )
            .bind(request_id)
            .fetch_one(app.db())
            .await
            .unwrap()
        };
        let role_held = |app: TestApp| async move {
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM user_account_mm_role \
                  WHERE user_ref = $1 AND role_ref = $2 AND is_deleted = false)",
            )
            .bind(app.admin.id)
            .bind(role_id)
            .fetch_one(app.db())
            .await
            .unwrap()
        };

        // The steward of another domain neither decides nor learns it exists.
        for body in [
            json!({"grant": true, "role_id": role_id}),
            json!({"grant": false}),
        ] {
            let (status, answer) = app
                .request_as(&other_steward.cookie, Method::POST, &decide, Some(body))
                .await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{answer}");
        }
        assert_eq!(state(app.clone()).await, ("pending".to_owned(), None));
        assert!(!role_held(app.clone()).await, "a non-owner grants nothing");

        // The owner may decide, but a grant above their own ceiling is
        // refused by the role-grant path and the request reopens.
        let (status, answer) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                &decide,
                Some(json!({"grant": true, "role_id": role_id})),
            )
            .await;
        assert!(!status.is_success(), "{status} {answer}");
        assert_eq!(state(app.clone()).await, ("pending".to_owned(), None));
        assert!(!role_held(app.clone()).await);

        let (status, refused) = app
            .request_as(
                &steward.cookie,
                Method::POST,
                &decide,
                Some(json!({"grant": false})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{refused}");
        assert_eq!(refused["status"], "refused");
        assert_eq!(
            state(app.clone()).await,
            ("refused".to_owned(), Some(steward.id))
        );
    });
}
