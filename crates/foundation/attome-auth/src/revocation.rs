//! Redis `jti` denylist (Plan 1.6a) — the mechanism that makes `logout` and an
//! admin-initiated session revoke actually take effect mid-life, instead of a
//! stolen/compromised token staying valid until it naturally expires.
//!
//! Key shape: `auth:denylist:{jti}`, `{crate}:{purpose}:{id}` per guidelines §5.
//! Self-expiring by design (`EX <ttl>`) — bounded growth, no cleanup job needed.
//!
//! **Pool (BAU-9 / OD-1, D-625).** Every caller passes the **coordination**
//! pool (`AppState.redis_coordination` / `XrmState.base.redis_coordination`),
//! never the general cache pool. The mechanism is fail-closed on a store
//! *error*, but it cannot be fail-closed on *absence*: no entry reads as "not
//! revoked". The cache role is the one an operator may give an eviction policy
//! or issue `FLUSHDB` against (Dragonfly without `cache_mode` has no
//! eviction today, which is why the defect was latent), and an eviction there
//! would silently un-revoke every token minted in the last access-token
//! lifetime. D-625 amends D-161, which had reaffirmed the cache placement
//! without weighing absence. The three sites — logout write
//! (`crates/server/src/auth/session.rs`), admin revoke write
//! (`crates/xrm/xrm-security/src/admin/sessions.rs`) and authn read
//! (`crates/base/attome-server/src/middleware/auth.rs`) — move together.
//! The epoch cache deliberately stays on the cache pool: a miss there re-reads
//! Postgres, so absence is safe.
//!
//! **Without Redis (Z4-T5).** On the in-process store (`cache.backend =
//! memory`) a restart would forget every entry and un-revoke the tokens they
//! name, so the denylist lives in Postgres instead (`auth_jti_denylist`,
//! migration 0114), still failing closed on any database error.
//! [`RevocationStore::choose`] picks: Redis when the coordination store is
//! Redis, Postgres otherwise. The three sites above choose the same way.

use std::time::Duration;

use attome_cache::Store;
use attome_db::DbPool;
use attome_types::AppError;
use uuid::Uuid;

/// Z4-T5: where the denylist lives.
#[derive(Debug, Clone, Copy)]
pub enum RevocationStore<'a> {
    /// The coordination store (Redis in a cluster).
    Store(&'a Store),
    /// Postgres, for a deployment without Redis.
    Postgres(&'a DbPool),
}

impl<'a> RevocationStore<'a> {
    /// Redis when `coordination` is Redis; Postgres on the in-process
    /// store, whose entries a restart would forget.
    pub fn choose(coordination: &'a Store, db: &'a DbPool) -> Self {
        match coordination {
            Store::Redis(_) => Self::Store(coordination),
            Store::Memory(_) => Self::Postgres(db),
        }
    }
}

/// Tight bound so a Redis blip can't hang an authenticated request (guidelines §10).
const CHECK_TIMEOUT: Duration = attome_cache::timeouts::REQUEST_PATH;

/// The same bound for the Postgres store. The read shares the request's own
/// connection pool, and under load the wait for a connection alone passes the
/// Redis bound; the request needs that database to be answered anyway.
const POSTGRES_CHECK_TIMEOUT: Duration = Duration::from_secs(5);

/// What an `Overloaded` answer from a session check names in the log.
pub(crate) const SESSION_CHECK: &str = "session_check";

fn key(jti: Uuid) -> String {
    format!("auth:denylist:{jti}")
}

/// Denylists `jti` for `ttl_secs` — pass the token's actual remaining lifetime
/// (`exp - now`) when the caller holds the token (logout), or the max
/// access-token TTL when it doesn't (admin revoke by `jti` alone): any token
/// with that `jti` was issued at most `ttl_secs` ago, so it cannot outlive a
/// denylist entry with that TTL. A non-positive `ttl_secs` means the token is
/// already expired on its own — nothing to denylist.
pub async fn revoke(store: RevocationStore<'_>, jti: Uuid, ttl_secs: i64) -> Result<(), AppError> {
    if ttl_secs <= 0 {
        return Ok(());
    }
    match store {
        RevocationStore::Store(store) => {
            store
                .set(&key(jti), "1", Some(Duration::from_secs(ttl_secs as u64)))
                .await
        }
        RevocationStore::Postgres(db) => sqlx::query(
            "INSERT INTO auth_jti_denylist (jti, expires_at) \
             VALUES ($1, now() + make_interval(secs => $2::float8)) \
             ON CONFLICT (jti) DO UPDATE \
             SET expires_at = GREATEST(auth_jti_denylist.expires_at, EXCLUDED.expires_at)",
        )
        .bind(jti)
        .bind(ttl_secs)
        .execute(db)
        .await
        .map(|_| ())
        .map_err(AppError::internal),
    }
}

/// Fail-closed revocation check: `Ok(())` only when the store answered that
/// `jti` is not revoked. A revoked token is `Unauthorized`. A store error or
/// timeout also refuses the request, since a network blip must never let a
/// possibly-revoked token through, but as `Overloaded` (503): the server does
/// not know whether the session ended, and a 401 would send a signed-in person
/// to the sign-in page every time the store was slow.
///
/// `store` MUST be the coordination store — the one `revoke` writes to and the
/// one no eviction policy is pointed at; see this module's doc. A miss on the
/// cache pool after an eviction would read as "not revoked". (The in-process
/// store has no eviction, so Solo is safe by construction.)
pub async fn check(store: RevocationStore<'_>, jti: Uuid) -> Result<(), AppError> {
    let revoked = match store {
        RevocationStore::Store(store) => {
            match tokio::time::timeout(CHECK_TIMEOUT, store.get(&key(jti))).await {
                Ok(Ok(entry)) => entry.is_some(),
                Ok(Err(e)) => {
                    tracing::warn!("auth denylist read failed, failing closed: {e}");
                    return Err(AppError::Overloaded(SESSION_CHECK));
                }
                Err(_) => {
                    tracing::warn!("auth denylist read timed out, failing closed");
                    return Err(AppError::Overloaded(SESSION_CHECK));
                }
            }
        }
        RevocationStore::Postgres(db) => {
            let read = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM auth_jti_denylist WHERE jti = $1 AND expires_at > now())",
            )
            .bind(jti)
            .fetch_one(db);
            match tokio::time::timeout(POSTGRES_CHECK_TIMEOUT, read).await {
                Ok(Ok(revoked)) => revoked,
                Ok(Err(e)) => {
                    tracing::warn!("auth denylist read (postgres) failed, failing closed: {e}");
                    return Err(AppError::Overloaded(SESSION_CHECK));
                }
                Err(_) => {
                    tracing::warn!("auth denylist read (postgres) timed out, failing closed");
                    return Err(AppError::Overloaded(SESSION_CHECK));
                }
            }
        }
    };
    if revoked {
        return Err(AppError::Unauthorized);
    }
    Ok(())
}

/// [`check`] as a yes or no: anything but a clear "not revoked" is `true`.
pub async fn is_revoked(store: RevocationStore<'_>, jti: Uuid) -> bool {
    check(store, jti).await.is_err()
}

/// Z4-T5: deletes up to `max_rows` denylist entries whose token expired
/// more than `retention_secs` ago; for the auth token prune job.
pub async fn prune_expired(
    db: &DbPool,
    retention_secs: i64,
    max_rows: i64,
) -> Result<u64, AppError> {
    sqlx::query(
        "DELETE FROM auth_jti_denylist WHERE jti IN (
             SELECT jti FROM auth_jti_denylist
             WHERE expires_at < NOW() - make_interval(secs => $1::float8)
             LIMIT $2)",
    )
    .bind(retention_secs)
    .bind(max_rows)
    .execute(db)
    .await
    .map(|done| done.rows_affected())
    .map_err(AppError::internal)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A client built but never connected — sufficient for `revoke`'s
    /// non-positive-ttl path below, which returns before issuing any Redis
    /// command at all.
    fn unconnected_pool() -> Store {
        use fred::prelude::*;
        let config = RedisConfig::from_url("redis://127.0.0.1:1/0").unwrap();
        Store::Redis(Builder::from_config(config).build_pool(1).unwrap())
    }

    #[tokio::test]
    async fn the_in_process_store_denylists_and_reads_back() {
        let store = Store::memory();
        let jti = Uuid::now_v7();
        assert!(!is_revoked(RevocationStore::Store(&store), jti).await);
        revoke(RevocationStore::Store(&store), jti, 60)
            .await
            .unwrap();
        assert!(is_revoked(RevocationStore::Store(&store), jti).await);
    }

    #[tokio::test]
    async fn revoke_is_a_no_op_when_ttl_is_zero_or_negative_without_touching_redis() {
        let redis = unconnected_pool();
        assert!(
            revoke(RevocationStore::Store(&redis), Uuid::now_v7(), 0)
                .await
                .is_ok()
        );
        assert!(
            revoke(RevocationStore::Store(&redis), Uuid::now_v7(), -1)
                .await
                .is_ok()
        );
    }

    #[test]
    fn key_is_namespaced_per_guidelines_crate_purpose_id_shape() {
        let jti = Uuid::now_v7();
        assert_eq!(key(jti), format!("auth:denylist:{jti}"));
    }

    /// `is_revoked`'s actual fail-closed branch had no test at all before
    /// this — only `revoke`'s no-op-below-zero-ttl short-circuit above ever
    /// touched `unconnected_pool`, which never issues a Redis command in the
    /// first place. This deliberately reuses the same never-connected pool
    /// for `is_revoked` instead, whose read path always issues a real `GET`:
    /// with nothing listening on `127.0.0.1:1`, that call either fails fast
    /// (connection refused) or is caught by `is_revoked`'s own 300ms
    /// `CHECK_TIMEOUT` — either way it exercises the real fail-closed branch,
    /// the one D-027/guidelines §5 rely on to keep a Redis outage from ever
    /// letting a possibly-revoked token through, and needs no live Redis to
    /// run (it works precisely because there is none reachable).
    #[tokio::test]
    async fn is_revoked_fails_closed_when_redis_is_unreachable() {
        let redis = unconnected_pool();
        assert!(is_revoked(RevocationStore::Store(&redis), Uuid::now_v7()).await);
    }

    /// Not knowing is not the same as knowing the session ended: the request is
    /// refused either way, but only a revoked token answers 401.
    #[tokio::test]
    async fn an_unreachable_store_is_busy_and_a_revoked_token_is_signed_out() {
        let down = unconnected_pool();
        assert!(matches!(
            check(RevocationStore::Store(&down), Uuid::now_v7()).await,
            Err(AppError::Overloaded(_))
        ));

        let store = Store::memory();
        let jti = Uuid::now_v7();
        assert!(check(RevocationStore::Store(&store), jti).await.is_ok());
        revoke(RevocationStore::Store(&store), jti, 60)
            .await
            .unwrap();
        assert!(matches!(
            check(RevocationStore::Store(&store), jti).await,
            Err(AppError::Unauthorized)
        ));
    }
}
