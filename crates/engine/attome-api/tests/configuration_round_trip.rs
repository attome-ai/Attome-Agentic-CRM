//! A configuration carried through the changeset engine: apply an export with
//! one of everything added, plan it again (nothing), take a field out and put
//! it back, take all of it out and put it back. Every export must come back
//! byte for byte.
//!
//! ```powershell
//! cargo test -p attome-api --test configuration_round_trip -- --test-threads=1
//! ```

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_api::EngineSystem;
use attome_api::bundle::{
    AppDef, AttributeDef, Bundle, EntityDef, FieldSecurityProfileDef, PrivilegeDef, ProfileField,
    QueryDef, QueryRef, RoleDef, RoleEntityAccess, RoleGrant, SidebarDef, ViewDef, canonical_json,
    export_bundle,
};
use attome_api::changeset::promotion::{apply_configuration, apply_operations};
use attome_api::changeset::undo::undo_now;
use attome_config::AppConfig;
use attome_core::EngineState;
use attome_server::AppState;
use attome_testkit::{DbUrlParts, skip_if_no_db};
use serde_json::{Value, json};
use uuid::Uuid;

const THROWAWAY_JWT_SECRET: &str = "test-only-throwaway-secret-do-not-use-in-prod";

/// `config.database.{host,port,dbname,user,password}` must resolve to the
/// exact same database `DATABASE_URL` names, not a placeholder — unlike the
/// single pool `attome_db::create_pool` builds (which honors `DATABASE_URL`
/// directly under `APP_ENV=debug`), `attome_db::create_migrator_pool`/
/// `create_migrator_connection`/`create_readonly_pool` build their own URL
/// straight from these config fields (`AppConfig::migrator_database_url`
/// etc.), with **no `DATABASE_URL` awareness at all** — by design, since
/// those exist specifically to authenticate as a *different*, specific role
/// when one is configured. Left as placeholders ("unused"/port 5555, the
/// **dev** port), any code path that reaches one of those pools — e.g.
/// `attome-metadata::provision::sync_attribute_index`'s inline `CREATE INDEX
/// CONCURRENTLY`, hit here because platform-bundle boot seeding (D-478)
/// creates sortable/filterable attributes on brand-new, empty tables, which
/// always takes the inline (non-async) path — either fails outright
/// ("password authentication failed for user \"unused\"", reproduced
/// against every test in this file, not just one) or, worse, could
/// authenticate against the unrelated **dev** database on port 5555 if a
/// role named "unused" ever existed there. Parsing `DATABASE_URL` (which
/// `attome_testkit::migrated_db_url()` has already rewritten to this binary's own
/// throwaway clone by the time `test_config` runs — see `test_system`'s
/// call order) and threading its real parts through here is what makes every
/// pool this test harness builds land on the same, correct, isolated
/// database.
fn test_config() -> AppConfig {
    // Read directly, not via `attome_testkit::configured_db_url()` — that
    // function deliberately returns the *pre-rewrite* URL the harness
    // configured (the template `test_db_url()` clones from), and this needs
    // the post-rewrite one pointing at this binary's own throwaway clone.
    let db_url = attome_testkit::migrated_db_url().expect(
        "DATABASE_URL must be set (by attome_testkit::migrated_db_url(), called before \
         test_config in test_system) to build a working AppConfig",
    );
    let db = DbUrlParts::parse(&db_url).expect("DATABASE_URL must parse");

    let json = format!(
        r#"{{
            "app": {{
                "port": 0, "server_host": "127.0.0.1", "frontend_host": "localhost",
                "frontend_port": 4200, "log_level": "error", "threads": 1,
                "max_body_size_bytes": 16777216, "request_timeout_secs": 5,
                "enable_session": true, "max_connection_num": 64,
                "max_connection_num_per_ip": 16, "use_gzip": false,
                "enable_compression": false, "gzip_level": 1, "br_level": 1,
                "idle_connection_timeout": 30, "keepalive_requests": 100,
                "static_files_cache_time": 0, "server_header_field": "attome-test"
            }},
            "database": {{
                "host": "{db_host}", "port": {db_port}, "dbname": "{db_name}",
                "user": "{db_user}", "password": "{db_password}", "schema": "attome_dev",
                "connection_number": 5, "timeout": 5.0
            }},
            "cache": {{
                "host": "{redis_host}", "port": {redis_port}, "password": "",
                "db": 9, "connection_pool_size": 4, "timeout": 2000,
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
            "security": {{ "bootstrap_admin_email": null }},
            "approval": {{ "required_actions": [] }},
            "audit": {{ "chainer_enabled": false }}
        }}"#,
        db_host = db.host,
        db_port = db.port,
        db_name = db.dbname,
        db_user = db.user,
        db_password = db.password,
        redis_host = std::env::var("TEST_REDIS_HOST").unwrap_or_else(|_| "localhost".into()),
        redis_port = std::env::var("TEST_REDIS_PORT").unwrap_or_else(|_| "6379".into()),
        jwt_secret = THROWAWAY_JWT_SECRET,
    );
    let mut config: AppConfig =
        serde_json::from_str(&json).expect("test_config JSON must deserialize into AppConfig");
    config.metadata.recovery_archive_key_encryption_key =
        attome_config::KeyRing::single("12".repeat(32));
    config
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

// ── The test object graph ───────────────────────────────────────────────────

/// Everything one bundle adds on top of a live export. Names are unique per
/// run so a re-run against the same throwaway database does not collide.
struct Graph {
    entity: String,
    query_name: String,
    view_name: String,
    group: String,
    item: String,
    role: String,
    profile: String,
    app_name: String,
}

impl Graph {
    fn new() -> Self {
        let entity = attome_testkit::unique_logicalname("bndl");
        let tag = attome_testkit::unique("bndl");
        Graph {
            entity,
            query_name: format!("{tag}-list"),
            view_name: format!("{tag}-all"),
            group: format!("Bundle Group {tag}"),
            item: format!("Bundle Item {tag}"),
            role: format!("bundle-role-{tag}"),
            profile: format!("bundle-profile-{tag}"),
            app_name: format!("bundle-app-{tag}"),
        }
    }

    fn attr(name: &str, field_type: &str) -> AttributeDef {
        AttributeDef {
            logicalname: name.to_owned(),
            display_name: name.to_uppercase(),
            field_type: field_type.to_owned(),
            is_required: false,
            is_sensitive: false,
            is_write_restricted: false,
            is_sortable: false,
            is_filterable: false,
            lookup_entity: (field_type == "lookup").then(|| "user_account".to_owned()),
            options: None,
            max_length: None,
            on_target_delete: "orphan".to_owned(),
            data_classification: "general".to_owned(),
            purpose: None,
            is_customized: false,
        }
    }

    /// `base` + this graph, normalized.
    fn bundle_on(&self, base: &Bundle) -> Bundle {
        let mut b = base.clone();
        b.entities.push(EntityDef {
            extends: None,
            business_key: None,
            is_reference_data: None,
            logicalname: self.entity.clone(),
            display_name: "Bundle Apply Test".to_owned(),
            primary_name_attribute: Some("name".to_owned()),
            is_append_only: false,
            is_audited: false,
            category: None,
            is_customized: false,
            storage_mode: None,
            attributes: vec![
                Self::attr("name", "text"),
                Self::attr("amount", "number"),
                Self::attr("owner", "lookup"),
            ],
        });
        for action in ["read", "create", "update", "delete", "bulk"] {
            let key = format!("{}.{action}", self.entity);
            b.privileges.push(PrivilegeDef {
                key: key.clone(),
                name: key,
                description: Some(format!("Per-entity privilege: {action} on {}", self.entity)),
            });
        }
        b.queries.push(QueryDef {
            entity: Some(self.entity.clone()),
            name: self.query_name.clone(),
            sql: format!("SELECT id, name FROM {}", self.entity),
            table_definition: Some("[]".to_owned()),
            required_privilege: Some(format!("{}.read", self.entity)),
            is_report: false,
            entity_mappings: Vec::new(),
            is_customized: false,
            query_spec: None,
            parameters: None,
        });
        b.views.push(ViewDef {
            entity: self.entity.clone(),
            name: self.view_name.clone(),
            query: QueryRef {
                entity: Some(self.entity.clone()),
                name: self.query_name.clone(),
            },
            icon: "las la-table".to_owned(),
            table_definition: Value::Array(Vec::new()),
            is_default: true,
            is_customized: false,
            kind: "list".to_owned(),
            view_metadata: Value::Object(serde_json::Map::new()),
        });
        b.sidebar.push(SidebarDef {
            path: vec![self.group.clone()],
            route: None,
            icon: Some("las la-folder".to_owned()),
            color: None,
            display_order: 900,
            is_container: true,
            entity: None,
            module_key: None,
            is_disabled: false,
            privileges: Vec::new(),
            is_customized: false,
        });
        b.sidebar.push(SidebarDef {
            path: vec![self.group.clone(), self.item.clone()],
            route: Some(format!("/entity/{}", self.entity)),
            icon: Some("las la-table".to_owned()),
            color: None,
            display_order: 1,
            is_container: false,
            entity: Some(self.entity.clone()),
            module_key: None,
            is_disabled: false,
            privileges: vec![format!("{}.read", self.entity)],
            is_customized: false,
        });
        b.field_security_profiles.push(FieldSecurityProfileDef {
            name: self.profile.clone(),
            description: Some("bundle apply test profile".to_owned()),
            is_customized: false,
            fields: vec![ProfileField {
                entity: self.entity.clone(),
                field: "amount".to_owned(),
                can_read: true,
                can_update: false,
            }],
        });
        b.roles.push(RoleDef {
            name: self.role.clone(),
            description: Some("bundle apply test role".to_owned()),
            access_level: 3,
            position_hierarchy_enabled: false,
            is_customized: false,
            privileges: vec![RoleGrant {
                privilege: format!("{}.read", self.entity),
                conditions: Vec::new(),
            }],
            entity_access: vec![RoleEntityAccess {
                entity: self.entity.clone(),
                read_access_level: 3,
                write_access_level: 1,
                delete_access_level: 0,
                read_owner_visible: false,
                write_owner_visible: false,
                delete_owner_visible: false,
                operations: Default::default(),
            }],
            field_security_profiles: vec![self.profile.clone()],
        });
        b.apps.push(AppDef {
            name: self.app_name.clone(),
            icon: "las la-th-large".to_owned(),
            entities: serde_json::json!([self.entity.clone()]),
            roles: serde_json::json!([]),
            display_order: 0,
            is_active: true,
        });
        b.normalize();
        b
    }
}

async fn attribute_state(state: &EngineState, entity: &str, field: &str) -> Option<(bool, bool)> {
    sqlx::query_as::<_, (bool, bool)>(
        "SELECT (a.is_active IS NULL OR a.is_active = true) AS live, \
                EXISTS (SELECT 1 FROM information_schema.columns c \
                        WHERE c.table_name = e.logicalname AND c.column_name = a.logicalname) AS has_column \
         FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
         WHERE e.logicalname = $1 AND a.logicalname = $2 \
         ORDER BY (a.is_active IS NULL OR a.is_active = true) DESC LIMIT 1",
    )
    .bind(entity)
    .bind(field)
    .fetch_optional(&state.base.db)
    .await
    .expect("attribute state")
}

async fn apply(state: &EngineState, wanted: &Bundle, allow_removals: bool) {
    apply_configuration(state, wanted, allow_removals)
        .await
        .unwrap_or_else(|e| panic!("apply: {e:?}"));
}

async fn export(state: &EngineState) -> Bundle {
    export_bundle(&state.base.db).await.expect("export")
}

/// The generated changesets of this test's scope, so a second apply that
/// changes nothing is seen to write none.
async fn applied(state: &EngineState) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM changeset_apply WHERE scope = 'test'")
        .fetch_one(&state.base.db)
        .await
        .expect("count")
}

// feature: A22
#[test]
fn a_configuration_goes_in_out_and_in_again_unchanged() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(build_test_system().await);
        let state = system.state().clone();
        let graph = Graph::new();
        let before = export(&state).await;
        let full = graph.bundle_on(&before);

        apply(&state, &full, false).await;
        let exported_full = export(&state).await;
        let entity = exported_full
            .entities
            .iter()
            .find(|e| e.logicalname == graph.entity)
            .expect("the entity is there");
        assert_eq!(entity.attributes.len(), 3, "{entity:#?}");
        assert!(
            exported_full
                .queries
                .iter()
                .any(|q| q.name == graph.query_name)
        );
        assert!(
            exported_full
                .views
                .iter()
                .any(|v| v.name == graph.view_name)
        );
        assert!(
            exported_full
                .sidebar
                .iter()
                .any(|s| s.path == vec![graph.group.clone(), graph.item.clone()])
        );
        let role = exported_full
            .roles
            .iter()
            .find(|r| r.name == graph.role)
            .expect("the role is there");
        assert_eq!(role.privileges.len(), 1, "{role:#?}");
        assert_eq!(role.entity_access.len(), 1, "{role:#?}");
        assert_eq!(role.field_security_profiles, vec![graph.profile.clone()]);
        assert!(
            exported_full
                .apps
                .iter()
                .any(|a| a.name == graph.app_name && a.is_active)
        );

        // The same configuration again is nothing to do.
        let count = applied(&state).await;
        apply(&state, &full, true).await;
        assert_eq!(applied(&state).await, count, "no changeset for no change");

        // One field out, and back.
        let mut minus_amount = full.clone();
        minus_amount
            .entities
            .iter_mut()
            .find(|e| e.logicalname == graph.entity)
            .unwrap()
            .attributes
            .retain(|a| a.logicalname != "amount");
        minus_amount
            .field_security_profiles
            .iter_mut()
            .find(|p| p.name == graph.profile)
            .unwrap()
            .fields
            .clear();
        minus_amount.normalize();
        let kept = apply_configuration(&state, &minus_amount, false)
            .await
            .expect("without removals the field stays");
        assert!(
            kept.iter().any(|k| format!("{k:?}").contains("amount")),
            "what stays is named: {kept:?}"
        );
        apply(&state, &minus_amount, true).await;
        let (live, has_column) = attribute_state(&state, &graph.entity, "amount")
            .await
            .expect("the field's row stays");
        assert!(!live, "the field is retired");
        assert!(has_column, "its column and data stay");
        apply(&state, &full, false).await;
        assert_eq!(
            String::from_utf8(canonical_json(&export(&state).await)).unwrap(),
            String::from_utf8(canonical_json(&exported_full)).unwrap(),
            "the field is back as it was"
        );

        // Everything out, and back.
        apply(&state, &before, true).await;
        let without = export(&state).await;
        assert!(
            !without
                .entities
                .iter()
                .any(|e| e.logicalname == graph.entity)
        );
        assert!(!without.roles.iter().any(|r| r.name == graph.role));
        assert!(
            !without
                .sidebar
                .iter()
                .any(|s| s.path.first() == Some(&graph.group))
        );
        apply(&state, &full, false).await;
        assert_eq!(
            String::from_utf8(canonical_json(&export(&state).await)).unwrap(),
            String::from_utf8(canonical_json(&exported_full)).unwrap(),
            "all of it is back as it was"
        );
    });
}

async fn last_changeset(state: &EngineState) -> Uuid {
    sqlx::query_scalar(
        "SELECT changeset_id FROM changeset_apply WHERE layer = 'project' \
          ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .fetch_one(&state.base.db)
    .await
    .expect("an applied changeset")
}

fn text(bundle: &Bundle) -> String {
    String::from_utf8(canonical_json(bundle)).expect("utf-8")
}

// feature: A22
#[test]
fn an_undo_returns_the_starting_configuration_and_can_itself_be_undone() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(build_test_system().await);
        let state = system.state().clone();
        let graph = Graph::new();
        let before = export(&state).await;
        apply(&state, &graph.bundle_on(&before), false).await;
        let full = export(&state).await;
        let changeset = last_changeset(&state).await;

        let undone = undo_now(&state, changeset, false, false)
            .await
            .expect("undone");
        assert!(undone.changed_since.is_empty(), "{undone:?}");
        assert!(undone.holds_data.is_empty(), "{undone:?}");
        // Privileges stay, granted to nobody, and the answer says so.
        assert!(
            undone.stays.iter().any(|s| s.contains("ensure_privilege")),
            "{:?}",
            undone.stays
        );
        let mut after = export(&state).await;
        after
            .privileges
            .retain(|p| !p.key.starts_with(&format!("{}.", graph.entity)));
        assert_eq!(text(&after), text(&before), "back to the start");

        let again = undo_now(&state, changeset, false, false).await;
        assert!(again.is_err(), "once is enough: {again:?}");

        let undo = last_changeset(&state).await;
        undo_now(&state, undo, false, false)
            .await
            .expect("the undo is undone");
        assert_eq!(text(&export(&state).await), text(&full), "all of it again");
    });
}

// feature: A22
#[test]
fn an_undo_is_refused_for_later_changes_and_for_data_it_would_hide() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(build_test_system().await);
        let state = system.state().clone();
        let graph = Graph::new();
        apply(&state, &graph.bundle_on(&export(&state).await), false).await;
        let entity = json!({ "entity": graph.entity });
        let relabel = |label: &str| {
            vec![json!({
                "seq": 1, "op": "update_entity", "phase": "expand", "target": entity,
                "args": { "definition": { "display_name": label } }
            })]
        };
        let first = apply_operations(&state, relabel("First")).await.unwrap();
        apply_operations(&state, relabel("Second")).await.unwrap();

        let refused = undo_now(&state, first, false, false)
            .await
            .expect("planned");
        assert!(!refused.applicable);
        assert_eq!(refused.changed_since.len(), 1, "{refused:?}");
        assert!(refused.changed_since[0].ends_with("display_name"));

        let added = apply_operations(
            &state,
            vec![json!({
                "seq": 1, "op": "add_field", "phase": "expand",
                "target": { "entity": graph.entity, "field": "extra" },
                "args": { "definition": { "display_name": "Extra", "field_type": "text" } }
            })],
        )
        .await
        .unwrap();
        sqlx::query(&format!(
            "INSERT INTO {} (id, name, extra, is_active, row_version) \
             VALUES (uuidv7(), 'a', 'in use', true, 1)",
            graph.entity
        ))
        .execute(&state.base.db)
        .await
        .expect("a record");
        let refused = undo_now(&state, added, false, false)
            .await
            .expect("planned");
        assert!(!refused.applicable);
        assert_eq!(refused.holds_data, [format!("{}.extra", graph.entity)]);
        undo_now(&state, added, false, true).await.expect("hidden");
        let (live, has_column) = attribute_state(&state, &graph.entity, "extra")
            .await
            .expect("the field's row stays");
        assert!(!live && has_column, "hidden, its data kept");
    });
}

// feature: A22
#[test]
fn an_undo_puts_replaced_values_back_and_leaves_edited_ones() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(build_test_system().await);
        let state = system.state().clone();
        let graph = Graph::new();
        let mut wanted = graph.bundle_on(&export(&state).await);
        let entity = wanted
            .entities
            .iter_mut()
            .find(|e| e.logicalname == graph.entity)
            .unwrap();
        entity.attributes.push(Graph::attr("code", "text"));
        entity.attributes.push(Graph::attr("stage", "text"));
        wanted.normalize();
        apply(&state, &wanted, false).await;
        let before = export(&state).await;

        let table = &graph.entity;
        let mut ids = Vec::new();
        for (code, stage) in [("007", "open"), ("abc", "open"), ("5", "closed")] {
            let id: Uuid = sqlx::query_scalar(&format!(
                "INSERT INTO {table} (id, name, code, stage, is_active, row_version) \
                 VALUES (uuidv7(), 'r', $1, $2, true, 1) RETURNING id"
            ))
            .bind(code)
            .bind(stage)
            .fetch_one(&state.base.db)
            .await
            .expect("a record");
            ids.push(id);
        }

        let changeset = apply_operations(
            &state,
            vec![
                json!({ "seq": 1, "op": "rename_field", "phase": "expand",
                        "target": { "entity": table, "field": "stage" },
                        "args": { "new_name": "step_name" } }),
                json!({ "seq": 2, "op": "data_step", "phase": "expand",
                        "target": { "entity": table },
                        "args": { "kind": "map_values", "field": "step_name",
                                  "map": { "open": "started" } } }),
                json!({ "seq": 3, "op": "change_field_type", "phase": "expand",
                        "target": { "entity": table, "field": "code" },
                        "args": { "field_type": "number",
                                  "conversion": { "from_type": "text" } } }),
            ],
        )
        .await
        .expect("applied");
        let changed: Vec<(Option<String>, Option<String>)> = sqlx::query_as(&format!(
            "SELECT code::float8::text, step_name FROM {table} ORDER BY id"
        ))
        .fetch_all(&state.base.db)
        .await
        .expect("rows");
        let row =
            |code: Option<&str>, stage: &str| (code.map(str::to_owned), Some(stage.to_owned()));
        assert_eq!(
            changed,
            [
                row(Some("7"), "started"),
                row(None, "started"),
                row(Some("5"), "closed")
            ]
        );

        // Somebody works on the first record before the undo.
        sqlx::query(&format!(
            "UPDATE {table} SET step_name = 'won', modified_at = now(), \
                    row_version = row_version + 1 WHERE id = $1"
        ))
        .bind(ids[0])
        .execute(&state.base.db)
        .await
        .expect("an edit");

        undo_now(&state, changeset, false, false)
            .await
            .expect("undone");
        let back: Vec<(Option<String>, Option<String>)> =
            sqlx::query_as(&format!("SELECT code, stage FROM {table} ORDER BY id"))
                .fetch_all(&state.base.db)
                .await
                .expect("rows");
        assert_eq!(
            back,
            [
                row(Some("007"), "won"),
                row(Some("abc"), "open"),
                row(Some("5"), "closed")
            ],
            "every value is back but the edited one"
        );
        let left: Vec<Uuid> = sqlx::query_scalar(
            "SELECT record_id FROM recovery_archive \
              WHERE changeset_id = $1 AND restored_at IS NULL",
        )
        .bind(changeset)
        .fetch_all(&state.base.db)
        .await
        .expect("what is left");
        assert_eq!(left, [ids[0]], "the edited value is listed");
        assert_eq!(text(&export(&state).await), text(&before));
    });
}

/// Every table with an owner layer holds configuration: a promotion carries
/// it, or it is named here with the reason it stays.
const PORTABLE: &[&str] = &[
    "app",
    "attribute_info",
    "calendar",
    "calendar_exception",
    "calendar_holiday",
    "calendar_holiday_rule",
    "calendar_season",
    "data_domain",
    "entity_info",
    "field_security_profile",
    "field_security_profile_field",
    "metadata_label",
    "metadata_object",
    "permission_set",
    "permission_set_entity_access",
    "permission_set_privilege",
    "privilege",
    "process_case_def",
    "relationship_info",
    "role",
    "role_bulk_field",
    "role_mm_entity_access",
    "role_mm_field_security_profile",
    "role_mm_privilege",
    "role_privilege_condition",
    "rule",
    "sidebar",
    "sql_query",
    "state_model",
    "state_transition",
    "view",
    "workflow_definition",
];

const STAYS: &[(&str, &str)] = &[
    (
        "entity_default_share",
        "names people and teams of one deployment",
    ),
    ("content_space", "content is written where it is read"),
    ("content_template", "content is written where it is read"),
];

// feature: A22
#[test]
fn every_configuration_table_travels_or_says_why_not() {
    attome_testkit::run_shared(async {
        let system = skip_if_no_db!(build_test_system().await);
        let tables: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT table_name::text FROM information_schema.columns \
              WHERE column_name = 'owner_layer' AND table_schema = current_schema() ORDER BY 1",
        )
        .fetch_all(&system.state().base.db)
        .await
        .expect("tables");
        assert!(tables.len() >= PORTABLE.len(), "{tables:?}");
        for table in &tables {
            let travels = PORTABLE.contains(&table.as_str());
            let stays = STAYS.iter().any(|(name, _)| name == table);
            assert!(
                travels != stays,
                "{table} has an owner layer: add it to the configuration export and PORTABLE, or \
                 to STAYS with the reason"
            );
        }
        for name in PORTABLE.iter().chain(STAYS.iter().map(|(name, _)| name)) {
            assert!(
                tables.iter().any(|t| t == name),
                "{name} has no owner layer"
            );
        }
    });
}
