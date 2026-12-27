//! Integration tests for the metadata model admin API
//! (`/api/v1/admin/model`, roadmap Y1-T9): only an administrator reaches it.
//! The edit-command test joins once a kind is registered (Y1-T13).
//!
//! Requires a live Postgres (`DATABASE_URL`) and Redis, same as
//! `settings_admin.rs`, whose harness this copies.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_api::EngineSystem;
use attome_config::{AppConfig, KeyRing};
use attome_core::EngineState;
use attome_server::AppState;
use attome_testkit::skip_if_no_db;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use tower::ServiceExt;
use uuid::Uuid;

const THROWAWAY_JWT_SECRET: &str = "test-only-throwaway-secret-do-not-use-in-prod";

fn test_config() -> AppConfig {
    let json = format!(
        r#"{{
            "app": {{
                "port": 0, "server_host": "127.0.0.1", "frontend_host": "localhost",
                "frontend_port": 4200, "log_level": "error", "threads": 1,
                "max_body_size_bytes": 1048576, "request_timeout_secs": 5,
                "enable_session": true, "max_connection_num": 64,
                "max_connection_num_per_ip": 16, "use_gzip": false,
                "enable_compression": false, "gzip_level": 1, "br_level": 1,
                "idle_connection_timeout": 30, "keepalive_requests": 100,
                "static_files_cache_time": 0, "server_header_field": "attome-test"
            }},
            "database": {{
                "host": "localhost", "port": 5555, "dbname": "unused_overridden_by_env",
                "user": "unused", "password": "unused", "schema": "attome_dev",
                "connection_number": 5, "timeout": 5.0
            }},
            "cache": {{
                "host": "{redis_host}", "port": {redis_port}, "password": "",
                "db": 0, "connection_pool_size": 4, "timeout": 2000,
                "l1_cache_size_mb": 8, "l1_cache_ttl_seconds": 60,
                "metadata_registry_enabled": false
            }},
            "storage": {{
                "s3_endpoint": "http://localhost:9000", "s3_public_endpoint": "",
                "s3_region": "us-east-1", "s3_access_key": "test", "s3_secret_key": "test",
                "s3_bucket": "attome-test", "s3_use_path_style": true, "s3_verify_ssl": false
            }},
            "auth": {{
                "jwt_secret": "{jwt_secret}", "jwt_issuer": "attome-test", "jwt_expiry_hours": 1,
                "oauth_google_client_id": "", "oauth_google_client_secret": ""
            }},
            "rate_limit": {{ "anonymous_rpm": 1000, "authenticated_rpm": 1000, "per_endpoint_limits": {{}} }},
            "observability": {{
                "metrics_port": 0, "log_sampling_rate": 1.0, "trace_sampling_rate": 1.0,
                "enable_distributed_tracing": false
            }},
            "email": {{
                "smtp_host": "localhost", "smtp_port": 1025, "smtp_user": "",
                "smtp_password": "", "smtp_from_address": "test@test.local",
                "smtp_from_name": "test", "smtp_use_tls": false,
                "queue_poll_seconds": 30, "max_retries": 1, "batch_size": 1
            }},
            "google_ai": {{
                "api_key": "", "base_url": "https://example.invalid",
                "default_model": "none", "timeout_seconds": 1
            }},
            "llm_api": {{}},
            "external_api": {{}},
            "s2s": {{ "enabled": false }},
            "security": {{ "bootstrap_admin_email": null }}
        }}"#,
        redis_host = std::env::var("TEST_REDIS_HOST").unwrap_or_else(|_| "localhost".into()),
        redis_port = std::env::var("TEST_REDIS_PORT").unwrap_or_else(|_| "6379".into()),
        jwt_secret = THROWAWAY_JWT_SECRET,
    );

    attome_testkit::with_test_database(
        serde_json::from_str(&json).expect("test_config JSON must deserialize into AppConfig"),
        true,
    )
}

async fn build_test_system() -> Option<EngineSystem> {
    attome_testkit::migrated_db_url()?;

    let config = test_config();
    let db = attome_db::create_pool(&config)
        .await
        .expect("connect DATABASE_URL");
    let redis = attome_cache::create_redis_pool(&config)
        .await
        .expect("connect redis");
    let redis_coordination = attome_cache::create_role_redis_pool(
        &config,
        attome_cache::CacheRole::Coordination,
        &redis,
    )
    .await
    .expect("connect coordination redis");
    let storage = attome_storage::create_storage_client(&config)
        .await
        .expect("build storage client");

    let db_readonly = db.clone();
    let db_migrator = db.clone();
    let base = AppState::new(
        config,
        db,
        db_readonly,
        db_migrator,
        redis,
        redis_coordination,
        storage,
    );
    let state = EngineState::new(base);

    let system = EngineSystem::builder(state)
        .register(attome_security::model::SecurityModel)
        .build()
        .await
        .expect("build EngineSystem");
    system
        .state()
        .modules
        .store(std::sync::Arc::new(attome_modules::ModuleSet::from_bits(
            [u64::MAX; 4],
        )));
    Some(system)
}

/// The system and router every test in this binary shares (build-loop plan,
/// Phase 3 task 4). Building a fresh `EngineSystem` per test cost ~0.3 s each;
/// the tests already share this binary's database, and each one provisions
/// its own uniquely named entities, users and roles, so sharing the in-memory
/// system adds no coupling the database did not already have. Tests run on
/// `attome_testkit::shared_runtime`, which keeps the pools' connections alive
/// between tests.
#[derive(Clone)]
struct TestSystem {
    state: EngineState,
    app: axum::Router,
}

impl TestSystem {
    fn state(&self) -> &EngineState {
        &self.state
    }
}

static SHARED: tokio::sync::OnceCell<Option<TestSystem>> = tokio::sync::OnceCell::const_new();

async fn test_system() -> Option<TestSystem> {
    SHARED
        .get_or_init(|| async {
            let system = build_test_system().await?;
            let state = system.state().clone();
            Some(TestSystem {
                state,
                app: build_app(system),
            })
        })
        .await
        .clone()
}

fn full_app(system: TestSystem) -> axum::Router {
    system.app
}

fn build_app(system: EngineSystem) -> axum::Router {
    let base_state = system.state().base.clone();
    attome_server::ServerBuilder::new(base_state.clone(), (*base_state.config).clone())
        .add_bundle(system.core_routes())
        .build(|r| attome_api::apply_s2s_layer(r, base_state.clone()))
}

fn session_cookie(user_id: Uuid) -> String {
    let now = chrono::Utc::now().timestamp();
    let claims = attome_auth::SessionClaims {
        sub: user_id,
        iat: now,
        exp: now + 3600,
        jti: Uuid::now_v7(),
        epoch: 0,
        iss: "attome-test".into(),
        aud: "attome-test".into(),
        typ: attome_auth::TokenType::Session,
    };
    let signing_ring = KeyRing::single(THROWAWAY_JWT_SECRET.to_string());
    let token = attome_auth::create_token(&claims, &signing_ring).expect("encode throwaway jwt");
    format!("{}={token}", attome_auth::cookie::session_cookie_name(true))
}

async fn seed_user(db: &attome_db::DbPool, label: &str) -> (Uuid, String) {
    let user_id = Uuid::now_v7();
    sqlx::query("INSERT INTO user_account (id, user_name, email, is_active) VALUES ($1, $2, $2 || '@test.invalid', true)")
        .bind(user_id)
        .bind(format!("model-admin-test-{label}-{user_id}"))
        .execute(db)
        .await
        .expect("insert throwaway user_account");
    (user_id, session_cookie(user_id))
}

async fn seed_admin(db: &attome_db::DbPool) -> (Uuid, String) {
    let (user_id, cookie) = seed_user(db, "admin").await;
    let privilege_id: Uuid =
        sqlx::query_scalar("SELECT id FROM privilege WHERE key = 'system.admin'")
            .fetch_one(db)
            .await
            .expect("system.admin privilege must already be seeded by attome_security::seed::seed");
    sqlx::query(
        "INSERT INTO user_account_mm_privilege (id, user_ref, privilege_ref, is_active, created_at) \
         VALUES ($1, $2, $3, true, NOW())",
    )
    .bind(Uuid::now_v7())
    .bind(user_id)
    .bind(privilege_id)
    .execute(db)
    .await
    .expect("insert throwaway admin grant");
    (user_id, cookie)
}

fn get_req(uri: &str, cookie: &str) -> Request<Body> {
    Request::builder()
        .method("GET")
        .uri(uri)
        .header("cookie", cookie)
        .body(Body::empty())
        .unwrap()
}

async fn body_json(resp: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[test]
fn non_admin_gets_403_on_kinds() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_user(&db, "plain").await;
        let app = full_app(system);
        let resp = app
            .oneshot(get_req("/api/v1/admin/model/kinds", &cookie))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    });
}

#[test]
fn admin_lists_kinds_and_an_unknown_kind_is_404() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let resp = app
            .clone()
            .oneshot(get_req("/api/v1/admin/model/kinds", &cookie))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert!(body["items"].is_array(), "a paginated list: {body}");
        assert_eq!(body["page"], 1);
        // Y1-T13's six first kinds, and N9-T1's agents.
        let mut names: Vec<&str> = body["items"]
            .as_array()
            .expect("items")
            .iter()
            .filter_map(|kind| kind["name"].as_str())
            .collect();
        names.sort_unstable();
        assert_eq!(
            names,
            [
                "agent",
                "attribute",
                "business_event",
                "component",
                "custom_action",
                "decision_table",
                "dependency",
                "entity",
                "entity_settings",
                "environment_variable",
                "eval_suite",
                "flow_template",
                "form",
                "macro",
                "navigation",
                "option_set",
                "page",
                "prompt_override",
                "query",
                "record_template",
                "record_type",
                "relationship",
                "reply_template",
                "rule",
                "rule_function",
                "sharing_rule",
                "stage_process",
                "state_model",
                "survey",
                "tour",
                "view"
            ]
        );
        let resp = app
            .oneshot(get_req("/api/v1/admin/model/no_such_kind", &cookie))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    });
}

fn post_req(uri: &str, cookie: &str, body: serde_json::Value) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("cookie", cookie)
        .header("origin", "http://localhost:4200")
        .header("sec-fetch-site", "same-origin")
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[test]
fn commands_create_a_form_and_report_a_missing_attribute() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        // A real entity and one of its attributes.
        let (entity_id, attribute_id): (Uuid, Uuid) = sqlx::query_as(
            "SELECT e.id, a.id FROM entity_info e JOIN attribute_info a ON a.entity_ref = e.id \
             WHERE e.is_active IS NOT FALSE LIMIT 1",
        )
        .fetch_one(&db)
        .await
        .expect("a seeded entity with an attribute");
        let form_id = Uuid::now_v7();
        let missing = Uuid::now_v7();
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": format!("test form {form_id}"),
                    "commands": [
                        { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                        { "op": "set", "path": "/sections", "value": [
                            { "label": "Main", "fields": [attribute_id.to_string(), missing.to_string()] }
                        ]}
                    ]
                }),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let issues = body["issues"].as_array().expect("issues");
        assert_eq!(
            issues.len(),
            1,
            "only the made-up attribute dangles: {body}"
        );
        assert_eq!(issues[0]["code"], "dangling_reference");

        let resp = app
            .oneshot(get_req(
                &format!("/api/v1/admin/model/form/{form_id}"),
                &cookie,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let read = body_json(resp).await;
        assert_eq!(read["doc"]["entity"], entity_id.to_string());
        assert_eq!(read["state"], "draft");
    });
}

/// A5-T1: two entities share one option set: once it is published, both
/// choice fields offer its codes (not the retired one), and publishing logs a
/// registry refresh for each entity that uses it.
#[test]
fn two_entities_share_a_published_option_set() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let suffix = Uuid::now_v7().simple().to_string();
        let set_name = format!("stage_{suffix}");
        let set_id = Uuid::now_v7();

        let mut entities = Vec::new();
        for prefix in ["deal", "lead"] {
            let logicalname = format!("{prefix}_{}", &suffix[..12]);
            let entity_id = attome_metadata::provision::ensure_entity(
                &db,
                &logicalname,
                "Option set test",
                None,
                false,
            )
            .await
            .expect("provision entity");
            attome_metadata::provision::ensure_attribute(
                &db,
                entity_id,
                "stage",
                "Stage",
                "choice",
                false,
                false,
                false,
                false,
                None,
                Some(serde_json::json!({ "option_set": set_name, "multi": false })),
            )
            .await
            .expect("provision choice attribute");
            entities.push((entity_id, logicalname));
        }

        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/option_set/{set_id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": set_name,
                    "commands": [{ "op": "set", "path": "/values", "value": [
                        { "code": "won", "label_en": "Won", "order": 2 },
                        { "code": "open", "label_en": "Open", "label_ar": "مفتوح", "order": 1 },
                        { "code": "lost", "label_en": "Lost", "colour": "#b91c1c", "retired": true }
                    ] }]
                }),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let before: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM metadata_change_log")
                .fetch_one(&db)
                .await
                .expect("change log watermark");
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/option_set/{set_id}/publish"),
                &cookie,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");

        let logged: Vec<String> = sqlx::query_scalar(
            "SELECT logicalname FROM metadata_change_log WHERE id > $1 ORDER BY logicalname",
        )
        .bind(before)
        .fetch_all(&db)
        .await
        .expect("change log rows");
        for (_, logicalname) in &entities {
            assert!(
                logged.contains(logicalname),
                "{logicalname} is refreshed: {logged:?}"
            );
        }

        let registry = attome_core::build_registry(&db).await.expect("registry");
        for (_, logicalname) in &entities {
            let meta = registry.get(logicalname).expect("the entity is registered");
            let stage = meta
                .attrs
                .iter()
                .find(|a| a.logicalname == "stage")
                .expect("the choice field");
            assert_eq!(
                stage.options.as_ref().and_then(|o| o.get("choices")),
                Some(&serde_json::json!(["open", "won"])),
                "{logicalname} offers the set's active codes in order"
            );
        }

        // regression: the form of such a field offered nothing, and nobody
        // saw the names and colours the set gives its values.
        let facts = attome_core::fetch_schema_facts(&db, Some(&[entities[0].0]))
            .await
            .expect("schema facts");
        let stage = facts[&entities[0].0]
            .fields
            .iter()
            .find(|f| f.logicalname.as_deref() == Some("stage"))
            .expect("the field on the form");
        let options = stage.options.as_ref().expect("its options");
        assert_eq!(options["choices"], serde_json::json!(["open", "won"]));
        assert_eq!(options["choice_styles"]["lost"]["color"], "#b91c1c");
        let name = |code, locale| {
            attome_core::meta_registry::choice_name(stage.options.as_ref(), code, locale)
        };
        assert_eq!(name("open", "ar-SA"), Some("مفتوح"));
        assert_eq!(name("won", "ar"), Some("Won"));
        assert_eq!(name("lost", "en"), Some("Lost"));
        assert_eq!(name("else", "en"), None);

        // The report of the set names the fields that use it, and the kinds
        // are listed with how many there are of each.
        let resp = app
            .clone()
            .oneshot(get_req(
                &format!("/api/v1/admin/model/option_set/{set_id}/impact"),
                &cookie,
            ))
            .await
            .unwrap();
        let report = body_json(resp).await;
        assert_eq!(
            report["fields"],
            serde_json::json!([
                { "entity": entities[0].1, "field": "stage" },
                { "entity": entities[1].1, "field": "stage" }
            ])
        );
        let resp = app
            .oneshot(get_req("/api/v1/admin/model/kinds", &cookie))
            .await
            .unwrap();
        let kinds = body_json(resp).await;
        let sets = kinds["items"]
            .as_array()
            .expect("kinds")
            .iter()
            .find(|k| k["name"] == "option_set")
            .expect("the option set kind");
        assert!(sets["object_count"].as_i64() >= Some(1));
    });
}

#[test]
fn a_published_form_has_a_render_plan() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let (entity_id, attribute_id, attribute_name): (Uuid, Uuid, String) = sqlx::query_as(
            "SELECT e.id, a.id, a.logicalname FROM entity_info e \
             JOIN attribute_info a ON a.entity_ref = e.id \
             WHERE e.is_active IS NOT FALSE AND a.is_active IS NOT FALSE LIMIT 1",
        )
        .fetch_one(&db)
        .await
        .expect("a seeded entity with an attribute");
        let form_id = Uuid::now_v7();
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": format!("plan form {form_id}"),
                    "commands": [
                        { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                        { "op": "set", "path": "/sections", "value": [
                            { "label": "Main", "fields": [attribute_id.to_string()] }
                        ]}
                    ]
                }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // Not published yet: no plan.
        let resp = app
            .clone()
            .oneshot(get_req(
                &format!("/api/v1/model/forms/{form_id}/plan"),
                &cookie,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/publish"),
                &cookie,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");

        let resp = app
            .clone()
            .oneshot(get_req(
                &format!("/api/v1/model/forms/{form_id}/plan"),
                &cookie,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let etag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .expect("the plan carries an ETag")
            .to_owned();
        let plan = body_json(resp).await;
        assert_eq!(plan["sections"][0]["label"], "Main");
        assert_eq!(
            plan["sections"][0]["fields"][0]["attribute"],
            attribute_name
        );
        // A12-T2: a form without tabs or columns: one column, no tabs, the
        // main kind; an administrator may change every field.
        assert_eq!(plan["form_kind"], "main", "{plan}");
        assert_eq!(plan["sections"][0]["columns"], 1, "{plan}");
        assert!(plan.get("tabs").is_none(), "{plan}");
        assert!(
            plan["sections"][0]["fields"][0].get("read_only").is_none(),
            "{plan}"
        );

        // Y14-T2: a client holding this plan gets a bodyless 304.
        let mut again = get_req(&format!("/api/v1/model/forms/{form_id}/plan"), &cookie);
        again.headers_mut().insert(
            "if-none-match",
            etag.parse().expect("an ETag is a header value"),
        );
        let resp = app.oneshot(again).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_MODIFIED);
    });
}

/// A form as saved and published with `commands`.
async fn publish_form(app: &axum::Router, cookie: &str, id: Uuid, commands: serde_json::Value) {
    for (step, body) in [
        (
            "commands",
            serde_json::json!({ "base_hash": "", "name": format!("form {id}"), "commands": commands }),
        ),
        ("publish", serde_json::json!({})),
    ] {
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{id}/{step}"),
                cookie,
                body,
            ))
            .await
            .unwrap();
        let status = resp.status();
        let answer = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{step}: {answer}");
    }
}

/// A lookup from one entity to another, and one attribute of the entity it
/// points at.
#[derive(sqlx::FromRow)]
struct Link {
    target: Uuid,
    target_name: String,
    shown: Uuid,
    listed: Uuid,
    listed_name: String,
    via: Uuid,
    via_name: String,
}

// regression: a form kept its related lists and the record page never got them.
// negative: a list of records the caller may not read is left out.
#[test]
fn a_form_s_related_lists_reach_whoever_may_read_them() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, admin) = seed_admin(&db).await;
        let (reader_id, reader) = seed_user(&db, "reader").await;
        let app = full_app(system);
        // The entity with the fewest lookups to it, so all of them are listed.
        let link: Link = sqlx::query_as(
            "SELECT t.id AS target, t.logicalname AS target_name, f.id AS shown, \
                    e.id AS listed, e.logicalname AS listed_name, \
                    a.id AS via, a.logicalname AS via_name \
               FROM attribute_info a \
               JOIN entity_info e ON e.id = a.entity_ref \
               JOIN entity_info t ON t.id = a.lookup_entity_ref \
               JOIN attribute_info f ON f.entity_ref = t.id \
              WHERE a.is_active IS NOT FALSE AND e.is_active IS NOT FALSE \
                AND t.is_active IS NOT FALSE AND f.is_active IS NOT FALSE \
                AND a.is_sensitive IS NOT TRUE AND e.id <> t.id \
                AND EXISTS (SELECT 1 FROM privilege p WHERE p.key = t.logicalname || '.read') \
              ORDER BY (SELECT count(*) FROM attribute_info x WHERE x.lookup_entity_ref = t.id), a.id \
              LIMIT 1",
        )
        .fetch_one(&db)
        .await
        .expect("a seeded entity with a lookup to another");
        sqlx::query(
            "INSERT INTO user_account_mm_privilege (id, user_ref, privilege_ref, is_active, created_at) \
             SELECT $1, $2, id, true, NOW() FROM privilege WHERE key = $3 || '.read' LIMIT 1",
        )
        .bind(Uuid::now_v7())
        .bind(reader_id)
        .bind(&link.target_name)
        .execute(&db)
        .await
        .expect("the reader may read the form's entity only");

        // The record type names every lookup that points at it.
        let detail = body_json(
            app.clone()
                .oneshot(get_req(
                    &format!("/api/v1/admin/entities/{}", link.target),
                    &admin,
                ))
                .await
                .unwrap(),
        )
        .await;
        assert!(
            detail["referenced_by"]
                .as_array()
                .expect("a list")
                .iter()
                .any(|r| r["entity"] == link.listed_name.as_str()
                    && r["attribute"] == link.via_name.as_str()
                    && r["attribute_id"] == link.via.to_string()),
            "{detail}"
        );

        let form = Uuid::now_v7();
        publish_form(
            &app,
            &admin,
            form,
            serde_json::json!([
                { "op": "set", "path": "/entity", "value": link.target.to_string() },
                { "op": "set", "path": "/sections", "value": [ {
                    "label": "Main", "fields": [link.shown.to_string()],
                    "related": [ { "entity": link.listed.to_string(), "via": link.via.to_string() } ]
                } ] }
            ]),
        )
        .await;
        let plan = async |cookie: &str| {
            let resp = app
                .clone()
                .oneshot(get_req(&format!("/api/v1/model/forms/{form}/plan"), cookie))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            body_json(resp).await
        };
        let full = plan(&admin).await;
        assert_eq!(
            full["sections"][0]["related"],
            serde_json::json!([ { "entity": link.listed_name, "via": link.via_name } ]),
            "{full}"
        );
        let less = plan(&reader).await;
        assert!(less["sections"][0].get("related").is_none(), "{less}");
    });
}

// feature: D8
// negative: a column the reader may not see, and typing in it without the
// right to change such records.
#[test]
fn a_list_typed_in_the_form_reaches_who_may_change_it() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, admin) = seed_admin(&db).await;
        let (reader_id, reader) = seed_user(&db, "line-reader").await;
        let app = full_app(system);
        // A lookup between two entities, the listed one with a column to show.
        let link: Link = sqlx::query_as(
            "SELECT t.id AS target, t.logicalname AS target_name, f.id AS shown, \
                    e.id AS listed, e.logicalname AS listed_name, \
                    a.id AS via, a.logicalname AS via_name \
               FROM attribute_info a \
               JOIN entity_info e ON e.id = a.entity_ref \
               JOIN entity_info t ON t.id = a.lookup_entity_ref \
               JOIN attribute_info f ON f.entity_ref = t.id \
              WHERE a.is_active IS NOT FALSE AND e.is_active IS NOT FALSE \
                AND t.is_active IS NOT FALSE AND f.is_active IS NOT FALSE \
                AND a.is_sensitive IS NOT TRUE AND f.is_sensitive IS NOT TRUE AND e.id <> t.id \
                AND EXISTS (SELECT 1 FROM privilege p WHERE p.key = t.logicalname || '.read') \
                AND EXISTS (SELECT 1 FROM privilege p WHERE p.key = e.logicalname || '.read') \
              ORDER BY a.id LIMIT 1",
        )
        .fetch_one(&db)
        .await
        .expect("a seeded entity with a lookup to another");
        let (column, column_name): (Uuid, String) = sqlx::query_as(
            "SELECT id, logicalname FROM attribute_info \
              WHERE entity_ref = $1 AND id <> $2 AND is_active IS NOT FALSE \
                AND is_sensitive IS NOT TRUE ORDER BY id LIMIT 1",
        )
        .bind(link.listed)
        .bind(link.via)
        .fetch_one(&db)
        .await
        .expect("a column of the listed entity");
        let shown_name: String =
            sqlx::query_scalar("SELECT logicalname FROM attribute_info WHERE id = $1")
                .bind(link.shown)
                .fetch_one(&db)
                .await
                .expect("the form's field");
        for entity in [&link.target_name, &link.listed_name] {
            sqlx::query(
                "INSERT INTO user_account_mm_privilege \
                     (id, user_ref, privilege_ref, is_active, created_at) \
                 SELECT $1, $2, id, true, NOW() FROM privilege WHERE key = $3 || '.read' LIMIT 1",
            )
            .bind(Uuid::now_v7())
            .bind(reader_id)
            .bind(entity)
            .execute(&db)
            .await
            .expect("the reader may read both, and change neither");
        }

        let form = Uuid::now_v7();
        publish_form(
            &app,
            &admin,
            form,
            serde_json::json!([
                { "op": "set", "path": "/entity", "value": link.target.to_string() },
                { "op": "set", "path": "/sections", "value": [ {
                    "label": "Main", "fields": [link.shown.to_string()],
                    "related": [ {
                        "entity": link.listed.to_string(), "via": link.via.to_string(),
                        "fields": [column.to_string()], "editable": true,
                        "totals": [link.shown.to_string()],
                    } ]
                } ] }
            ]),
        )
        .await;
        let list = async |cookie: &str| {
            let resp = app
                .clone()
                .oneshot(get_req(&format!("/api/v1/model/forms/{form}/plan"), cookie))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            body_json(resp).await["sections"][0]["related"][0].clone()
        };
        let expected = |editable: bool| {
            let mut list = serde_json::json!({
                "entity": link.listed_name, "via": link.via_name,
                "fields": [column_name], "totals": [shown_name],
            });
            if editable {
                list["editable"] = serde_json::json!(true);
            }
            list
        };
        assert_eq!(list(&admin).await, expected(true));
        assert_eq!(list(&reader).await, expected(false), "read, not typed");
    });
}

/// The entry of `id` in the list of forms; the list comes in pages.
async fn listed_form(app: &axum::Router, cookie: &str, id: Uuid) -> serde_json::Value {
    let mut page = 1;
    loop {
        let resp = app
            .clone()
            .oneshot(get_req(
                &format!("/api/v1/admin/model/form?page={page}"),
                cookie,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let list = body_json(resp).await;
        let items = list["items"].as_array().expect("a page of forms");
        if let Some(found) = items.iter().find(|item| item["id"] == id.to_string()) {
            return found.clone();
        }
        assert!(!items.is_empty(), "form {id} is not in the list");
        page += 1;
    }
}

// regression: a form kept the name it was made with, whatever was saved.
// negative: what a pack ships, and a name that is taken, are refused.
#[test]
fn only_what_the_deployment_made_can_be_renamed() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, admin) = seed_admin(&db).await;
        let app = full_app(system);
        let (entity, entity_name): (Uuid, String) = sqlx::query_as(
            "SELECT id, logicalname FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1",
        )
        .fetch_one(&db)
        .await
        .expect("a seeded entity");
        let form = Uuid::now_v7();
        let other = Uuid::now_v7();
        for id in [form, other] {
            publish_form(
                &app,
                &admin,
                id,
                serde_json::json!([
                    { "op": "set", "path": "/entity", "value": entity.to_string() },
                    { "op": "set", "path": "/sections", "value": [ { "label": "Main", "fields": [] } ] }
                ]),
            )
            .await;
        }
        let save = async |id: Uuid, name: &str| {
            let hash = body_json(
                app.clone()
                    .oneshot(get_req(&format!("/api/v1/admin/model/form/{id}"), &admin))
                    .await
                    .unwrap(),
            )
            .await["content_hash"]
                .clone();
            let resp = app
                .clone()
                .oneshot(post_req(
                    &format!("/api/v1/admin/model/form/{id}/commands"),
                    &admin,
                    serde_json::json!({ "base_hash": hash, "name": name, "commands": [
                        { "op": "set", "path": "/sections/0/label", "value": name }
                    ] }),
                ))
                .await
                .unwrap();
            resp.status()
        };

        let before = listed_form(&app, &admin, form).await;
        assert_eq!(before["entity"], entity_name.as_str(), "{before}");
        assert_eq!(before["published"], true, "{before}");
        assert!(before["changed_at"].is_string(), "{before}");

        let new_name = format!("renamed {form}");
        assert_eq!(save(form, &new_name).await, StatusCode::OK);
        let after = listed_form(&app, &admin, form).await;
        assert_eq!(after["name"], new_name.as_str(), "{after}");
        // The draft is newer; the published version is still in use.
        assert_eq!(after["state"], "draft", "{after}");
        assert_eq!(after["published"], true, "{after}");

        assert_eq!(save(other, &new_name).await, StatusCode::CONFLICT);
        assert_eq!(
            listed_form(&app, &admin, other).await["name"],
            format!("form {other}")
        );

        sqlx::query("UPDATE metadata_object SET owner_layer = 'app' WHERE id = $1")
            .bind(other)
            .execute(&db)
            .await
            .expect("a form as a pack ships it");
        assert_eq!(save(other, "ours").await, StatusCode::UNPROCESSABLE_ENTITY);
    });
}

/// Y1-T10's done-when: export, then import, gives drafts whose content
/// hashes equal the exported objects' own.
// feature: A21
#[test]
fn an_app_retires_as_a_unit_and_comes_back_on_install() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let entity_id: Uuid =
            sqlx::query_scalar("SELECT id FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1")
                .fetch_one(&db)
                .await
                .expect("a seeded entity");
        let form_id = Uuid::now_v7();
        let name = format!("retire form {form_id}");
        app.clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": name,
                    "commands": [
                        { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                        { "op": "set", "path": "/sections", "value": [{ "label": "Main", "fields": [] }] }
                    ]
                }),
            ))
            .await
            .unwrap();
        let export = |app: axum::Router, cookie: String| async move {
            let resp = app
                .oneshot(get_req("/api/v1/admin/model/export", &cookie))
                .await
                .unwrap();
            body_json(resp).await["files"]
                .as_array()
                .expect("files")
                .clone()
        };
        let file = export(app.clone(), cookie.clone())
            .await
            .into_iter()
            .find(|f| f["text"].as_str().is_some_and(|t| t.contains(&name)))
            .expect("the form is exported");
        let label = format!("app{}", form_id.simple());
        let in_app = serde_json::json!({
            "path": file["path"].as_str().unwrap().replace("/customer/", &format!("/{label}/")),
            "text": file["text"]
                .as_str()
                .unwrap()
                .replace("\"app\": \"customer\"", &format!("\"app\": \"{label}\"")),
        });
        let resp = app
            .clone()
            .oneshot(post_req(
                "/api/v1/admin/model/import",
                &cookie,
                serde_json::json!({ "files": [in_app] }),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let imported = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{imported}");
        let id = imported["drafts"][0]["id"].as_str().expect("id").to_owned();
        let retire = format!("/api/v1/admin/model/apps/{label}/retire");

        // Something outside the app refers to it: nothing goes.
        let holder = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO metadata_reference (from_kind, from_ref, to_entity, to_attribute, edge_kind) \
             VALUES ('form', $1, $2, '', 'reads')",
        )
        .bind(holder)
        .bind(format!("form:{id}"))
        .execute(&db)
        .await
        .expect("a reference");
        let resp = app
            .clone()
            .oneshot(post_req(&retire, &cookie, serde_json::json!({})))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let active: bool =
            sqlx::query_scalar("SELECT is_active FROM metadata_object WHERE id = $1")
                .bind(Uuid::parse_str(&id).unwrap())
                .fetch_one(&db)
                .await
                .unwrap();
        assert!(active, "a refused removal retires nothing");
        sqlx::query("DELETE FROM metadata_reference WHERE from_ref = $1")
            .bind(holder)
            .execute(&db)
            .await
            .unwrap();

        let resp = app
            .clone()
            .oneshot(post_req(&retire, &cookie, serde_json::json!({})))
            .await
            .unwrap();
        let status = resp.status();
        let retired = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{retired}");
        assert_eq!(retired["retired"], 1);
        let gone = export(app.clone(), cookie.clone()).await;
        assert!(
            !gone
                .iter()
                .any(|f| { f["path"].as_str().is_some_and(|p| p.contains(&label)) })
        );

        // A second call retires nothing, and `customer` is not an app.
        let resp = app
            .clone()
            .oneshot(post_req(&retire, &cookie, serde_json::json!({})))
            .await
            .unwrap();
        assert_eq!(body_json(resp).await["retired"], 0);
        let resp = app
            .clone()
            .oneshot(post_req(
                "/api/v1/admin/model/apps/customer/retire",
                &cookie,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // Installing again resumes the same object.
        let resp = app
            .clone()
            .oneshot(post_req(
                "/api/v1/admin/model/import",
                &cookie,
                serde_json::json!({ "files": [in_app] }),
            ))
            .await
            .unwrap();
        let again = body_json(resp).await;
        assert_eq!(
            again["drafts"][0]["id"].as_str(),
            Some(id.as_str()),
            "{again}"
        );
        let back = export(app, cookie).await;
        assert!(
            back.iter()
                .any(|f| { f["path"].as_str().is_some_and(|p| p.contains(&label)) })
        );
    });
}

#[test]
fn export_then_import_keeps_content_hashes() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let entity_id: Uuid =
            sqlx::query_scalar("SELECT id FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1")
                .fetch_one(&db)
                .await
                .expect("a seeded entity");
        let form_id = Uuid::now_v7();
        let name = format!("export form {form_id}");
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": name,
                    "commands": [
                        { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                        { "op": "set", "path": "/sections", "value": [{ "label": "Main", "fields": [] }] }
                    ]
                }),
            ))
            .await
            .unwrap();
        let saved = body_json(resp).await;
        let hash = saved["content_hash"].as_str().expect("hash").to_owned();

        let resp = app
            .clone()
            .oneshot(get_req("/api/v1/admin/model/export", &cookie))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let export = body_json(resp).await;
        let file = export["files"]
            .as_array()
            .expect("files")
            .iter()
            .find(|f| f["text"].as_str().is_some_and(|t| t.contains(&name)))
            .cloned()
            .expect("the form is exported");
        let text = file["text"].as_str().expect("text");
        assert!(
            file["path"]
                .as_str()
                .expect("path")
                .starts_with("form/customer/")
        );
        assert!(
            text.ends_with('\n') && !text.contains('\r'),
            "LF only, trailing newline"
        );

        let resp = app
            .clone()
            .oneshot(post_req(
                "/api/v1/admin/model/import",
                &cookie,
                serde_json::json!({ "files": [file] }),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let imported = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{imported}");
        let draft = &imported["drafts"][0];
        assert_eq!(draft["id"], form_id.to_string(), "same name → same object");
        assert_eq!(draft["content_hash"], hash.as_str());

        // A22-T1: once published, importing the same file saves nothing.
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/publish"),
                &cookie,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let resp = app
            .clone()
            .oneshot(post_req(
                "/api/v1/admin/model/import",
                &cookie,
                serde_json::json!({ "files": [file] }),
            ))
            .await
            .unwrap();
        let again = body_json(resp).await;
        assert_eq!(again["drafts"], serde_json::json!([]), "{again}");
        assert_eq!(
            again["unchanged"].as_array().map(Vec::len),
            Some(1),
            "{again}"
        );

        let resp = app
            .oneshot(post_req(
                "/api/v1/admin/model/import",
                &cookie,
                serde_json::json!({ "files": [{ "path": "form/x/y.json", "text": "{" }] }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    });
}

/// N12-T3: a blueprint plans, applies whole, plans as unchanged afterwards,
/// and a changed apply rolls back to the version it replaced.
#[test]
fn a_blueprint_plans_applies_and_rolls_back() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let entity_id: Uuid =
            sqlx::query_scalar("SELECT id FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1")
                .fetch_one(&db)
                .await
                .expect("a seeded entity");
        let name = format!("blueprint form {}", Uuid::now_v7());
        let file = |label: &str| {
            let text = serde_json::to_string_pretty(&serde_json::json!({
                "kind": "form", "app": "customer", "name": name, "schema_version": 1,
                "doc": { "entity": entity_id.to_string(), "sections": [{ "label": label, "fields": [] }] }
            }))
            .unwrap()
                + "\n";
            serde_json::json!({ "files": [{ "path": "form/customer/x.json", "text": text }] })
        };
        let call = |uri: &'static str, body: serde_json::Value| {
            let app = app.clone();
            let cookie = cookie.clone();
            async move {
                let resp = app.oneshot(post_req(uri, &cookie, body)).await.unwrap();
                let status = resp.status();
                (status, body_json(resp).await)
            }
        };

        let (status, plan) = call("/api/v1/admin/model/blueprint/plan", file("Main")).await;
        assert_eq!(status, StatusCode::OK, "{plan}");
        assert_eq!(plan["items"][0]["status"], "new");

        let (status, applied) = call("/api/v1/admin/model/blueprint/apply", file("Main")).await;
        assert_eq!(status, StatusCode::OK, "{applied}");
        assert!(applied["items"][0]["previous_version"].is_null());

        let (_, plan) = call("/api/v1/admin/model/blueprint/plan", file("Main")).await;
        assert_eq!(plan["items"][0]["status"], "same");

        let (_, changed) = call("/api/v1/admin/model/blueprint/apply", file("Changed")).await;
        let item = changed["items"][0].clone();
        assert!(item["previous_version"].is_i64(), "{changed}");

        let (status, rolled) = call(
            "/api/v1/admin/model/blueprint/rollback",
            serde_json::json!({ "items": [item] }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{rolled}");
        let (_, plan) = call("/api/v1/admin/model/blueprint/plan", file("Main")).await;
        assert_eq!(
            plan["items"][0]["status"], "same",
            "back to the first version"
        );
    });
}

/// A30-T1: an environment variable is defined as metadata and published; its
/// value is this deployment's own, checked against the type, kept in the
/// history, and cleared back to the default.
#[test]
fn environment_variable_values_are_set_per_deployment() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let name = format!("erp_url_{}", &Uuid::now_v7().simple().to_string()[..12]);
        let id = Uuid::now_v7();
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/environment_variable/{id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": name,
                    "commands": [
                        { "op": "set", "path": "/type", "value": "url" },
                        { "op": "set", "path": "/required", "value": true }
                    ]
                }),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/environment_variable/{id}/publish"),
                &cookie,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");

        let put = |value: serde_json::Value, version: Option<i64>| {
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/admin/env-variables/{name}"))
                .header("cookie", &cookie)
                .header("origin", "http://localhost:4200")
                .header("sec-fetch-site", "same-origin")
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({ "value": value, "row_version": version }).to_string(),
                ))
                .unwrap()
        };
        let resp = app
            .clone()
            .oneshot(put(serde_json::json!("not a url"), None))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let resp = app
            .clone()
            .oneshot(put(serde_json::json!("https://erp.test.local"), None))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NO_CONTENT);
        let resp = app
            .clone()
            .oneshot(put(serde_json::json!("https://erp2.test.local"), Some(7)))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CONFLICT, "a stale row version");

        let resp = app
            .clone()
            .oneshot(get_req("/api/v1/admin/env-variables", &cookie))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let listed = body_json(resp).await;
        let mine = listed["items"]
            .as_array()
            .expect("items")
            .iter()
            .find(|v| v["name"] == name.as_str())
            .cloned()
            .expect("the published variable is listed");
        assert_eq!(mine["type"], "url");
        assert_eq!(mine["value"], "https://erp.test.local");
        assert_eq!(mine["is_set"], true);

        let resp = app
            .clone()
            .oneshot(get_req(
                &format!("/api/v1/admin/env-variables/{name}/history"),
                &cookie,
            ))
            .await
            .unwrap();
        let history = body_json(resp).await;
        assert_eq!(history["total"], 1, "{history}");

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/api/v1/admin/env-variables/{name}"))
                    .header("cookie", &cookie)
                    .header("origin", "http://localhost:4200")
                    .header("sec-fetch-site", "same-origin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NO_CONTENT);
    });
}

/// Y7-T5: a published business event is raised in the caller's transaction
/// and lands in the change feed under its name; a payload that does not fit
/// the definition is refused and writes nothing.
#[test]
fn a_business_event_is_raised_into_the_change_feed() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (admin_id, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let name = format!("shipped_{}", &Uuid::now_v7().simple().to_string()[..12]);
        let id = Uuid::now_v7();
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/business_event/{id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": name,
                    "commands": [
                        { "op": "set", "path": "/entity", "value": "user_account" },
                        { "op": "set", "path": "/attributes", "value": {
                            "carrier": { "type": "text", "required": true },
                            "weight_kg": { "type": "number" }
                        } }
                    ]
                }),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/business_event/{id}/publish"),
                &cookie,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        assert_eq!(status, StatusCode::OK, "{body}");

        let count = || async {
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM entity_change_event WHERE event_name = $1 AND record_id = $2",
            )
            .bind(&name)
            .bind(admin_id)
            .fetch_one(&db)
            .await
            .expect("count events")
        };

        let mut tx = attome_db::tx::begin(&db).await.expect("begin");
        let refused = attome_api::business_event::raise_event(
            &mut tx,
            &name,
            admin_id,
            &serde_json::json!({ "weight_kg": "heavy" }),
        )
        .await;
        assert!(
            matches!(refused, Err(attome_types::AppError::Validation(_))),
            "{refused:?}"
        );
        tx.rollback().await.expect("rollback");
        assert_eq!(count().await, 0);

        let mut tx = attome_db::tx::begin(&db).await.expect("begin");
        attome_api::business_event::raise_event(
            &mut tx,
            &name,
            admin_id,
            &serde_json::json!({ "carrier": "Aramex", "weight_kg": 2.5 }),
        )
        .await
        .expect("raise");
        tx.commit().await.expect("commit");
        assert_eq!(count().await, 1);
        let after: serde_json::Value = sqlx::query_scalar(
            "SELECT after FROM entity_change_event WHERE event_name = $1 AND record_id = $2",
        )
        .bind(&name)
        .bind(admin_id)
        .fetch_one(&db)
        .await
        .expect("the event row");
        assert_eq!(after["carrier"], "Aramex");
    });
}

/// Y1-T16: a non-administrator is refused on every model route, reads and
/// writes alike, before anything is looked up.
#[test]
fn non_admin_gets_403_on_every_route() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_user(&db, "plain-every-route").await;
        let app = full_app(system);
        let id = Uuid::now_v7();
        let gets = [
            "/api/v1/admin/model/kinds".to_owned(),
            "/api/v1/admin/model/form".to_owned(),
            format!("/api/v1/admin/model/form/{id}"),
            format!("/api/v1/admin/model/form/{id}/versions/1"),
            format!("/api/v1/admin/model/form/{id}/history"),
            format!("/api/v1/admin/model/form/{id}/diff?from=1&to=2"),
            format!("/api/v1/admin/model/form/{id}/references"),
            "/api/v1/admin/model/export".to_owned(),
        ];
        for uri in &gets {
            let resp = app.clone().oneshot(get_req(uri, &cookie)).await.unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "GET {uri}");
        }
        let posts = [
            format!("/api/v1/admin/model/form/{id}/validate"),
            format!("/api/v1/admin/model/form/{id}/commands"),
            format!("/api/v1/admin/model/form/{id}/publish"),
            "/api/v1/admin/model/blueprint/plan".to_owned(),
        ];
        for uri in &posts {
            let resp = app
                .clone()
                .oneshot(post_req(uri, &cookie, serde_json::json!({})))
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "POST {uri}");
        }
    });
}

/// Y1-T16: commands against a draft that changed since the caller read it
/// are refused with 409, and nothing is saved.
#[test]
fn stale_base_hash_on_commands_is_409() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let entity_id: Uuid =
            sqlx::query_scalar("SELECT id FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1")
                .fetch_one(&db)
                .await
                .expect("a seeded entity");
        let app = full_app(system);
        let form_id = Uuid::now_v7();
        let uri = format!("/api/v1/admin/model/form/{form_id}/commands");
        let first = app
            .clone()
            .oneshot(post_req(
                &uri,
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": format!("stale test {form_id}"),
                    "commands": [
                        { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                        { "op": "set", "path": "/sections", "value": [] }
                    ]
                }),
            ))
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::OK);
        let resp = app
            .clone()
            .oneshot(post_req(
                &uri,
                &cookie,
                serde_json::json!({
                    "base_hash": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
                    "name": format!("stale test {form_id}"),
                    "commands": [
                        { "op": "set", "path": "/sections", "value": [{ "label": "Late", "fields": [] }] }
                    ]
                }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        let read = body_json(
            app.oneshot(get_req(
                &format!("/api/v1/admin/model/form/{form_id}"),
                &cookie,
            ))
            .await
            .unwrap(),
        )
        .await;
        assert_eq!(
            read["doc"]["sections"],
            serde_json::json!([]),
            "nothing was saved"
        );
    });
}

/// Y1-T16: an object's history is the standard paginated envelope.
#[test]
fn history_uses_paginated_shape() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let entity_id: Uuid =
            sqlx::query_scalar("SELECT id FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1")
                .fetch_one(&db)
                .await
                .expect("a seeded entity");
        let app = full_app(system);
        let form_id = Uuid::now_v7();
        let saved = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/form/{form_id}/commands"),
                &cookie,
                serde_json::json!({
                    "base_hash": "",
                    "name": format!("history test {form_id}"),
                    "commands": [
                        { "op": "set", "path": "/entity", "value": entity_id.to_string() },
                        { "op": "set", "path": "/sections", "value": [] }
                    ]
                }),
            ))
            .await
            .unwrap();
        assert_eq!(saved.status(), StatusCode::OK);
        let resp = app
            .oneshot(get_req(
                &format!("/api/v1/admin/model/form/{form_id}/history?page=1&page_size=10"),
                &cookie,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert!(body["items"].is_array(), "{body}");
        assert_eq!(body["total"], 1);
        assert_eq!(body["page"], 1);
        assert_eq!(body["page_size"], 10);
    });
}

/// AA7-T5: a published option set is listed with its hash-named URL; the
/// artefact there is cached as private and immutable, comes Brotli-encoded
/// when the client accepts it, and answers 304 to its own hash. A kind that
/// is not shared answers 404.
#[test]
fn cooked_artefact_is_immutable_and_brotli() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let db = system.state().base.db.clone();
        let (_, admin) = seed_admin(&db).await;
        let (_, user) = seed_user(&db, "cooked").await;
        let app = full_app(system);
        let set_id = Uuid::now_v7();
        // Enough values that the artefact is over the 1 KiB compression floor.
        let values: Vec<serde_json::Value> = (0..40)
            .map(|n| {
                serde_json::json!({ "code": format!("code_{n}"),
                    "label_en": format!("A fairly long English label for value {n}"), "order": n })
            })
            .collect();
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/option_set/{set_id}/commands"),
                &admin,
                serde_json::json!({
                    "base_hash": "",
                    "name": format!("cooked_{}", set_id.simple()),
                    "commands": [{ "op": "set", "path": "/values", "value": values }]
                }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{}", body_json(resp).await);
        let resp = app
            .clone()
            .oneshot(post_req(
                &format!("/api/v1/admin/model/option_set/{set_id}/publish"),
                &admin,
                serde_json::json!({}),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{}", body_json(resp).await);

        let resp = app
            .clone()
            .oneshot(get_req("/api/v1/cooked/option_set", &user))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let list = body_json(resp).await;
        let key = format!("option_set:{set_id}");
        let item = list["items"]
            .as_array()
            .expect("items")
            .iter()
            .find(|item| item["key"] == key.as_str())
            .unwrap_or_else(|| panic!("{key} is listed: {list}"))
            .clone();
        let url = item["url"].as_str().expect("url").to_owned();
        let hash = item["hash"].as_str().expect("hash").to_owned();

        let mut fetch = get_req(&url, &user);
        fetch
            .headers_mut()
            .insert("accept-encoding", "br".parse().unwrap());
        let resp = app.clone().oneshot(fetch).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let header = |name: &str| {
            resp.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .to_owned()
        };
        assert_eq!(
            header("cache-control"),
            "private, max-age=31536000, immutable"
        );
        assert_eq!(header("content-encoding"), "br");
        assert_eq!(header("etag"), format!("\"{hash}\""));

        let mut again = get_req(&url, &user);
        again
            .headers_mut()
            .insert("if-none-match", format!("\"{hash}\"").parse().unwrap());
        let resp = app.clone().oneshot(again).await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_MODIFIED);

        let resp = app
            .clone()
            .oneshot(get_req(
                &format!("/api/v1/cooked/option_set/{}", "0".repeat(64)),
                &user,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "an unknown hash");
        let resp = app
            .oneshot(get_req("/api/v1/cooked/agent", &user))
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::NOT_FOUND,
            "agents are not shared"
        );
    });
}

/// G12-T1: a pack's model objects install on its layer, a reinstall changes
/// nothing, an upgrade keeps an object the customer changed, and an object a
/// newer pack no longer ships is left and reported.
#[test]
fn pack_model_objects_install_and_upgrade() {
    use attome_api::model_admin::pack_objects::install_pack_model;
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(test_system().await);
        let state = system.state().clone();
        let db = state.base.db.clone();
        let (_, cookie) = seed_admin(&db).await;
        let app = full_app(system);
        let (entity_id, entity): (Uuid, String) = sqlx::query_as(
            "SELECT id, logicalname FROM entity_info WHERE is_active IS NOT FALSE LIMIT 1",
        )
        .fetch_one(&db)
        .await
        .expect("a seeded entity");
        let pack = format!("pack_{}", &Uuid::now_v7().simple().to_string()[..12]);
        let form = |name: &str, label: &str| {
            let text = serde_json::to_string_pretty(&serde_json::json!({
                "kind": "form", "app": pack, "name": name, "schema_version": 1,
                // Named, not by id: resolved at install.
                "doc": { "entity": format!("@entity:{entity}"), "sections": [{ "label": label, "fields": [] }] }
            }))
            .unwrap()
                + "\n";
            (format!("form/{pack}/{name}.json"), text)
        };

        let first = install_pack_model(&state, &pack, vec![form("a", "One"), form("b", "One")])
            .await
            .expect("install");
        assert_eq!(first.published, 2);
        let layer: String = sqlx::query_scalar(
            "SELECT owner_layer FROM metadata_object WHERE app = $1 AND name = 'a'",
        )
        .bind(&pack)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(layer, "app");
        let stored: Uuid = sqlx::query_scalar(
            "SELECT (v.doc->>'entity')::uuid FROM metadata_object o \
               JOIN metadata_object_version v ON v.object_id = o.id \
              WHERE o.app = $1 AND o.name = 'a' AND v.state = 'published'",
        )
        .bind(&pack)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(stored, entity_id, "the entity name became its id");
        let missing = install_pack_model(
            &state,
            &pack,
            vec![(
                format!("form/{pack}/c.json"),
                serde_json::json!({
                    "kind": "form", "app": pack, "name": "c", "schema_version": 1,
                    "doc": { "entity": "@entity:no_such_entity", "sections": [] }
                })
                .to_string(),
            )],
        )
        .await;
        assert!(
            missing.is_err(),
            "a name that resolves to nothing is refused"
        );

        let again = install_pack_model(&state, &pack, vec![form("a", "One"), form("b", "One")])
            .await
            .expect("reinstall");
        assert_eq!((again.published, again.unchanged), (0, 2));

        // The customer publishes their own version of `a`.
        let path = format!("form/{pack}/a.json");
        let text = serde_json::json!({
            "kind": "form", "app": pack, "name": "a", "schema_version": 1,
            "doc": { "entity": entity_id.to_string(), "sections": [{ "label": "Customer", "fields": [] }] }
        })
        .to_string();
        let resp = app
            .clone()
            .oneshot(post_req(
                "/api/v1/admin/model/blueprint/apply",
                &cookie,
                serde_json::json!({ "files": [{ "path": path, "text": text }] }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let upgrade = install_pack_model(&state, &pack, vec![form("a", "Two"), form("b", "Two")])
            .await
            .expect("upgrade");
        assert_eq!(upgrade.published, 1, "only `b` is still the pack's");
        assert_eq!(upgrade.kept_customer, vec!["form/a".to_owned()]);

        let removed = install_pack_model(&state, &pack, vec![form("a", "Two")])
            .await
            .expect("upgrade without b");
        assert_eq!(removed.removed_from_pack, vec!["form/b".to_owned()]);

        let stranger = install_pack_model(
            &state,
            &pack,
            vec![(
                "form/customer/x.json".to_owned(),
                serde_json::to_string(&serde_json::json!({
                    "kind": "form", "app": "customer", "name": "x", "schema_version": 1,
                    "doc": { "entity": entity_id.to_string(), "sections": [] }
                }))
                .unwrap(),
            )],
        )
        .await;
        assert!(stranger.is_err(), "a pack ships only its own objects");

        let resp = app
            .clone()
            .oneshot(get_req(
                "/api/v1/admin/model/pack-objects?page_size=200",
                &cookie,
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        let mine: Vec<&serde_json::Value> = body["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["pack"] == pack.as_str())
            .collect();
        assert_eq!(mine.len(), 2, "{body}");
    });
}
