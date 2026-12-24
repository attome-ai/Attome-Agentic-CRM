//! A migration wave's imports in order, and the links their rows could not
//! make yet.
//!
//! A wave queues every page it reads as an import that stops once its rows
//! are staged. [`advance`] lets them go on one target entity after the
//! other, in load order, so that a row's link finds the record it points to.
//! What no order solves (an account's parent account, two entities that point
//! to each other) comes in without the link, and [`fill`] sets it once every
//! import has finished. A link to a record the source did not send stays
//! empty.
//!
//! Setting a link is part of the import: it starts no flow, and the import's
//! undo still takes the record back.

use std::collections::HashMap;
use std::sync::Arc;

use attome_core::{EngineState, quote_ident};
use attome_document::import_jobs::{self, Phase, PhaseJob};
use attome_records::import_validate::ImportMapping;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use serde_json::{Map, Value};
use uuid::Uuid;

/// How many rows one run of [`fill`] looks at.
pub const ROWS_PER_RUN: i64 = 500;

/// Seconds until the next look at imports that are being worked on.
const SOON: i64 = 10;
/// Seconds until the next look at imports that wait for a person or an hour.
const LATER: i64 = 60;

/// Lets the wave's next imports go on. Answers in how many seconds to look
/// again, or `None` when all of them have finished.
pub async fn advance(state: &EngineState, wave_id: Uuid) -> Result<Option<i64>, AppError> {
    let open: Vec<(Uuid, String)> = sqlx::query_as(
        "WITH open AS ( \
            SELECT w.entity, w.seq, j.id, j.status \
              FROM migration_wave_import w JOIN import_job j ON j.id = w.import_job_id \
             WHERE w.wave_id = $1 \
               AND j.status NOT IN ('applied', 'failed', 'undone', 'cancelled')) \
         SELECT id, status FROM open \
          WHERE entity = (SELECT entity FROM open ORDER BY seq LIMIT 1) ORDER BY seq",
    )
    .bind(wave_id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    for (id, _) in open.iter().filter(|(_, status)| status == "staged") {
        // Once: nothing is queued while the import already waits for it.
        import_jobs::enqueue(&state.base.db, Phase::Validate, &PhaseJob::whole(*id)).await?;
    }
    let waits = |status: &str| matches!(status, "validated" | "awaiting_approval");
    Ok(if open.is_empty() {
        None
    } else if open.iter().all(|(_, status)| waits(status)) {
        Some(LATER)
    } else {
        Some(SOON)
    })
}

/// A row that came in with a link left empty.
#[derive(sqlx::FromRow)]
struct OpenRow {
    job_id: Uuid,
    row_no: i32,
    entity: String,
    record_id: Uuid,
    raw: Value,
    left_empty: Value,
    mapping: Value,
}

/// The records each link's text names, by target table, key field and text.
type Found = HashMap<(String, String, String), Option<Uuid>>;

/// The one live record of `table` whose `key` is `text`.
async fn record_of(
    state: &EngineState,
    found: &mut Found,
    table: &str,
    key: &str,
    text: &str,
) -> Result<Option<Uuid>, AppError> {
    let place = (table.to_owned(), key.to_owned(), text.to_owned());
    if let Some(known) = found.get(&place) {
        return Ok(*known);
    }
    let ids: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT id FROM {} WHERE {} = $1 AND is_active = TRUE LIMIT 2",
        quote_ident(table),
        quote_ident(key)
    ))
    .bind(text)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let one = match ids.as_slice() {
        [id] => Some(*id),
        _ => None,
    };
    found.insert(place, one);
    Ok(one)
}

/// The links of `row` that can be set now: field name to record id.
async fn links_of(
    state: &EngineState,
    found: &mut Found,
    row: &OpenRow,
) -> Result<Map<String, Value>, AppError> {
    let mapping: ImportMapping =
        serde_json::from_value(row.mapping.clone()).map_err(AppError::internal)?;
    let registry = Arc::clone(&state.entities.load());
    let mut links = Map::new();
    for field in row.left_empty.as_array().into_iter().flatten() {
        let Some(field) = field.as_str() else {
            continue;
        };
        let text = mapping
            .source_of(field)
            .and_then(|column| row.raw.get(column))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty());
        let key = mapping
            .lookups
            .get(field)
            .and_then(|rule| rule.field.as_deref());
        let table = registry
            .get(&row.entity)
            .and_then(|entity| entity.attrs.iter().find(|a| a.logicalname == field))
            .and_then(|attr| attr.lookup_entity_ref)
            .and_then(|id| registry.get_by_id(id))
            .map(|target| target.logicalname.clone());
        let (Some(text), Some(key), Some(table)) = (text, key, table) else {
            continue;
        };
        if let Some(id) = record_of(state, found, &table, key, text).await? {
            links.insert(field.to_owned(), Value::String(id.to_string()));
        }
    }
    Ok(links)
}

/// The record's version, and `links` without those it holds by now.
async fn still_empty(
    state: &EngineState,
    row: &OpenRow,
    links: Map<String, Value>,
) -> Result<Option<(i64, Map<String, Value>)>, AppError> {
    let current: Option<(i64, Value)> = sqlx::query_as(&format!(
        "SELECT row_version, to_jsonb(t) FROM {} t WHERE id = $1 AND is_active = TRUE",
        quote_ident(&row.entity)
    ))
    .bind(row.record_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(current.map(|(version, record)| {
        let empty = links
            .into_iter()
            .filter(|(field, _)| record.get(field).is_none_or(Value::is_null))
            .collect();
        (version, empty)
    }))
}

/// Carries the import's ledger over a write that belongs to it, from version
/// `before` to `after`: its undo still finds the record as the import left it.
/// Nothing happens when somebody changed the record since the import.
pub(crate) async fn written(
    state: &EngineState,
    record_id: Uuid,
    before: i64,
    after: i64,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE import_row SET after_row_version = $3 \
          WHERE record_id = $1 AND after_row_version = $2",
    )
    .bind(record_id)
    .bind(before)
    .bind(after)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Sets the links the next rows of the wave's finished imports were left
/// without. Answers whether to come back: more rows wait, or a record was
/// being changed. Every row is looked at once.
pub async fn fill(
    state: &EngineState,
    ctx: &SecurityContext,
    wave_id: Uuid,
) -> Result<bool, AppError> {
    let rows: Vec<OpenRow> = sqlx::query_as(
        "SELECT s.job_id, s.row_no, w.entity, s.record_id, s.raw, \
                s.error->'left_empty' AS left_empty, j.mapping \
           FROM migration_wave_import w \
           JOIN import_job j ON j.id = w.import_job_id \
           JOIN import_stage s ON s.job_id = w.import_job_id \
          WHERE w.wave_id = $1 AND s.status = 'applied' AND s.record_id IS NOT NULL \
            AND jsonb_array_length(COALESCE(s.error->'left_empty', '[]'::jsonb)) > 0 \
            AND NOT s.error ? 'links_set' \
          ORDER BY w.seq, s.row_no LIMIT $2",
    )
    .bind(wave_id)
    .bind(ROWS_PER_RUN)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut more = i64::try_from(rows.len()).unwrap_or(i64::MAX) == ROWS_PER_RUN;
    let mut found = Found::new();
    for row in &rows {
        let links = links_of(state, &mut found, row).await?;
        let mut set = Map::new();
        if !links.is_empty()
            && ctx_may_update(ctx, &row.entity)
            && let Some((version, empty)) = still_empty(state, row, links).await?
            && !empty.is_empty()
        {
            let write = attome_records::entity_crud::update_record_for(
                state,
                ctx,
                ctx.user_id,
                &row.entity,
                row.record_id,
                version,
                Value::Object(empty.clone()),
            );
            match attome_core::quiet_scope::quiet(write).await {
                Ok(record) => {
                    written(state, row.record_id, version, record.row_version()).await?;
                    set = empty;
                }
                // Somebody changed the record meanwhile: the next run tries again.
                Err(AppError::VersionConflict) => {
                    more = true;
                    continue;
                }
                Err(error) => {
                    tracing::warn!(entity = %row.entity, record_id = %row.record_id, %error, "migration links: a link was refused");
                }
            }
        }
        // What was set joins what the row wrote, so that an undo of an
        // update restores it too.
        sqlx::query(
            "UPDATE import_stage \
                SET mapped = COALESCE(mapped, '{}'::jsonb) || $3::jsonb, \
                    error = error || jsonb_build_object('links_set', true) \
              WHERE job_id = $1 AND row_no = $2",
        )
        .bind(row.job_id)
        .bind(row.row_no)
        .bind(Value::Object(set))
        .execute(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    }
    Ok(more)
}

fn ctx_may_update(ctx: &SecurityContext, entity: &str) -> bool {
    use attome_security::SecurityContextExt;
    ctx.require(entity, "update").is_ok()
}
