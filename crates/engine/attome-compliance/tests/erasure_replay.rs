//! AB3-T6: erasure survives a recovery. A restored database is as old as its
//! backup, so an erasure made after the backup is back in it: the record's
//! audit key is live again. The erasure ledger lives in the object store, not
//! in the backup set, and boot replays it (`erasure_replay::replay`, called
//! from `boot.rs` before the server listens). This proves the replay:
//!
//! - an entry whose key the restored database still holds live is applied
//!   again, and the key is destroyed;
//! - an entry the database already erased is left alone;
//! - a live key with no ledger entry is not touched;
//! - a purge empties the record again, which the backup brought back in use;
//! - the files of an earlier copy an erasure took away are deleted again;
//! - a second replay finds nothing to do.
//!
//! Runs against attome-testkit's migrated throwaway database (`DATABASE_URL`)
//! and Redis (`TEST_REDIS_HOST`/`TEST_REDIS_PORT`); the ledger is a local
//! storage folder made for the test, so no S3 is needed. Without
//! `DATABASE_URL` the test prints SKIP.
//!
//! Run: `cargo test -p attome-compliance --test erasure_replay -- --test-threads=1`

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_audit::erasure_ledger::{self, ErasureKind, LedgerEntry};
use attome_compliance::erasure_replay::{ReplayReport, replay};
use attome_config::AppConfig;
use attome_core::EngineState;
use attome_server::AppState;
use uuid::Uuid;

fn test_config(ledger_dir: &str) -> AppConfig {
    let json = serde_json::json!({
        "app": {
            "port": 0, "server_host": "127.0.0.1", "frontend_host": "localhost",
            "frontend_port": 4200, "max_body_size_bytes": 1048576, "request_timeout_secs": 5
        },
        "database": {
            "host": "localhost", "port": 5555, "dbname": "unused_overridden_by_env",
            "user": "unused", "password": "unused", "schema": "attome_dev",
            "connection_number": 3, "timeout": 5.0
        },
        "cache": {
            "host": std::env::var("TEST_REDIS_HOST").unwrap_or_else(|_| "localhost".into()),
            "port": std::env::var("TEST_REDIS_PORT").ok().and_then(|p| p.parse::<u16>().ok()).unwrap_or(6379),
            "password": "", "db": 0, "connection_pool_size": 2, "timeout": 2000,
            "metadata_registry_enabled": false
        },
        "storage": {
            "backend": "local",
            "local": {
                "path": ledger_dir,
                "url_signing_key": "erasure-replay-test-only-signing-key-0123456789"
            }
        },
        "auth": {
            "jwt_secret": "test-only-throwaway-secret-do-not-use-in-prod",
            "jwt_issuer": "attome-test", "jwt_expiry_hours": 1,
            "oauth_google_client_id": "", "oauth_google_client_secret": ""
        },
        "rate_limit": { "anonymous_rpm": 1000, "authenticated_rpm": 1000 },
        "observability": {
            "metrics_port": 0, "log_sampling_rate": 1.0, "trace_sampling_rate": 1.0,
            "enable_distributed_tracing": false
        },
        "email": {
            "smtp_host": "localhost", "smtp_port": 1025, "smtp_user": "", "smtp_password": "",
            "smtp_from_address": "test@test.local", "smtp_from_name": "test",
            "smtp_use_tls": false, "queue_poll_seconds": 30, "max_retries": 1, "batch_size": 1
        },
        "google_ai": { "api_key": "" },
        "s2s": { "enabled": false },
        "security": { "bootstrap_admin_email": null }
    });
    serde_json::from_value(json).expect("test config deserializes into AppConfig")
}

async fn test_state(ledger_dir: &str) -> Option<EngineState> {
    let url = attome_testkit::migrated_db_url()?;
    let mut config = test_config(ledger_dir);
    attome_testkit::point_config_at(&mut config, &url);
    let db = attome_db::create_pool(&config)
        .await
        .expect("connect DATABASE_URL");
    let redis = attome_cache::create_redis_pool(&config)
        .await
        .expect("connect redis");
    let coordination = attome_cache::create_role_redis_pool(
        &config,
        attome_cache::CacheRole::Coordination,
        &redis,
    )
    .await
    .expect("connect coordination redis");
    let storage = attome_storage::create_storage_client(&config)
        .await
        .expect("local storage client");
    let base = AppState::new(
        config,
        db.clone(),
        db.clone(),
        db,
        redis,
        coordination,
        storage,
    );
    Some(EngineState::new(base))
}

/// A key row as the restored database has it: live (`wrapped_dek` set) or
/// already destroyed (`NULL`).
async fn seed_key(db: &attome_db::DbPool, live: bool) -> Uuid {
    let record_id = Uuid::now_v7();
    let wrapped: Option<Vec<u8>> = live.then(|| vec![7u8; 32]);
    sqlx::query(
        "INSERT INTO audit_erasure_key (record_id, wrapped_dek, destroyed_at) \
         VALUES ($1, $2, CASE WHEN $3 THEN NULL ELSE now() END)",
    )
    .bind(record_id)
    .bind(wrapped)
    .bind(live)
    .execute(db)
    .await
    .expect("insert audit_erasure_key");
    record_id
}

async fn key_is_live(db: &attome_db::DbPool, record_id: Uuid) -> bool {
    let wrapped: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT wrapped_dek FROM audit_erasure_key WHERE record_id = $1")
            .bind(record_id)
            .fetch_one(db)
            .await
            .expect("read audit_erasure_key");
    wrapped.is_some()
}

#[tokio::test]
async fn an_erasure_after_the_recovery_point_is_applied_again() {
    let dir = std::env::temp_dir().join(format!("attome-erasure-replay-{}", Uuid::now_v7()));
    let Some(state) = test_state(&dir.to_string_lossy()).await else {
        eprintln!("SKIP: set DATABASE_URL (and TEST_REDIS_HOST/TEST_REDIS_PORT) to run");
        return;
    };
    let db = state.base.db.clone();
    let entity = attome_testkit::unique_logicalname("erasure_replay");

    // Erased after the backup: the restored copy has the key live again.
    let after_point = seed_key(&db, true).await;
    // Erased before the backup: the restored copy already has it destroyed.
    let before_point = seed_key(&db, false).await;
    // Never erased: no ledger entry, the key must stay.
    let untouched = seed_key(&db, true).await;
    for record_id in [after_point, before_point] {
        erasure_ledger::record(
            &state.base.storage,
            &LedgerEntry {
                kind: ErasureKind::Erasure,
                entity: entity.clone(),
                record_id,
            },
        )
        .await
        .expect("write ledger entry");
    }

    let report = replay(&state).await.expect("replay the ledger");
    assert_eq!(
        report,
        ReplayReport {
            entries: 2,
            replayed: 1,
            keys_destroyed: 1
        }
    );
    assert!(
        !key_is_live(&db, after_point).await,
        "the erasure made after the recovery point is applied again"
    );
    assert!(!key_is_live(&db, before_point).await);
    assert!(
        key_is_live(&db, untouched).await,
        "a record the ledger does not name is left alone"
    );

    let again = replay(&state).await.expect("replay again");
    assert_eq!(
        again,
        ReplayReport {
            entries: 2,
            replayed: 0,
            keys_destroyed: 0
        },
        "a second boot finds nothing to apply"
    );

    let _ = tokio::fs::remove_dir_all(&dir).await;
}

/// A purge the backup undid: the record is in use again, with what it held.
/// The replay empties it once more and takes it off every list.
#[tokio::test]
async fn a_purge_after_the_recovery_point_empties_the_record_again() {
    let dir = std::env::temp_dir().join(format!("attome-purge-replay-{}", Uuid::now_v7()));
    let Some(state) = test_state(&dir.to_string_lossy()).await else {
        eprintln!("SKIP: set DATABASE_URL (and TEST_REDIS_HOST/TEST_REDIS_PORT) to run");
        return;
    };
    let db = state.base.db.clone();
    let entity = attome_testkit::unique_logicalname("purge_replay");
    let entity_id =
        attome_metadata::provision::ensure_entity(&db, &entity, "Purge replay", None, false)
            .await
            .expect("ensure_entity");
    attome_metadata::provision::ensure_attribute(
        &db, entity_id, "ssn", "SSN", "text", false, true, false, false, None, None,
    )
    .await
    .expect("ensure_attribute");
    let registry = attome_core::build_registry(&db).await.expect("registry");
    state.entities.swap(registry);

    let purged = seed_key(&db, true).await;
    let kept = seed_key(&db, true).await;
    for record_id in [purged, kept] {
        sqlx::query(&format!(
            "INSERT INTO \"{entity}\" (id, ssn, is_active) VALUES ($1, 'secret-ssn', true)"
        ))
        .bind(record_id)
        .execute(&db)
        .await
        .expect("a record of the restored copy");
    }
    erasure_ledger::record(
        &state.base.storage,
        &LedgerEntry {
            kind: ErasureKind::Purge,
            entity: entity.clone(),
            record_id: purged,
        },
    )
    .await
    .expect("write ledger entry");

    let report = replay(&state).await.expect("replay the ledger");
    assert_eq!(
        report,
        ReplayReport {
            entries: 1,
            replayed: 1,
            keys_destroyed: 1
        }
    );
    let rows: Vec<(Uuid, Option<String>, bool)> = sqlx::query_as(&format!(
        "SELECT id, ssn, is_active FROM \"{entity}\" ORDER BY id"
    ))
    .fetch_all(&db)
    .await
    .expect("both records");
    assert_eq!(
        rows,
        [
            (purged, None, false),
            (kept, Some("secret-ssn".to_owned()), true)
        ],
        "only the purged record is emptied and leaves the lists"
    );

    let _ = tokio::fs::remove_dir_all(&dir).await;
}

/// An erasure took away the copy made for the person's earlier request, and
/// the backup brought its file and the request's evidence back. The copy
/// somebody else asked for stays.
#[tokio::test]
async fn a_copy_an_erasure_took_away_is_deleted_again() {
    let dir = std::env::temp_dir().join(format!("attome-copy-replay-{}", Uuid::now_v7()));
    let Some(state) = test_state(&dir.to_string_lossy()).await else {
        eprintln!("SKIP: set DATABASE_URL (and TEST_REDIS_HOST/TEST_REDIS_PORT) to run");
        return;
    };
    let db = state.base.db.clone();
    let storage = &state.base.storage;
    let mut stored = Vec::new();
    for subject in ["erased@example.com", "stays@example.com"] {
        let id = Uuid::now_v7();
        let key = format!("dsr-exports/access/{id}/contact.ndjson");
        attome_storage::mirror::write_object(storage, &key, b"{}".to_vec())
            .await
            .expect("the file of the copy");
        let evidence = serde_json::json!([{
            "entity_logicalname": "contact", "object_key": key, "checksum": "ab", "exported_rows": 1
        }]);
        sqlx::query(
            "INSERT INTO dsr_request (id, subject_reference, request_type, status, requested_by, \
                                      fulfilled_at, evidence_ref) \
             VALUES ($1, $2, 'access', 'fulfilled', $1, NOW(), $3)",
        )
        .bind(id)
        .bind(subject)
        .bind(evidence.to_string())
        .execute(&db)
        .await
        .expect("an answered request");
        stored.push((id, key));
    }
    let [(erased, gone), (_, stays)] = &stored[..] else {
        unreachable!("two requests")
    };
    erasure_ledger::record(
        storage,
        &LedgerEntry {
            kind: ErasureKind::Purge,
            entity: "dsr_copy".to_owned(),
            record_id: *erased,
        },
    )
    .await
    .expect("write ledger entry");

    let report = replay(&state).await.expect("replay the ledger");
    assert_eq!((report.entries, report.replayed), (1, 1));
    assert!(
        attome_storage::mirror::read_object(storage, gone)
            .await
            .is_err()
    );
    assert!(
        attome_storage::mirror::read_object(storage, stays)
            .await
            .is_ok()
    );
    let evidence: String = sqlx::query_scalar("SELECT evidence_ref FROM dsr_request WHERE id = $1")
        .bind(erased)
        .fetch_one(&db)
        .await
        .expect("the request stays");
    assert!(!evidence.contains("object_key") && evidence.contains("exported_rows"));

    let again = replay(&state).await.expect("replay again");
    assert_eq!((again.entries, again.replayed), (1, 0));

    let _ = tokio::fs::remove_dir_all(&dir).await;
}
