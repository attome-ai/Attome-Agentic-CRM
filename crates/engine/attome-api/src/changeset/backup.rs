//! The backup a production apply names (`backup_ref`).
//!
//! `POST /api/v1/admin/metadata/backups` asks the server for a backup; the
//! worker runs `pg_dump`, reads the archive back and records its size and
//! SHA-256 in `deployment_backup`. A deployment backed up by other means
//! (pgBackRest, the database host) records that backup with a `label`; the
//! server cannot check it, and the row's `source` says so.
//!
//! [`require`] is the apply's check: on the production profile the named row
//! exists, is `ready`, began within [`MAX_AGE_HOURS`], and began after the
//! last configuration change that did not run under the same backup, so
//! restoring it never loses an earlier change.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::EngineState;
use attome_core::jobs::EngineJob;
use attome_db::DbPool;
use attome_security::MetadataRollout;
use attome_server::authz::{Authorized, Privilege};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// How old a backup may be when an apply names it.
pub const MAX_AGE_HOURS: i32 = 24;
const MAX_LABEL_CHARS: usize = 500;

/// `backup_ref_required`: the production profile applies only against a
/// backup it can look up.
pub const BACKUP_REF_REQUIRED: &str = "backup_ref_required: on the production profile an apply \
     must name the backup taken before it (backup_ref, from POST /api/v1/admin/metadata/backups)";
/// `backup_ref_invalid`: the named backup does not protect this apply.
pub const BACKUP_REF_INVALID: &str = "backup_ref_invalid";

/// One backup made or recorded before a configuration change.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct DeploymentBackup {
    pub id: Uuid,
    /// `server` (made and checked by this deployment) or `external` (made by
    /// other means and named by `label`; the server did not check it).
    pub source: String,
    /// `requested`, `running`, `ready` or `failed`.
    pub status: String,
    pub label: Option<String>,
    /// The archive's file name in the backup folder.
    pub archive: Option<String>,
    pub size_bytes: Option<i64>,
    pub sha256: Option<String>,
    /// When the backup began; it holds everything written before this.
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    pub error_message: Option<String>,
    pub created_at: DateTime<Utc>,
}

const COLUMNS: &str = "id, source, status, label, archive, size_bytes, sha256, started_at, \
     finished_at, error_message, created_at";

/// `POST /api/v1/admin/metadata/backups`.
#[derive(Debug, Default, Deserialize, ToSchema)]
pub struct RequestBackupBody {
    /// Record a backup made by other means under this name instead of making
    /// one here (pgBackRest, the database host's snapshot).
    #[serde(default)]
    pub external_label: Option<String>,
}

pub async fn get_backup(db: &DbPool, id: Uuid) -> Result<Option<DeploymentBackup>, AppError> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM deployment_backup WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)
}

/// `requested -> running`; `false` when another worker has it or it ended.
pub async fn mark_running(db: &DbPool, id: Uuid) -> Result<bool, AppError> {
    let moved = sqlx::query(
        "UPDATE deployment_backup SET status = 'running', started_at = now() \
         WHERE id = $1 AND status = 'requested'",
    )
    .bind(id)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(moved.rows_affected() == 1)
}

pub async fn mark_ready(
    db: &DbPool,
    id: Uuid,
    archive: &str,
    size_bytes: i64,
    sha256: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE deployment_backup SET status = 'ready', archive = $2, size_bytes = $3, \
             sha256 = $4, finished_at = now() \
         WHERE id = $1 AND status = 'running'",
    )
    .bind(id)
    .bind(archive)
    .bind(size_bytes)
    .bind(sha256)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

pub async fn mark_failed(db: &DbPool, id: Uuid, error: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE deployment_backup SET status = 'failed', error_message = $2, finished_at = now() \
         WHERE id = $1 AND status = 'running'",
    )
    .bind(id)
    .bind(error)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

fn invalid(why: &str) -> AppError {
    AppError::Validation(format!("{BACKUP_REF_INVALID}: {why}"))
}

/// The apply's backup check (see the module docs). `reference` is the
/// request's `backup_ref`; off the production profile nothing is required.
pub async fn require(
    db: &DbPool,
    production: bool,
    reference: Option<&str>,
) -> Result<(), AppError> {
    if !production {
        return Ok(());
    }
    let Some(reference) = reference.map(str::trim).filter(|r| !r.is_empty()) else {
        return Err(AppError::Validation(BACKUP_REF_REQUIRED.into()));
    };
    let id: Uuid = reference
        .parse()
        .map_err(|_| invalid("backup_ref is not a backup's id"))?;
    let backup = get_backup(db, id)
        .await?
        .ok_or_else(|| invalid("no such backup"))?;
    let (true, Some(started_at)) = (backup.status == "ready", backup.started_at) else {
        return Err(invalid(&format!("the backup is {}", backup.status)));
    };
    let (recent, changed_since): (bool, bool) = sqlx::query_as(
        "SELECT $1 > now() - make_interval(hours => $2), \
                EXISTS (SELECT 1 FROM changeset_apply \
                         WHERE finished_at >= $1 AND status = 'succeeded' \
                           AND backup_ref IS DISTINCT FROM $3)",
    )
    .bind(started_at)
    .bind(MAX_AGE_HOURS)
    .bind(id.to_string())
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    if !recent {
        return Err(invalid(&format!(
            "the backup is older than {MAX_AGE_HOURS} hours; take a new one"
        )));
    }
    if changed_since {
        return Err(invalid(
            "the configuration changed after the backup was taken; take a new one",
        ));
    }
    Ok(())
}

/// Request a backup
///
/// Asks the worker for a database backup to name in a changeset apply, or
/// records one made by other means. Needs the metadata rollout privilege.
/// Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/metadata/backups",
    operation_id = "request_deployment_backup",
    tag = "admin-changesets",
    request_body = RequestBackupBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Create)])))),
    responses(
        (status = 202, description = "Requested (poll it until `ready`), or recorded", body = DeploymentBackup),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks system.admin and metadata.rollout", body = ErrorResponse),
        (status = 422, description = "A bad external_label", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn request_backup(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<MetadataRollout>>,
    Json(body): Json<RequestBackupBody>,
) -> Result<(StatusCode, Json<DeploymentBackup>), AppError> {
    let label = body.external_label.as_deref().map(str::trim);
    if label.is_some_and(|l| l.is_empty() || l.chars().count() > MAX_LABEL_CHARS) {
        return Err(AppError::Validation(format!(
            "external_label: between 1 and {MAX_LABEL_CHARS} characters"
        )));
    }
    let id = Uuid::now_v7();
    let mut stx = SecurityTx::begin(
        &state,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Create,
            ctx.user_id,
            "deployment_backup",
            Some(id),
        )
        .named(if label.is_some() {
            "deployment.backup_recorded"
        } else {
            "deployment.backup_requested"
        }),
    )
    .await?;
    let backup: DeploymentBackup = sqlx::query_as(&format!(
        "INSERT INTO deployment_backup (id, source, status, label, started_at, finished_at, requested_by) \
         VALUES ($1, CASE WHEN $2::text IS NULL THEN 'server' ELSE 'external' END, \
                 CASE WHEN $2::text IS NULL THEN 'requested' ELSE 'ready' END, $2, \
                 CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, \
                 CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, $3) \
         RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(label)
    .bind(ctx.user_id)
    .fetch_one(&mut **stx.tx())
    .await
    .map_err(AppError::internal)?;
    if label.is_none() {
        attome_jobs::enqueue_in_tx_dedup(
            stx.tx(),
            EngineJob::BackUpDatabase { backup_id: id },
            &format!("deployment-backup:{id}"),
        )
        .await
        .map_err(AppError::internal)?;
    }
    stx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(backup)))
}

/// One backup
///
/// A backup's progress and what was checked. Needs the metadata rollout
/// privilege.
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/backups/{id}",
    operation_id = "get_deployment_backup",
    tag = "admin-changesets",
    params(("id" = Uuid, Path, description = "Backup id")),
    responses(
        (status = 200, description = "The backup", body = DeploymentBackup),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks system.admin and metadata.rollout", body = ErrorResponse),
        (status = 404, description = "No such backup", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn read_backup(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<MetadataRollout>>,
    Path(id): Path<Uuid>,
) -> Result<Json<DeploymentBackup>, AppError> {
    get_backup(&state.base.db, id)
        .await?
        .map(Json)
        .ok_or(AppError::NotFound)
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/metadata/backups", post(request_backup))
        .route("/api/v1/admin/metadata/backups/{id}", get(read_backup))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(request_backup, read_backup))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}
