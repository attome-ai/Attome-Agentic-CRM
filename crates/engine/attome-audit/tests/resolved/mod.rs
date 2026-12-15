//! The wait every test that counts on one chainer pass needs first.

#![allow(
    clippy::expect_used,
    reason = "test helper: a failed setup step should panic with its message"
)]

use std::time::{Duration, Instant};

use uuid::Uuid;

/// Waits until one chainer pass can take every ingest row `org` has now. A
/// pass leaves rows at or above the oldest transaction still open anywhere on
/// the cluster (the xmin watermark), and other tests hold theirs open. The
/// watermark never goes back, so once this returns the next pass takes them.
pub async fn wait_resolved(db: &sqlx::PgPool, org: Uuid) {
    let started = Instant::now();
    loop {
        let resolved: bool = sqlx::query_scalar(
            "SELECT COALESCE(bool_and(xact_id IS NULL OR xact_id::text::bigint \
                             < pg_snapshot_xmin(pg_current_snapshot())::text::bigint), true) \
               FROM audit_ingest WHERE organization_ref = $1",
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
