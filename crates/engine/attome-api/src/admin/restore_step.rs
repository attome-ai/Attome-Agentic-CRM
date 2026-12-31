//! The undo's data step (`data_step` of kind `restore`): puts back the record
//! values an earlier changeset replaced on one entity.
//!
//! The values are that changeset's rows of the recovery archive: what a fill
//! step wrote over, what a type change could not convert or did not give back
//! unchanged, what a field delete took. The last operation's go back first. A
//! value edited since is left alone: its archive row stays unrestored, which
//! is how `GET …/changesets/undo/{changeset_id}` lists it.
//!
//! It runs as a `data_step_run` like the other data steps, inside the apply
//! that carries it, so the operations after it see the values in place. Taken
//! up again it repeats nothing: a restored row is marked.

use attome_core::recovery_archive::{self, ARCHIVE_ROW_COLUMNS, ArchiveRow};
use attome_core::{EngineState, quote_ident};
use attome_metadata::provision::field_change as fc;
use attome_types::AppError;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

/// Archive rows one batch reads.
const BATCH: i64 = 500;

/// Runs the restore of operation `op` on `entity`; what it could not put
/// back is in the run's `rows_nulled`.
pub(crate) async fn restore_from_changeset(
    state: &EngineState,
    actor: Uuid,
    op: (Uuid, i32),
    entity: &str,
    args: Option<&Value>,
) -> Result<(), AppError> {
    let source: Uuid = args
        .and_then(|a| a.get("changeset_id"))
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
        .ok_or_else(|| {
            AppError::Validation("data_step restore: changeset_id is a changeset's id".to_owned())
        })?;
    let db = &state.base.db_migrator;
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM data_step_run WHERE changeset_id = $1 AND op_seq = $2 AND kind = 'restore'",
    )
    .bind(op.0)
    .bind(op.1)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let run_id = match existing {
        Some(id) => id,
        None => {
            let mut tx = attome_db::tx::begin(db).await?;
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO data_step_run \
                   (source, entity_logicalname, kind, spec, created_by, changeset_id, op_seq) \
                 VALUES ('apply', $1, 'restore', $2, $3, $4, $5) RETURNING id",
            )
            .bind(entity)
            .bind(json!({ "kind": "restore", "changeset_id": source }))
            .bind(actor)
            .bind(op.0)
            .bind(op.1)
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            attome_audit::write_business_event_in_tx(
                &mut tx,
                &attome_audit::audit_service(state),
                attome_audit::BusinessEvent::new(
                    "data_step_run",
                    id,
                    attome_audit::AuditOperation::Create,
                    "entity.restore".to_owned(),
                    actor,
                )
                .comment(format!(
                    "values of {entity} that changeset {source} replaced"
                )),
            )
            .await?;
            attome_db::tx::commit(tx).await?;
            id
        }
    };
    crate::field_changes::run_field_run(state, run_id).await?;
    let status: Option<String> =
        sqlx::query_scalar("SELECT status FROM data_step_run WHERE id = $1")
            .bind(run_id)
            .fetch_optional(db)
            .await
            .map_err(AppError::internal)?;
    if status.as_deref() == Some("succeeded") {
        Ok(())
    } else {
        Err(AppError::Conflict(
            "restoring the replaced values was stopped or runs elsewhere; retry the apply",
        ))
    }
}

/// `RunDataStep` for a `restore` run.
pub(crate) async fn continue_restore(
    state: &EngineState,
    run: &fc::RunRow,
) -> Result<(), AppError> {
    let source: Uuid = run
        .spec
        .get("changeset_id")
        .and_then(Value::as_str)
        .and_then(|id| id.parse().ok())
        .ok_or_else(|| AppError::internal("restore run without a changeset"))?;
    let ring = recovery_archive::ring(state.base.config.as_ref())
        .ok_or(AppError::Conflict(recovery_archive::ARCHIVE_KEY_MISSING))?;
    let db = &state.base.db_migrator;
    // The last operation first, so each value goes back to what stood before
    // the operation that replaced it.
    let mut after: Option<(i32, Uuid)> = None;
    loop {
        if fc::run_stopped(db, run.id).await? {
            tracing::info!(run_id = %run.id, "restore: paused or cancelled; stopped between batches");
            return Ok(());
        }
        let mut tx = attome_db::tx::begin(db).await?;
        let rows: Vec<Kept> = sqlx::query_as(&format!(
            "SELECT {ARCHIVE_ROW_COLUMNS}, value_enc, new_digest FROM recovery_archive \
              WHERE changeset_id = $1 AND entity_logicalname = $2 \
                AND restored_at IS NULL AND expires_at > now() \
                AND ($3::int IS NULL OR op_seq < $3 OR (op_seq = $3 AND id > $4)) \
              ORDER BY op_seq DESC, id LIMIT $5"
        ))
        .bind(source)
        .bind(&run.entity_logicalname)
        .bind(after.map(|(seq, _)| seq))
        .bind(after.map(|(_, id)| id))
        .bind(BATCH)
        .fetch_all(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        let Some(last) = rows.last() else {
            break;
        };
        after = Some((last.row.op_seq.unwrap_or(0), last.row.id));
        let scanned = rows.len();
        // One operation at a time: two of them may have written one field.
        let mut groups: BTreeMap<(std::cmp::Reverse<i32>, Uuid), Vec<Kept>> = BTreeMap::new();
        for kept in rows {
            let key = (
                std::cmp::Reverse(kept.row.op_seq.unwrap_or(0)),
                kept.row.attribute_id,
            );
            groups.entry(key).or_default().push(kept);
        }
        let mut restored = 0;
        for group in groups.into_values() {
            restored += restore_group(&mut tx, ring, run, group.as_slice()).await?;
        }
        fc::advance_run(
            &mut tx,
            run.id,
            None,
            scanned as u64,
            restored,
            scanned as u64 - restored,
        )
        .await?;
        attome_db::tx::commit(tx).await?;
        if i64::try_from(scanned).unwrap_or(0) < BATCH {
            break;
        }
    }
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    fc::finish_run(&mut conn, run.id, None).await?;
    tracing::info!(run_id = %run.id, entity = %run.entity_logicalname, "restore: finished");
    Ok(())
}

/// One archived value.
#[derive(sqlx::FromRow)]
struct Kept {
    #[sqlx(flatten)]
    row: ArchiveRow,
    value_enc: Vec<u8>,
    new_digest: Option<String>,
}

/// Puts one field's values back where nothing was edited since.
async fn restore_group(
    tx: &mut attome_db::Tx<'_>,
    ring: &attome_config::KeyRing,
    run: &fc::RunRow,
    group: &[Kept],
) -> Result<u64, AppError> {
    let Some(first) = group.first() else {
        return Ok(0);
    };
    let entity = &run.entity_logicalname;
    // The field itself, or the one added again under its name.
    let field: Option<String> = sqlx::query_scalar(
        "SELECT a.logicalname FROM attribute_info a \
           JOIN entity_info e ON e.id = a.entity_ref \
          WHERE e.logicalname = $1 AND (a.id = $2 OR a.logicalname = $3) \
            AND (a.is_active IS NULL OR a.is_active = true) \
          ORDER BY (a.id = $2) DESC LIMIT 1",
    )
    .bind(entity)
    .bind(first.row.attribute_id)
    .bind(&first.row.field_logicalname)
    .fetch_optional(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let Some(field) = field else {
        return Ok(0);
    };
    let mut ids = Vec::with_capacity(group.len());
    let mut documents = Vec::with_capacity(group.len());
    let mut digests = Vec::with_capacity(group.len());
    let mut archived = Vec::with_capacity(group.len());
    for kept in group {
        let opened = recovery_archive::open(ring, &kept.row, &kept.value_enc)?;
        ids.push(kept.row.record_id);
        documents.push(json!({ field.as_str(): opened.value }));
        digests.push(kept.new_digest.clone());
        archived.push(kept.row.archived_at);
    }
    let deleted = first.row.reason == "field_deleted";
    // Identifiers from the metadata, quoted; values bound. The document
    // gives each value the column's own type.
    let done: Vec<Uuid> = sqlx::query_scalar(&format!(
        "UPDATE {table} AS t \
            SET {column} = (jsonb_populate_record(NULL::{table}, r.doc)).{column}, \
                modified_at = now(), row_version = t.row_version + 1 \
           FROM unnest($1::uuid[], $2::jsonb[], $3::text[], $4::timestamptz[]) \
                AS r(id, doc, digest, archived_at) \
          WHERE t.id = r.id AND CASE \
                WHEN r.digest IS NOT NULL THEN COALESCE(md5(t.{column}::text), '') = r.digest \
                WHEN $5 THEN t.{column} IS NULL \
                ELSE COALESCE(t.modified_at, t.created_at, '-infinity') <= r.archived_at END \
          RETURNING t.id",
        table = quote_ident(entity),
        column = quote_ident(&field),
    ))
    .bind(&ids)
    .bind(&documents)
    .bind(&digests)
    .bind(&archived)
    .bind(deleted)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let restored: Vec<Uuid> = group
        .iter()
        .filter(|kept| done.contains(&kept.row.record_id))
        .map(|kept| kept.row.id)
        .collect();
    sqlx::query(
        "UPDATE recovery_archive SET restored_at = now(), restored_by = $2 \
          WHERE id = ANY($1)",
    )
    .bind(&restored)
    .bind(run.created_by)
    .execute(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    Ok(restored.len() as u64)
}
