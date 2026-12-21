//! The wait every test that counts on one chainer pass needs first.

#![allow(
    clippy::expect_used,
    reason = "test helper: a failed setup step should panic with its message"
)]

use std::time::{Duration, Instant};

use uuid::Uuid;

/// Waits until one chainer pass can take every ingest row `org` has now. A
/// pass leaves rows at or above the oldest transaction still open anywhere on
/// the cluster (the xmin watermark) and rows at or after the start of the
/// oldest open writer (the id horizon), and other tests hold theirs open.
/// The watermark never goes back; the horizon goes back only if a
/// transaction already open takes its first transaction id, so the next
/// pass takes them unless another test's transaction does that meanwhile.
pub async fn wait_resolved(db: &sqlx::PgPool, org: Uuid) {
    let started = Instant::now();
    loop {
        // The chainer's two bounds: the xmin watermark, and the id horizon
        // (the start of the oldest other transaction holding a transaction
        // id; five seconds back while a session it cannot see is connected).
        let resolved: bool = sqlx::query_scalar(
            "WITH horizon AS (
                 SELECT floor(extract(epoch FROM LEAST(
                     (SELECT min(xact_start) FROM pg_stat_activity
                       WHERE datname = current_database()
                         AND backend_xid IS NOT NULL
                         AND pid <> pg_backend_pid()),
                     (SELECT clock_timestamp() - interval '5 seconds'
                       WHERE EXISTS (SELECT 1 FROM pg_stat_activity
                                      WHERE datname = current_database()
                                        AND query = '<insufficient privilege>'))
                 )) * 1000) AS ms
             )
             SELECT COALESCE(bool_and(
                        (xact_id IS NULL OR xact_id::text::bigint
                             < pg_snapshot_xmin(pg_current_snapshot())::text::bigint)
                        AND (h.ms IS NULL
                             OR floor(extract(epoch FROM uuid_extract_timestamp(i.id)) * 1000)
                                < h.ms)), true)
               FROM audit_ingest i, horizon h WHERE i.organization_ref = $1",
        )
        .bind(org)
        .fetch_one(db)
        .await
        .expect("read the watermark");
        if resolved {
            return;
        }
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "the ingest rows of {org} were never resolved: a transaction has been open for a minute"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}
