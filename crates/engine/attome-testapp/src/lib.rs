//! `attome-testapp`: the whole Attome API in process for integration tests
//! (roadmap Z15-T3).
//!
//! [`TestApp::start`] builds the engine system and the full router (the same
//! middleware stack production runs) on this test process's migrated
//! throwaway database, seeds an administrator, and returns `None` when no
//! test database is configured (the test then skips, or fails under
//! `ATTOME_TEST_REQUIRE_DB`). [`TestApp::request`] sends one request as that
//! administrator, with the `Origin` and `Sec-Fetch-Site` headers a mutation
//! needs.
//!
//! One app is built per test binary and shared, like the per-binary
//! database: tests create their own uniquely named entities, users and
//! records, so sharing adds no coupling the database did not already have.
//! Use it from tests run on `attome_testkit::run_shared`.
//!
//! A dev-dependency only: no production crate depends on this one.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    reason = "test support: a failed setup step should stop the test with its message"
)]

pub mod faults;
pub mod fixtures;
pub mod search;

use std::str::FromStr;

use attome_api::EngineSystem;
use attome_config::{AppConfig, KeyRing};
use attome_core::EngineState;
use attome_server::AppState;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::Value;
use tower::ServiceExt;
use uuid::Uuid;

const THROWAWAY_JWT_SECRET: &str = "test-only-throwaway-secret-do-not-use-in-prod";
const ISSUER: &str = "attome-test";

/// The configuration every test app runs with; the database and Redis come
/// from the test environment.
pub fn test_config() -> AppConfig {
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
                "s3_endpoint": "{s3_endpoint}", "s3_public_endpoint": "",
                "s3_region": "us-east-1", "s3_access_key": "{s3_access_key}",
                "s3_secret_key": "{s3_secret_key}",
                "s3_bucket": "attome-test", "s3_use_path_style": true, "s3_verify_ssl": false
            }},
            "auth": {{
                "jwt_secret": "{jwt_secret}", "jwt_issuer": "{issuer}", "jwt_expiry_hours": 1,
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
            "einvoice": {{ "enabled": true, "key_encryption_key": "{einvoice_key}" }},
            "integration": {{ "credential_encryption_key": "{integration_key}" }},
            "security": {{ "bootstrap_admin_email": null }}
        }}"#,
        redis_host = std::env::var("TEST_REDIS_HOST").unwrap_or_else(|_| "localhost".into()),
        redis_port = std::env::var("TEST_REDIS_PORT").unwrap_or_else(|_| "6379".into()),
        // The object store CI runs (and `attome_testkit::s3_or_skip` checks
        // for); `TEST_S3_ENDPOINT` moves it off the dev store's port.
        s3_endpoint =
            std::env::var("TEST_S3_ENDPOINT").unwrap_or_else(|_| "http://localhost:9000".into()),
        s3_access_key = attome_testkit::s3_env("S3_ACCESS_KEY"),
        s3_secret_key = attome_testkit::s3_env("S3_SECRET_KEY"),
        jwt_secret = THROWAWAY_JWT_SECRET,
        // A throwaway key: the test database is dropped after the run.
        einvoice_key = "5e".repeat(32),
        integration_key = "6a".repeat(32),
        issuer = ISSUER,
    );
    // Through the document, like a configuration loaded from a file, so the
    // secret inventory and fingerprint view are filled (Z1-T15).
    let document: Value = serde_json::from_str(&json).expect("the test configuration parses");
    let config: AppConfig =
        serde_json::from_value(document.clone()).expect("the test configuration deserializes");
    attome_testkit::with_test_database(config.with_document_views(&document), true)
}

/// A session cookie for `user_id`, signed with the test secret.
pub fn session_cookie(user_id: Uuid) -> String {
    let now = chrono::Utc::now().timestamp();
    let claims = attome_auth::SessionClaims {
        sub: user_id,
        iat: now,
        exp: now + 3600,
        jti: Uuid::now_v7(),
        epoch: 0,
        iss: ISSUER.into(),
        aud: ISSUER.into(),
        typ: attome_auth::TokenType::Session,
    };
    let ring = KeyRing::single(THROWAWAY_JWT_SECRET.to_string());
    let token = attome_auth::create_token(&claims, &ring).expect("sign the test session");
    format!("{}={token}", attome_auth::cookie::session_cookie_name(true))
}

/// Moves every captured audit event into the hash chain, so a test can read
/// `audit_header`/`audit_detail` (the record history) as the deployment's
/// chainer would have written them. A pass takes only events whose
/// transactions resolved under the snapshot's xmin, so an empty pass is not
/// the end: it chains until nothing is pending, for up to a minute.
pub async fn drain_audit(app: &TestApp) {
    attome_audit::chainer::run_until_caught_up(
        app.db(),
        app.state.audit_signer.as_deref(),
        1000,
        None,
        std::time::Duration::from_secs(60),
    )
    .await
    .expect("chain the captured audit events");
}

/// [`attome_testkit::feed_settled`] on the app's database: after it, one
/// empty consumer pass means the events written so far are all read.
pub async fn feed_settled(app: &TestApp) {
    attome_testkit::feed_settled(app.db()).await;
}

/// A user signed in for tests.
#[derive(Debug, Clone)]
pub struct TestUser {
    pub id: Uuid,
    pub cookie: String,
}

/// Creates an active user (no privileges) and its session cookie.
pub async fn seed_user(db: &attome_db::DbPool, label: &str) -> TestUser {
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO user_account (id, user_name, email, is_active) \
         VALUES ($1, $2, $2 || '@test.invalid', true)",
    )
    .bind(id)
    .bind(format!("testapp-{label}-{id}"))
    .execute(db)
    .await
    .expect("insert a test user");
    TestUser {
        id,
        cookie: session_cookie(id),
    }
}

/// Creates a user holding `system.admin`.
pub async fn seed_admin(db: &attome_db::DbPool) -> TestUser {
    let user = seed_user(db, "admin").await;
    let privilege: Uuid = sqlx::query_scalar("SELECT id FROM privilege WHERE key = 'system.admin'")
        .fetch_one(db)
        .await
        .expect("system.admin is seeded by attome_security's seed");
    sqlx::query(
        "INSERT INTO user_account_mm_privilege (id, user_ref, privilege_ref, is_active, created_at) \
         VALUES ($1, $2, $3, true, NOW())",
    )
    .bind(Uuid::now_v7())
    .bind(user.id)
    .bind(privilege)
    .execute(db)
    .await
    .expect("grant system.admin");
    user
}

/// The whole API in process, with a seeded administrator.
#[derive(Clone)]
pub struct TestApp {
    pub router: axum::Router,
    pub state: EngineState,
    pub admin: TestUser,
}

impl std::fmt::Debug for TestApp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TestApp")
            .field("admin", &self.admin.id)
            .finish_non_exhaustive()
    }
}

static SHARED: tokio::sync::OnceCell<Option<TestApp>> = tokio::sync::OnceCell::const_new();

/// The seeded copy this process's apps share, made once; `None` when the
/// process boots from the migrations.
static SEEDED_URL: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

/// CI: a copy of the platform as a boot leaves it, made once per server,
/// instead of every test process seeding it from the migrations. Every app
/// of the process (the shared one, `start_with`, the schema variants) runs
/// on this one database, so a second app sees what the first one made.
fn seeded_url() -> Option<&'static str> {
    SEEDED_URL
        .get_or_init(|| {
            std::env::var_os(attome_testkit::SEEDED_TEMPLATE_ENV)?;
            match attome_testkit::seeded_db_url(&seed_key(), seed_template) {
                Ok(url) => Some(url),
                Err(error) => {
                    eprintln!(
                        "attome-testapp: no seeded template ({error}); booting from the migrations"
                    );
                    None
                }
            }
        })
        .as_deref()
}

/// The test configuration, on the process's database.
fn process_config() -> AppConfig {
    let mut config = test_config();
    if let Some(url) = seeded_url() {
        attome_testkit::point_config_at(&mut config, url);
    }
    config
}

/// The process's database URL: the seeded copy, else the migrated database.
fn process_db_url() -> Option<String> {
    let migrated = attome_testkit::migrated_db_url()?;
    Some(seeded_url().map_or(migrated, str::to_owned))
}

async fn build() -> Option<TestApp> {
    attome_testkit::migrated_db_url()?;
    build_with(process_config()).await
}

/// What the seeded template depends on beyond the migrations: the platform
/// bundles and the platform changesets, hashed (FNV-1a over each file's path
/// and bytes, in path order). The engines' seed code is not in it, which is
/// why only CI, whose database server is new each run, uses the template
/// ([`attome_testkit::SEEDED_TEMPLATE_ENV`]).
fn seed_key() -> String {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, out);
            } else {
                out.push(path);
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let mut files = Vec::new();
    for dir in ["changesets"] {
        walk(&root.join(dir), &mut files);
    }
    files.sort();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for file in &files {
        let rel = file.strip_prefix(&root).unwrap_or(file).to_string_lossy();
        let bytes = std::fs::read(file).unwrap_or_default();
        for byte in rel.as_bytes().iter().chain(bytes.iter()) {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("{hash:016x}")
}

/// Boots the engine system once on `url` (the template being built), on a
/// runtime of its own that is dropped, with every task it spawned, before
/// this returns. No administrator is seeded: each test process seeds its own.
fn seed_template(url: &str) -> Result<(), String> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|error| format!("start the seed runtime: {error}"))?;
    let mut config = test_config();
    attome_testkit::point_config_at(&mut config, url);
    let result = runtime.block_on(async {
        let db = attome_db::create_pool(&config)
            .await
            .map_err(|error| format!("connect the template: {error}"))?;
        let (router, state) = build_system(config, db.clone()).await;
        drop(router);
        drop(state);
        db.close().await;
        Ok(())
    });
    runtime.shutdown_timeout(std::time::Duration::from_secs(5));
    result
}

async fn build_with(config: AppConfig) -> Option<TestApp> {
    attome_testkit::migrated_db_url()?;
    let db = attome_db::create_pool(&config)
        .await
        .expect("connect the test database");
    Some(build_on(config, db).await)
}

async fn build_on(config: AppConfig, db: attome_db::DbPool) -> TestApp {
    let (router, state) = build_system(config, db).await;
    let admin = seed_admin(&state.base.db).await;
    TestApp {
        router,
        state,
        admin,
    }
}

/// The engine system and its router on `db`, the platform definitions
/// applied: what a boot leaves, before any test user.
async fn build_system(config: AppConfig, db: attome_db::DbPool) -> (axum::Router, EngineState) {
    let redis = attome_cache::create_redis_pool(&config)
        .await
        .expect("connect the test Redis");
    let coordination = attome_cache::create_role_redis_pool(
        &config,
        attome_cache::CacheRole::Coordination,
        &redis,
    )
    .await
    .expect("connect the coordination Redis");
    let storage = attome_storage::create_storage_client(&config)
        .await
        .expect("build the storage client");
    let base = AppState::new(
        config,
        db.clone(),
        db.clone(),
        db.clone(),
        redis,
        coordination,
        storage,
    );
    // Held from before the engine system's build (it seeds the sidebar and
    // the platform rows) to after the platform definitions, as a real boot
    // holds it (`attome::platform_seed_lock`): two test processes building an
    // app at once against one database otherwise race on the same seed rows.
    let seed_lock = platform_seed_lock(&db).await;
    let system = EngineSystem::builder(EngineState::new(base))
        .register(attome_security::model::SecurityModel)
        // E27: erasing a person ends what the consent ledger allows.
        .register(attome_compliance::model::ComplianceModel)
        .register(attome_billing::BillingModel)
        // F11: the revenue recognition routes (`/api/v1/ledger/revrec/*`).
        .register(attome_ledger::LedgerModel)
        .register(attome_einvoice::EinvoiceModel)
        // F6-T11: delivery proof routes.
        .register(attome_fulfilment::FulfilmentModel)
        // G17-T10: the adherence routes.
        .register(attome_workforce::WorkforceModel)
        .register(attome_document::engine::DocumentModel)
        // AB4-T6: the ops engine's routes (drill evidence, schedules).
        .register(attome_ops::OpsModel)
        // F9, D6: the partner and sales routes their pack tests call.
        .register(attome_partner::PartnerModel)
        .register(attome_sales::SalesModel)
        // D22: the call page, recording and coaching routes; E: the
        // marketing list and nurture routes.
        .register(attome_callintel::CallintelModel)
        .register(attome_marketing::MarketingModel)
        .register(attome_docgen::model::DocgenModel)
        // A25: the search settings and facet routes `search_settings` calls.
        .register(attome_search::SearchModel)
        // F10: the payroll hand-off the commission scenario ends on.
        .register(attome_hr::HrModel)
        // W1-T5: the contract playbook check; W1-T6: the draft route.
        .register(attome_contract::ContractModel)
        // AH7-T3: the agent activation check, and the action routes.
        .register(attome_ai::ActionModel)
        // V2-D1532 (7): the inbound integration webhook a Teams bot posts to.
        .register(attome_integration::model::IntegrationModel)
        // The workflow, service, metric and report engines' routes: workflow
        // coverage (T7), on-call pages (H7), the metric builder (P9) and
        // secured SQL reports (P8) are tested through them.
        .register(attome_workflow::WorkflowModel)
        .register(attome_service::ServiceModel)
        // M7: state models and `POST /api/v1/{entity}/{id}/transition`.
        .register(attome_state::StateModel)
        .register(attome_metric::MetricModel)
        .register(attome_report::ReportModel)
        // T7-T1: customer tests simulate published workflows.
        .register_workflow_simulator(attome_workflow::simulate::PublishedWorkflowSimulator)
        .build()
        .await
        .expect("build the engine system");
    system
        .state()
        .modules
        .store(std::sync::Arc::new(attome_modules::ModuleSet::from_bits(
            [u64::MAX; 4],
        )));
    let state = system.state().clone();
    let base_state = state.base.clone();
    let router =
        attome_server::ServerBuilder::new(base_state.clone(), (*base_state.config).clone())
            .add_bundle(system.core_routes())
            .build(|r| attome_api::apply_s2s_layer(r, base_state.clone()));
    apply_platform_definitions(&state).await;
    release_platform_seed_lock(seed_lock).await;
    (router, state)
}

/// `attome::role_seed_lock::ADVISORY_LOCK_NAMESPACE`.
const SEED_NAMESPACE: i32 = 10;
/// `attome::platform_seed_lock`'s key: the same lock a real boot takes.
const SEED_KEY: &str = "server/boot:platform-seed";

/// The platform seed lock, on a connection of its own that holds it until
/// [`release_platform_seed_lock`].
async fn platform_seed_lock(db: &attome_db::DbPool) -> sqlx::pool::PoolConnection<sqlx::Postgres> {
    let mut conn = db
        .acquire()
        .await
        .expect("a connection for the platform seed lock");
    loop {
        let held: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1, hashtext($2))")
            .bind(SEED_NAMESPACE)
            .bind(SEED_KEY)
            .fetch_one(&mut *conn)
            .await
            .expect("try the platform seed lock");
        if held {
            return conn;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

async fn release_platform_seed_lock(mut conn: sqlx::pool::PoolConnection<sqlx::Postgres>) {
    let _released: Result<bool, _> =
        sqlx::query_scalar("SELECT pg_advisory_unlock($1, hashtext($2))")
            .bind(SEED_NAMESPACE)
            .bind(SEED_KEY)
            .fetch_one(&mut *conn)
            .await;
}

/// The platform definitions the tests need, applied while
/// [`platform_seed_lock`] is held (`build_on`), so test processes building an
/// app at once against one database never claim the same changeset together.
async fn apply_platform_definitions(state: &EngineState) {
    // Docgen: boot seeds this entity; the packs upsert their document
    // templates into it. Then the entities of engines registered above that
    // pack and engine tests write to: saved searches, workflow definitions
    // (the marketing pack's nurture tracks look them up), contract versions
    // (the contract pack's views read them), call trackers and analyses (call
    // intelligence), AI personalities (the agent definition looks them up),
    // and the metric governance fields (the metric tests read
    // `dimension_attributes`; the engine system applies the metric and
    // glossary definitions it builds on), and integration systems (the
    // marketing pack's social posts look them up).
    for module in [
        "attome-docgen",
        "attome-integration",
        "attome-search-saved-search",
        "attome-workflow",
        "attome-contract",
        "attome-callintel",
        "attome-ai-personality",
        "attome-metric-governance",
    ] {
        attome_api::changeset::boot::apply_platform_definition(state, module)
            .await
            .unwrap_or_else(|e| panic!("apply the {module} platform definition: {e}"));
    }
}

impl TestApp {
    /// The shared app, or `None` when no test database is configured.
    pub async fn start() -> Option<TestApp> {
        SHARED.get_or_init(build).await.clone()
    }

    /// An app of its own (not the shared one) with `edit` applied to the
    /// test configuration: a fault test points the object store at a fake
    /// (`faults::FakeS3`). `None` when no test database is configured.
    pub async fn start_with(edit: impl FnOnce(&mut AppConfig)) -> Option<TestApp> {
        attome_testkit::migrated_db_url()?;
        let mut config = process_config();
        edit(&mut config);
        build_with(config).await
    }

    /// An app of its own whose connections use `search_path` (T5-T4: a
    /// workspace's schema first, as its own process runs). `None` when no
    /// test database is configured.
    pub async fn start_in_schema(search_path: &str) -> Option<TestApp> {
        Self::start_in_schema_with(search_path, |_| {}).await
    }

    /// [`TestApp::start_in_schema`] with `edit` applied to the test
    /// configuration (a build-tool test turns the AI fields surface on).
    pub async fn start_in_schema_with(
        search_path: &str,
        edit: impl FnOnce(&mut AppConfig),
    ) -> Option<TestApp> {
        let url = process_db_url()?;
        let mut config = process_config();
        edit(&mut config);
        // A later `-c search_path` overrides the one the URL carries.
        let options = sqlx::postgres::PgConnectOptions::from_str(&url)
            .expect("the test database URL parses")
            .options([("search_path", search_path)]);
        let db = sqlx::postgres::PgPoolOptions::new()
            .max_connections(5)
            .connect_with(options)
            .await
            .expect("connect the test database in the workspace schema");
        Some(build_on(config, db).await)
    }

    /// The database pool.
    /// The web portal routes (`/{keyword}/api/v1/...`) as the real server
    /// mounts them: an audience bundle behind the same outer layers.
    pub fn portal_router(&self) -> axum::Router {
        let base = self.state.base.clone();
        attome_server::ServerBuilder::new(base.clone(), (*base.config).clone())
            .add_audience_bundle(attome_server::RouteBundle::new(attome_portal::router::app(
                self.state.clone(),
            )))
            .build(|r| attome_api::apply_s2s_layer(r, base.clone()))
    }

    pub fn db(&self) -> &attome_db::DbPool {
        &self.state.base.db
    }

    /// Applies every changeset of each pack under `packs/`, in order (a
    /// pack's dependencies first), then rebuilds the metadata registry so the
    /// installed fields are readable at once. Idempotent.
    pub async fn install_packs(&self, packs: &[&str]) {
        for pack in packs {
            let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../packs")
                .join(pack)
                .join("changesets");
            let mut files: Vec<_> = std::fs::read_dir(&dir)
                .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|x| x == "json"))
                .collect();
            files.sort();
            for file in &files {
                let text = std::fs::read_to_string(file)
                    .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
                let value: Value = serde_json::from_str(&text)
                    .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
                attome_api::changeset::boot::apply_pack_document(&self.state, &value)
                    .await
                    .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
            }
        }
        let registry = attome_core::build_registry(&self.state.base.db)
            .await
            .expect("build the metadata registry");
        self.state.entities.swap(registry);
    }

    /// Sends one request as the administrator; returns the status and the
    /// JSON body (`Null` when the body is empty or not JSON).
    pub async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let cookie = self.admin.cookie.clone();
        self.request_as(&cookie, method, path, body).await
    }

    /// E27: writes down, as the administrator, that a record's person gave
    /// or withdrew consent to `purpose` on every channel.
    pub async fn consent(&self, (entity, id): (&str, Uuid), purpose: &str, given: bool) {
        let word = if given { "grant" } else { "withdraw" };
        let body = serde_json::json!({
            "purpose_key": purpose, "regarding_entity": entity, "regarding_id": id,
        });
        let (status, answer) = self
            .request(
                Method::POST,
                &format!("/api/v1/consents/{word}"),
                Some(body),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{word} {purpose}: {answer}");
    }

    /// Sends one request with no credential, the raw `body` and `headers`,
    /// as an outside caller (a gateway's webhook) would.
    pub async fn request_public(
        &self,
        method: Method,
        path: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder().method(method).uri(path);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = self
            .router
            .clone()
            .oneshot(
                builder
                    .body(Body::from(body))
                    .expect("a well-formed request"),
            )
            .await
            .expect("the router answers");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("read the response body");
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// Sends one request as the administrator with extra `headers` (an
    /// `If-Match`, say).
    pub async fn request_with(
        &self,
        method: Method,
        path: &str,
        headers: &[(&str, &str)],
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mutating = method != Method::GET;
        let mut builder = Request::builder()
            .method(method)
            .uri(path)
            .header("cookie", self.admin.cookie.as_str())
            .header("origin", "http://localhost:4200")
            .header("sec-fetch-site", "same-origin");
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let body = match body {
            Some(value) => {
                builder = builder.header("content-type", "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        let response = self
            .router
            .clone()
            .oneshot(builder.body(body).expect("a well-formed request"))
            .await
            .expect("the router answers");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("read the response body");
        self.after_metadata_write(mutating, path, status).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    /// A server picks up a metadata write through its registry catch-up,
    /// which is asynchronous and debounced; a test reads straight after the
    /// write, so a successful admin write rebuilds the registry here first.
    async fn after_metadata_write(&self, mutating: bool, path: &str, status: StatusCode) {
        if mutating && status.is_success() && path.starts_with("/api/v1/admin/") {
            let registry = attome_core::build_registry(&self.state.base.db)
                .await
                .expect("build the metadata registry");
            self.state.entities.swap(registry);
        }
    }

    /// Sends one request with `cookie`.
    pub async fn request_as(
        &self,
        cookie: &str,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        self.request_as_with(cookie, method, path, &[], body).await
    }

    /// Sends one request with `cookie` and extra `headers` (a workspace
    /// header, say).
    pub async fn request_as_with(
        &self,
        cookie: &str,
        method: Method,
        path: &str,
        headers: &[(&str, &str)],
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mutating = method != Method::GET;
        let mut builder = Request::builder()
            .method(method)
            .uri(path)
            .header("cookie", cookie)
            .header("origin", "http://localhost:4200")
            .header("sec-fetch-site", "same-origin");
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let body = match body {
            Some(value) => {
                builder = builder.header("content-type", "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        let response = self
            .router
            .clone()
            .oneshot(builder.body(body).expect("a well-formed request"))
            .await
            .expect("the router answers");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("read the response body");
        self.after_metadata_write(mutating, path, status).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }
}
