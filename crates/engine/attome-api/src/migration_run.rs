//! A24-T4: running a migration project's waves.
//!
//! `POST /api/v1/admin/migration-projects/{id}/waves` queues the next wave
//! (`migration_wave`, migration 0308): the first is a full load, each later
//! one a catch-up of what changed at the source since the previous wave
//! began, and `cut_over: true` marks the last. The durable job
//! ([`WAVE_JOB`], [`run_wave`]) then, for the project's model mapping
//! (A24-T3):
//!
//! 1. opens the source the integration system names
//!    (`migration_connect::NamedSource`);
//! 2. applies the metadata steps (`migration_waves::metadata_steps`) through
//!    the same primitives the admin routes use (entity create, field create,
//!    choice add), each skipped when already in place, recording into an
//!    automatic changeset;
//! 3. reads every mapped entity, dependencies first, a page at a time, and
//!    stages each page as an A23 import (`create_rows_import`) that upserts
//!    by the source's key attribute, so a catch-up updates what the full
//!    load created.
//!
//! The wave is `loaded` once every page is read; a wave that fails before
//! that has written no record. Its imports then validate and apply one
//! target entity after the other, and the links that had to wait are set
//! (`migration_links`). A record a wave creates keeps the source's owner,
//! creator and creation time (`import_apply`'s migration rows), and the
//! files are copied last (`migration_files`).
//!
//! A24-T5: each import a wave queues is recorded (`migration_wave_import`,
//! migration 0309). `GET .../waves/{wave_id}/compare` reports, per target
//! entity, the rows sent, refused, created and updated, how many created
//! records are still live, and for a sample of applied rows the fields whose
//! stored value differs from what the source sent. `POST
//! .../waves/{wave_id}/rollback` takes the newest wave back: each of its
//! imports is undone (records it created are deleted and records it updated
//! restored, unless they changed since) or, if not yet applying, cancelled.
//! Not yet: a dry run of a sample into a Develop workspace (no Develop
//! workspace exists to load into).

use attome_core::EngineState;
use attome_core::changeset::{Recording, RecordingMode, RequestContext};
use attome_document::import_routes::{Withdrawn, withdraw_import};
use attome_integration::connector::adapters::migration_connect::NamedSource;
use attome_integration::connector::adapters::migration_mapping::{MapAction, ModelMapping};
use attome_integration::connector::adapters::migration_source::SourceConnector;
use attome_integration::connector::adapters::migration_waves::{
    CREATED_AT, CREATED_BY, MetadataStep, OWNER, SOURCE_ID, Wave, created_of, import_mapping,
    import_row, key_attribute, load_order, metadata_steps, next_wave, owner_of,
};
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::{AppError, ErrorResponse, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use utoipa::ToSchema;
use uuid::Uuid;

/// The registered job that runs one wave.
pub const WAVE_JOB: &str = "migration_wave";
/// The most pages one entity is read to in one wave.
pub const MAX_PAGES: usize = 10_000;
/// The waves the list answers.
pub const MAX_WAVES_LISTED: i64 = 100;

/// The job's payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaveJob {
    pub wave_id: Uuid,
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct StartWaveBody {
    /// The integration system that is the source; the project's own when
    /// left out.
    #[serde(default)]
    system: Option<String>,
    /// The last wave, with the source frozen.
    #[serde(default)]
    cut_over: bool,
}

/// One wave.
#[derive(Serialize, ToSchema, sqlx::FromRow)]
pub(crate) struct WaveRow {
    id: Uuid,
    project_id: Uuid,
    system: String,
    /// `full`, `catch_up` or `cut_over`.
    kind: String,
    /// What changed after this was read; `null` for a full load.
    since: Option<DateTime<Utc>>,
    /// `queued`, `running`, `loaded`, `failed` or `rolled_back`.
    status: String,
    #[schema(value_type = Object)]
    counts: Value,
    /// Imports of the wave that have not finished: what was read is still
    /// being written.
    unfinished: i64,
    error: Option<String>,
    created_by: Uuid,
    created_at: DateTime<Utc>,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
}

const WAVE_COLUMNS: &str = "id, project_id, system, kind, since, status, counts, error, \
     created_by, created_at, started_at, finished_at, \
     (SELECT COUNT(*) FROM migration_wave_import w JOIN import_job j ON j.id = w.import_job_id \
       WHERE w.wave_id = migration_wave.id AND migration_wave.status <> 'rolled_back' \
         AND j.status NOT IN ('applied', 'failed', 'undone', 'cancelled')) AS unfinished";

fn kind_name(wave: Wave) -> &'static str {
    match wave {
        Wave::Full => "full",
        Wave::CatchUp { .. } => "catch_up",
        Wave::CutOver { .. } => "cut_over",
    }
}

/// The recording a wave's metadata writes go into: an automatic changeset
/// named for the wave, as an approved deferred change records.
fn wave_recording(state: &EngineState, actor: Uuid, wave_id: Uuid) -> Recording {
    let changesets = &state.base.config.metadata.changesets;
    Recording::for_request(RequestContext {
        header: None,
        actor: Some(actor),
        actor_label: format!("user:{actor}"),
        request_id: None,
        route: format!("MIGRATION WAVE {wave_id}"),
        mode: RecordingMode::Auto,
        auto_layer: changesets.auto_layer,
        break_glass: false,
    })
}

/// A source value as the text an import cell holds. Pure.
pub fn cell_text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().map(cell_text).collect::<Vec<_>>().join(";"),
        other => other.to_string(),
    }
}

/// An import file name for a page: letters, digits, `-` and `_` only. Pure.
pub fn page_file_name(source: &str, wave: Uuid, page: usize) -> String {
    let safe: String = source
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(80)
        .collect();
    format!(
        "migration-{safe}-{}-{page}.csv",
        &wave.simple().to_string()[..12]
    )
}

async fn entity_id(state: &EngineState, logicalname: &str) -> Result<Option<Uuid>, AppError> {
    sqlx::query_scalar(
        "SELECT id FROM entity_info WHERE logicalname = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(logicalname)
    .fetch_optional(&state.base.db_migrator)
    .await
    .map_err(AppError::internal)
}

/// The id and options of `entity`'s live attribute `name`.
async fn attribute(
    state: &EngineState,
    entity: Uuid,
    name: &str,
) -> Result<Option<(Uuid, Option<Value>)>, AppError> {
    sqlx::query_as(
        "SELECT id, options FROM attribute_info \
          WHERE entity_ref = $1 AND logicalname = $2 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(entity)
    .bind(name)
    .fetch_optional(&state.base.db_migrator)
    .await
    .map_err(AppError::internal)
}

/// Applies one metadata step, unless it is already in place. Answers
/// whether it changed anything.
async fn apply_step(
    state: &EngineState,
    actor: Uuid,
    recording: &Recording,
    step: &MetadataStep,
) -> Result<bool, AppError> {
    match step {
        MetadataStep::CreateEntity { logicalname, name } => {
            if entity_id(state, logicalname).await?.is_some() {
                return Ok(false);
            }
            let body: crate::admin::CreateEntityBody =
                serde_json::from_value(json!({ "logicalname": logicalname, "name": name }))
                    .map_err(AppError::internal)?;
            crate::admin::create_entity_core(state, actor, recording, body).await?;
            Ok(true)
        }
        MetadataStep::CreateAttribute {
            entity,
            logicalname,
            name,
            field_type,
            lookup_entity,
            options,
        } => {
            let entity_ref = entity_id(state, entity).await?.ok_or_else(|| {
                AppError::Validation(format!("no entity {entity} to add {logicalname} to"))
            })?;
            if attribute(state, entity_ref, logicalname).await?.is_some() {
                return Ok(false);
            }
            let lookup_ref = match lookup_entity {
                Some(target) => Some(entity_id(state, target).await?.ok_or_else(|| {
                    AppError::Validation(format!("no entity {target} for the lookup {logicalname}"))
                })?),
                None => None,
            };
            let body: crate::admin::CreateAttributeBody = serde_json::from_value(json!({
                "logicalname": logicalname,
                "name": name,
                "field_type": field_type,
                "lookup_entity_ref": lookup_ref,
                "options": options,
            }))
            .map_err(AppError::internal)?;
            crate::admin::do_create_attribute_recorded(
                state,
                entity_ref,
                actor,
                body,
                Some(recording),
            )
            .await?;
            Ok(true)
        }
        MetadataStep::AddChoice {
            entity,
            attribute: field,
            value,
        } => {
            let entity_ref = entity_id(state, entity)
                .await?
                .ok_or_else(|| AppError::Validation(format!("no entity {entity}")))?;
            let (attr_id, options) = attribute(state, entity_ref, field)
                .await?
                .ok_or_else(|| AppError::Validation(format!("no field {entity}.{field}")))?;
            let present = options
                .as_ref()
                .and_then(|o| o["choices"].as_array())
                .into_iter()
                .flatten()
                .any(|c| c.as_str().or_else(|| c["value"].as_str()) == Some(value.as_str()));
            if present {
                return Ok(false);
            }
            let result = crate::admin::run_structure_change(
                state,
                actor,
                entity_ref,
                attr_id,
                crate::admin::StructureAction::AddChoice,
                json!({ "value": value, "label": value }),
                recording,
            )
            .await?;
            if let Some(error) = result.error {
                return Err(AppError::Validation(format!(
                    "adding {value} to {entity}.{field} was refused: {error}"
                )));
            }
            Ok(true)
        }
    }
}

async fn set_status(
    state: &EngineState,
    wave_id: Uuid,
    status: &str,
    counts: &Value,
    error: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE migration_wave SET status = $2, counts = $3, error = $4, \
                finished_at = CASE WHEN $2 IN ('loaded', 'failed') THEN now() ELSE finished_at END \
          WHERE id = $1",
    )
    .bind(wave_id)
    .bind(status)
    .bind(counts)
    .bind(error)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Runs wave `wave_id` (the job's body). A failure marks the wave `failed`
/// with the reason and is returned to the queue.
pub async fn run_wave(state: &EngineState, wave_id: Uuid) -> Result<(), AppError> {
    run_wave_from(state, wave_id, None).await
}

/// [`run_wave`] reading from `source` (its kind and connector) instead of
/// the connection the wave's system names: for tests with an in-memory
/// source; the job always passes `None`.
pub async fn run_wave_with(
    state: &EngineState,
    wave_id: Uuid,
    kind: &str,
    connector: &mut dyn SourceConnector,
) -> Result<(), AppError> {
    run_wave_from(state, wave_id, Some((kind, connector))).await
}

async fn run_wave_from(
    state: &EngineState,
    wave_id: Uuid,
    source: Option<(&str, &mut dyn SourceConnector)>,
) -> Result<(), AppError> {
    // project_id, system, since, created_by, kind
    type Claimed = (Uuid, String, Option<DateTime<Utc>>, Uuid, String);
    let claimed: Option<Claimed> = sqlx::query_as(
        "UPDATE migration_wave SET status = 'running', started_at = now() \
          WHERE id = $1 AND status IN ('queued', 'running') \
          RETURNING project_id, system, since, created_by, kind",
    )
    .bind(wave_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some((project_id, system, since, actor, _kind)) = claimed else {
        // Already loaded or failed: nothing to do.
        return Ok(());
    };
    let mut counts = json!({ "metadata_steps": 0, "entities": 0, "rows": 0, "imports": 0 });
    let loaded = match source {
        Some((kind, connector)) => {
            load(
                state,
                wave_id,
                project_id,
                kind,
                connector,
                since,
                actor,
                &mut counts,
            )
            .await
        }
        None => match NamedSource::open(state, &system).await {
            Ok(named) => {
                let mut connector = named.connector();
                load(
                    state,
                    wave_id,
                    project_id,
                    named.kind.as_str(),
                    connector.as_mut(),
                    since,
                    actor,
                    &mut counts,
                )
                .await
            }
            Err(e) => Err(e),
        },
    };
    match loaded {
        Ok(()) => {
            set_status(state, wave_id, "loaded", &counts, None).await?;
            // Then its imports, their links and its files.
            crate::migration_files::queue(state, wave_id, 0, 0).await
        }
        Err(e) => {
            let reason = e.to_string();
            set_status(state, wave_id, "failed", &counts, Some(&reason)).await?;
            Err(e)
        }
    }
}

fn bump(counts: &mut Value, key: &str, by: u64) {
    let now = counts[key].as_u64().unwrap_or(0);
    counts[key] = json!(now + by);
}

#[allow(clippy::too_many_arguments)]
async fn load(
    state: &EngineState,
    wave_id: Uuid,
    project_id: Uuid,
    kind: &str,
    connector: &mut dyn SourceConnector,
    since: Option<DateTime<Utc>>,
    actor: Uuid,
    counts: &mut Value,
) -> Result<(), AppError> {
    let mapping: Value =
        sqlx::query_scalar("SELECT mapping FROM migration_model_mapping WHERE project_id = $1")
            .bind(project_id)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?
            .ok_or_else(|| AppError::Validation("the project has no model mapping".into()))?;
    let mapping: ModelMapping = serde_json::from_value(mapping).map_err(AppError::internal)?;

    // 1. The metadata.
    let recording = wave_recording(state, actor, wave_id);
    recording.preflight(&state.base.db_migrator).await?;
    let targets = crate::migration_model::targets(state);
    for step in metadata_steps(&mapping, &targets, kind) {
        if apply_step(state, actor, &recording, &step).await? {
            bump(counts, "metadata_steps", 1);
        }
    }

    // 2. The records, dependencies first, a page at a time.
    let key = key_attribute(kind);
    for name in load_order(&mapping) {
        let Some(entity) = mapping
            .entities
            .iter()
            .find(|e| e.source == name && e.action != MapAction::Skip)
        else {
            continue;
        };
        let import = serde_json::to_value(import_mapping(entity, &mapping, kind))
            .map_err(AppError::internal)?;
        let mut header = vec![
            SOURCE_ID.to_owned(),
            OWNER.to_owned(),
            CREATED_AT.to_owned(),
            CREATED_BY.to_owned(),
        ];
        header.extend(
            entity
                .attributes
                .iter()
                .filter(|a| a.action != MapAction::Skip)
                .map(|a| a.source.clone()),
        );
        bump(counts, "entities", 1);
        let mut cursor: Option<String> = None;
        for page_no in 0..MAX_PAGES {
            let page = connector
                .read_records(&entity.source, since, cursor.as_deref())
                .await?;
            if !page.records.is_empty() {
                let rows: Vec<Vec<String>> = page
                    .records
                    .iter()
                    .map(|r| {
                        let mut row = import_row(r, entity);
                        if let Some(owner) = owner_of(r, kind, &mapping.users) {
                            row.insert(OWNER.to_owned(), Value::String(owner));
                        }
                        let (created_at, created_by) = created_of(r, kind, &mapping.users);
                        if let Some(at) = created_at {
                            row.insert(CREATED_AT.to_owned(), Value::String(at));
                        }
                        if let Some(by) = created_by {
                            row.insert(CREATED_BY.to_owned(), Value::String(by));
                        }
                        header
                            .iter()
                            .map(|h| row.get(h).map(cell_text).unwrap_or_default())
                            .collect()
                    })
                    .collect();
                let job_id = attome_document::import_routes::create_rows_import(
                    state,
                    &entity.target,
                    &page_file_name(&entity.source, wave_id, page_no),
                    &header,
                    &rows,
                    import.clone(),
                    "upsert",
                    vec![key.clone()],
                    actor,
                )
                .await?;
                record_import(state, wave_id, job_id, &entity.target, counts).await?;
                bump(counts, "rows", rows.len() as u64);
                bump(counts, "imports", 1);
            }
            match page.next {
                Some(next) => cursor = Some(next),
                None => break,
            }
        }
    }
    Ok(())
}

/// Start a migration wave
///
/// Queues the project's next wave: a full load first, then catch-ups of
/// what changed at the source since the previous wave began; `cut_over`
/// marks the last. Refused while a wave is queued, running or still being
/// written, or while the model mapping has a problem. Administrators only.
/// Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/migration-projects/{id}/waves",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The migration project")),
    request_body = StartWaveBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, attome_audit::AuditOperation::Create)])))),
    responses(
        (status = 202, description = "The wave, queued", body = WaveRow),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such project, or no model mapping yet", body = ErrorResponse),
        (status = 409, description = "A wave is already queued, running or still being written", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn start_wave(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    Path(id): Path<Uuid>,
    Json(body): Json<StartWaveBody>,
) -> Result<(StatusCode, Json<WaveRow>), AppError> {
    let project = crate::migration::source_of(&state, id).await?;
    let system = crate::migration_model::system_of(body.system.as_deref(), project)?;
    if !crate::migration_model::problems_of(&state, id)
        .await?
        .is_empty()
    {
        return Err(AppError::Validation(
            "the model mapping cannot run yet: its `problems` name what to change".into(),
        ));
    }
    let wave_id = Uuid::now_v7();
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    // One wave at a time per project.
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, hashtext($2))")
        .bind(crate::ADVISORY_LOCK_NAMESPACE)
        .bind(format!("attome-api/migration-wave:{id}"))
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    // What an earlier wave read is written first, or it would later take the
    // place of what this one reads.
    let busy: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM migration_wave WHERE project_id = $1 AND status IN ('queued', 'running')) \
             OR EXISTS(SELECT 1 FROM migration_wave v \
                         JOIN migration_wave_import w ON w.wave_id = v.id \
                         JOIN import_job j ON j.id = w.import_job_id \
                        WHERE v.project_id = $1 AND v.status = 'loaded' \
                          AND j.status NOT IN ('applied', 'failed', 'undone', 'cancelled'))",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if !locked || busy {
        return Err(AppError::Conflict(
            "a wave of this project is already queued, running or being written",
        ));
    }
    let previous: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT started_at FROM migration_wave \
          WHERE project_id = $1 AND status = 'loaded' ORDER BY started_at DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .flatten();
    let wave = next_wave(previous, body.cut_over);
    let row: WaveRow = sqlx::query_as(&format!(
        "INSERT INTO migration_wave (id, project_id, system, kind, since, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING {WAVE_COLUMNS}"
    ))
    .bind(wave_id)
    .bind(id)
    .bind(&system)
    .bind(kind_name(wave))
    .bind(wave.since())
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_jobs::enqueue_in_tx_dedup(
        &mut tx,
        attome_core::jobs::EngineJob::Registered(attome_jobs::RegisteredJob {
            name: WAVE_JOB.to_owned(),
            version: 1,
            payload: serde_json::to_value(WaveJob { wave_id }).map_err(AppError::internal)?,
            next: None,
        }),
        &format!("attome-api/migration-wave:{wave_id}"),
    )
    .await
    .map_err(AppError::internal)?;
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Configuration,
            attome_audit::AuditOperation::Create,
            ctx.user_id,
            "migration_wave",
            Some(wave_id),
        )
        .named("migration_wave.start"),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok((StatusCode::ACCEPTED, Json(row)))
}

/// A project's waves
///
/// The project's waves, newest first (at most 100). Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/migration-projects/{id}/waves",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The migration project")),
    responses(
        (status = 200, description = "The waves", body = PaginatedResponse<WaveRow>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such project", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn list_waves(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(id): Path<Uuid>,
) -> Result<Json<PaginatedResponse<WaveRow>>, AppError> {
    crate::migration::source_of(&state, id).await?;
    let rows: Vec<WaveRow> = sqlx::query_as(&format!(
        "SELECT {WAVE_COLUMNS} FROM migration_wave WHERE project_id = $1 \
          ORDER BY created_at DESC LIMIT {MAX_WAVES_LISTED}"
    ))
    .bind(id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let total = rows.len() as i64;
    Ok(Json(PaginatedResponse::new(
        rows,
        total,
        1,
        MAX_WAVES_LISTED,
    )))
}

/// Records that `wave_id` queued import `job_id`, in load order. An import an
/// earlier wave wrote stays that wave's; one that a failed wave only staged
/// goes on with this one.
async fn record_import(
    state: &EngineState,
    wave_id: Uuid,
    job_id: Uuid,
    entity: &str,
    counts: &Value,
) -> Result<(), AppError> {
    let seq = counts.get("imports").and_then(Value::as_i64).unwrap_or(0) as i32;
    sqlx::query(
        "INSERT INTO migration_wave_import AS w (import_job_id, wave_id, entity, seq) \
         VALUES ($1, $2, $3, $4) \
         ON CONFLICT (import_job_id) DO UPDATE SET wave_id = EXCLUDED.wave_id, seq = EXCLUDED.seq \
          WHERE EXISTS (SELECT 1 FROM migration_wave v \
                         WHERE v.id = w.wave_id AND v.status = 'failed')",
    )
    .bind(job_id)
    .bind(wave_id)
    .bind(entity)
    .bind(seq)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

// ── A24-T5: compare and rollback ────────────────────────────────────────────

/// Applied rows compared value by value, per entity.
pub const COMPARE_SAMPLE: i64 = 5;
/// The imports with refused rows a comparison names, per entity.
pub const MAX_REFUSED_IMPORTS: i64 = 20;

/// A value as text for comparing what the source sent with what is stored:
/// trimmed, a list joined with `;`, a number in its shortest form. Pure.
pub fn comparable(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => {
            let t = s.trim();
            match t.parse::<f64>() {
                Ok(n) if n.is_finite() && !t.is_empty() => n.to_string(),
                _ => t.to_owned(),
            }
        }
        Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), |f| f.to_string()),
        Value::Bool(b) => b.to_string(),
        Value::Array(items) => items.iter().map(comparable).collect::<Vec<_>>().join(";"),
        Value::Object(_) => value.to_string(),
    }
}

/// Whether a stored value matches what was sent: equal as text, or a date
/// the store keeps as a timestamp starting with it. Pure.
pub fn same_value(sent: &Value, stored: &Value) -> bool {
    let (a, b) = (comparable(sent), comparable(stored));
    a == b || (a.len() == 10 && a.as_bytes().get(4) == Some(&b'-') && b.starts_with(&a))
}

/// The fields of `sent` (the mapped row) whose stored value differs, among
/// `fields`, sorted. Pure.
pub fn mismatched(sent: &Value, stored: &Value, fields: &[String]) -> Vec<String> {
    let mut out: Vec<String> = fields
        .iter()
        .filter_map(|f| {
            let s = sent.get(f)?;
            let st = stored.get(f).unwrap_or(&Value::Null);
            (!same_value(s, st)).then(|| f.clone())
        })
        .collect();
    out.sort();
    out
}

/// One applied row whose stored values were compared.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct SampleCompare {
    record_id: Uuid,
    /// Fields whose stored value differs from what the source sent (names only).
    mismatched: Vec<String>,
}

/// An import of a wave that refused rows or stopped; its own routes say which
/// rows and why.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub(crate) struct RefusedImport {
    id: Uuid,
    invalid: i64,
}

/// One target entity of a wave.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct EntityCompare {
    entity: String,
    /// Imports that have not finished; what follows still grows.
    unfinished: i64,
    /// Rows the source sent.
    sent: i64,
    /// Rows that were refused, or not written because their import stopped.
    invalid: i64,
    /// The imports they are in (at most 20).
    refused_in: Vec<RefusedImport>,
    created: i64,
    updated: i64,
    /// Created records still live.
    live: i64,
    samples: Vec<SampleCompare>,
}

#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct WaveCompare {
    wave_id: Uuid,
    status: String,
    entities: Vec<EntityCompare>,
}

/// What a rollback did.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct WaveRollback {
    wave_id: Uuid,
    status: String,
    /// Imports whose undo was queued.
    undone: u64,
    /// Imports cancelled before applying.
    cancelled: u64,
    /// Imports still applying, left alone; roll back again once they finish.
    busy: u64,
}

async fn wave_of(
    state: &EngineState,
    project: Uuid,
    wave: Uuid,
) -> Result<(String, DateTime<Utc>), AppError> {
    sqlx::query_as(
        "SELECT status, created_at FROM migration_wave WHERE id = $1 AND project_id = $2",
    )
    .bind(wave)
    .bind(project)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)
}

/// Compare a wave with its source
///
/// Per target entity: rows sent, refused (and the imports that refused
/// them), created and updated, created records still live, and for a sample
/// of applied rows the fields whose stored value differs from what the
/// source sent. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/migration-projects/{id}/waves/{wave_id}/compare",
    tag = "admin",
    params(
        ("id" = Uuid, Path, description = "The migration project"),
        ("wave_id" = Uuid, Path, description = "The wave"),
    ),
    responses(
        (status = 200, description = "The comparison", body = WaveCompare),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such project or wave", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn compare_wave(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((id, wave_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<WaveCompare>, AppError> {
    crate::migration::source_of(&state, id).await?;
    let (status, _) = wave_of(&state, id, wave_id).await?;
    let groups: Vec<(String, Vec<Uuid>, i64)> = sqlx::query_as(
        "SELECT w.entity, array_agg(w.import_job_id ORDER BY w.seq), \
                COUNT(*) FILTER (WHERE j.status NOT IN ('applied', 'failed', 'undone', 'cancelled')) \
           FROM migration_wave_import w JOIN import_job j ON j.id = w.import_job_id \
          WHERE w.wave_id = $1 GROUP BY w.entity ORDER BY min(w.seq)",
    )
    .bind(wave_id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut entities = Vec::with_capacity(groups.len());
    for (entity, jobs, unfinished) in groups {
        let (sent, invalid): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COUNT(*) FILTER (WHERE s.status = 'invalid' \
                      OR (j.status = 'failed' AND s.status <> 'applied')) \
               FROM import_stage s JOIN import_job j ON j.id = s.job_id \
              WHERE s.job_id = ANY($1)",
        )
        .bind(&jobs)
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        let refused_in: Vec<RefusedImport> = sqlx::query_as(
            "SELECT s.job_id AS id, COUNT(*) AS invalid \
               FROM import_stage s JOIN import_job j ON j.id = s.job_id \
              WHERE s.job_id = ANY($1) AND (s.status = 'invalid' \
                    OR (j.status = 'failed' AND s.status <> 'applied')) \
              GROUP BY s.job_id ORDER BY s.job_id LIMIT $2",
        )
        .bind(&jobs)
        .bind(MAX_REFUSED_IMPORTS)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        let (created, updated): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*) FILTER (WHERE action = 'created'), \
                    COUNT(*) FILTER (WHERE action = 'updated') \
               FROM import_row WHERE job_id = ANY($1)",
        )
        .bind(&jobs)
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        let Ok((_, table, attrs, _)) =
            attome_records::entity_crud::resolve_entity_from_db(&state.base.db, &entity).await
        else {
            // The entity is gone: nothing of it is live.
            entities.push(EntityCompare {
                entity,
                unfinished,
                sent,
                invalid,
                refused_in,
                created,
                updated,
                live: 0,
                samples: Vec::new(),
            });
            continue;
        };
        let live: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM {quoted} t \
              WHERE t.is_active = true AND t.id IN \
                    (SELECT record_id FROM import_row WHERE job_id = ANY($1) AND action = 'created')",
            quoted = attome_core::quote_ident(&table)
        ))
        .bind(&jobs)
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        // Plain values only: a lookup is stored resolved, not as sent.
        let fields: Vec<String> = attrs
            .iter()
            .filter(|a| a.field_type() != attome_core::FieldType::Lookup)
            .map(|a| a.logicalname.clone())
            .collect();
        let rows: Vec<(Uuid, Value, Value)> = sqlx::query_as(&format!(
            "SELECT s.record_id, s.mapped, to_jsonb(t) FROM import_stage s \
               JOIN {quoted} t ON t.id = s.record_id \
              WHERE s.job_id = ANY($1) AND s.status = 'applied' AND s.mapped IS NOT NULL \
              ORDER BY s.job_id, s.row_no LIMIT $2",
            quoted = attome_core::quote_ident(&table)
        ))
        .bind(&jobs)
        .bind(COMPARE_SAMPLE)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        let samples = rows
            .into_iter()
            .map(|(record_id, sent, stored)| SampleCompare {
                record_id,
                mismatched: mismatched(&sent, &stored, &fields),
            })
            .collect();
        entities.push(EntityCompare {
            entity,
            unfinished,
            sent,
            invalid,
            refused_in,
            created,
            updated,
            live,
            samples,
        });
    }
    Ok(Json(WaveCompare {
        wave_id,
        status,
        entities,
    }))
}

/// Roll back a migration wave
///
/// Takes back the project's newest wave: each of its imports is undone
/// (records it created are deleted and records it updated restored, unless
/// they changed since) or, if not yet applying, cancelled. An import still
/// applying is left alone and counted as busy; roll back again once it
/// finishes. Refused while a wave is queued or running, and for any but the
/// newest wave. Administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/migration-projects/{id}/waves/{wave_id}/rollback",
    tag = "admin",
    params(
        ("id" = Uuid, Path, description = "The migration project"),
        ("wave_id" = Uuid, Path, description = "The wave"),
    ),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 202, description = "The rollback, queued", body = WaveRollback),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such project or wave", body = ErrorResponse),
        (status = 409, description = "A wave is queued or running, or a later wave exists", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn rollback_wave(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    Path((id, wave_id)): Path<(Uuid, Uuid)>,
) -> Result<(StatusCode, Json<WaveRollback>), AppError> {
    crate::migration::source_of(&state, id).await?;
    let (status, created_at) = wave_of(&state, id, wave_id).await?;
    if !matches!(status.as_str(), "loaded" | "failed" | "rolled_back") {
        return Err(AppError::Conflict(
            "only a loaded or failed wave can be rolled back",
        ));
    }
    // A failed wave wrote no record, so nothing of it stands in the way.
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM migration_wave \
                        WHERE project_id = $1 AND id <> $2 \
                          AND (status IN ('queued', 'running') \
                               OR (created_at > $3 AND status NOT IN ('rolled_back', 'failed'))))",
    )
    .bind(id)
    .bind(wave_id)
    .bind(created_at)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if blocked {
        return Err(AppError::Conflict(
            "a wave is queued or running, or a later wave must be rolled back first",
        ));
    }
    // Children first: the reverse of the load order.
    let jobs: Vec<Uuid> = sqlx::query_scalar(
        "SELECT import_job_id FROM migration_wave_import WHERE wave_id = $1 ORDER BY seq DESC",
    )
    .bind(wave_id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let (mut undone, mut cancelled, mut busy) = (0u64, 0u64, 0u64);
    for job in jobs {
        match withdraw_import(&state, job, ctx.user_id).await? {
            Withdrawn::UndoQueued => undone += 1,
            Withdrawn::Cancelled => cancelled += 1,
            Withdrawn::Busy => busy += 1,
            Withdrawn::Nothing => {}
        }
    }
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let status: String = sqlx::query_scalar(
        "UPDATE migration_wave SET status = 'rolled_back', \
                counts = jsonb_set(counts, '{rollback}', $2) \
          WHERE id = $1 RETURNING status",
    )
    .bind(wave_id)
    .bind(json!({ "undone": undone, "cancelled": cancelled, "busy": busy }))
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Configuration,
            attome_audit::AuditOperation::Update,
            ctx.user_id,
            "migration_wave",
            Some(wave_id),
        )
        .named("migration_wave.rollback"),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok((
        StatusCode::ACCEPTED,
        Json(WaveRollback {
            wave_id,
            status,
            undone,
            cancelled,
            busy,
        }),
    ))
}

pub(crate) fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/migration-projects/{id}/waves",
            post(start_wave).get(list_waves),
        )
        .route(
            "/api/v1/admin/migration-projects/{id}/waves/{wave_id}/compare",
            get(compare_wave),
        )
        .route(
            "/api/v1/admin/migration-projects/{id}/waves/{wave_id}/rollback",
            post(rollback_wave),
        )
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(start_wave, list_waves, compare_wave, rollback_wave),
    components(schemas(WaveCompare, EntityCompare, RefusedImport, SampleCompare, WaveRollback))
)]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waves_cells_and_file_names() {
        assert_eq!(cell_text(&json!(null)), "");
        assert_eq!(cell_text(&json!("a")), "a");
        assert_eq!(cell_text(&json!(3.5)), "3.5");
        assert_eq!(cell_text(&json!(true)), "true");
        assert_eq!(cell_text(&json!(["won", "lost"])), "won;lost");
        let name = page_file_name("res.partner", Uuid::nil(), 2);
        assert_eq!(name, "migration-res_partner-000000000000-2.csv");
    }

    #[test]
    fn compare_rollback_values_match_as_the_store_keeps_them() {
        assert!(same_value(&json!("10"), &json!(10.0)));
        assert!(same_value(&json!(" Acme "), &json!("Acme")));
        assert!(same_value(&json!("شركة النور"), &json!("شركة النور")));
        assert!(same_value(
            &json!("2026-01-05"),
            &json!("2026-01-05T00:00:00+00:00")
        ));
        assert!(same_value(&json!(["won", "lost"]), &json!(["won", "lost"])));
        assert!(same_value(&json!(""), &Value::Null));
        assert!(!same_value(&json!("Acme"), &json!("Acme Ltd")));
        assert!(!same_value(&json!("10"), &json!(11)));
    }

    #[test]
    fn compare_rollback_names_only_the_fields_that_differ() {
        let sent = json!({ "name": "Acme", "city": "Riyadh", "employees": "40", "owner_ref": "x" });
        let stored = json!({ "name": "Acme", "city": "Jeddah", "employees": 40, "owner_ref": "y" });
        let fields = vec!["employees".to_owned(), "city".to_owned(), "name".to_owned()];
        // `owner_ref` is not compared (a lookup), and a field not sent is skipped.
        assert_eq!(mismatched(&sent, &stored, &fields), vec!["city".to_owned()]);
        assert!(mismatched(&json!({}), &stored, &fields).is_empty());
    }
}
