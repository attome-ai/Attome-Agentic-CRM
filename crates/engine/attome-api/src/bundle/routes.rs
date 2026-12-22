//! A deployment's configuration as a whole, under `/api/v1/admin/metadata/…`:
//!
//! | route | does |
//! |---|---|
//! | `GET  …/export` | the live configuration as canonical `attome-bundle/v1` bytes |
//! | `GET  …/drift` | what changed here since the last applied changeset |
//! | `POST …/sync` | plan and apply the configuration `deployment.bundle_ref` names |
//!
//! Changing a deployment is the changeset engine's work (`crate::changeset`);
//! packages have their own routes ([`super::package_routes`]).

use attome_core::EngineState;
use attome_server::authz::{Admin, Authorized};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::State,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use super::canonical::canonical_json;
use super::export::export_bundle;
use super::model::Bundle;
use super::pull::SyncOutcome;

/// Most changes one drift report lists.
const MAX_DRIFT_CHANGES: i64 = 500;

/// Export the live metadata
///
/// `GET /api/v1/admin/metadata/export` — the live metadata as canonical
/// bundle bytes (byte-identical on a second call with no intervening change).
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/export",
    tag = "admin-metadata",
    responses(
        (status = 200, description = "Canonical attome-bundle/v1 JSON", body = Bundle),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn export(
    State(state): State<EngineState>,
    _ctx: Authorized<Admin>,
) -> Result<Response, AppError> {
    let bundle = export_bundle(&state.base.db_migrator).await?;
    let bytes = canonical_json(&bundle);
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        bytes,
    )
        .into_response())
}

/// The newest change applied to this deployment as a changeset.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
struct AppliedChangeset {
    apply_id: Uuid,
    #[serde(rename = "ref")]
    changeset_ref: String,
    finished_at: DateTime<Utc>,
}

/// One change an administrator made here.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
struct LocalChange {
    op: String,
    #[schema(value_type = Object)]
    target: serde_json::Value,
    /// Where it was made: `break_glass` for an emergency window.
    origin: String,
    recorded_at: DateTime<Utc>,
}

/// What changed here since the last applied changeset.
#[derive(Debug, Serialize, ToSchema)]
struct LocalDrift {
    /// Oldest first, at most 500.
    changes: Vec<LocalChange>,
    /// Nothing changed.
    clean: bool,
}

#[derive(Debug, Serialize, ToSchema)]
struct DriftReport {
    /// Null when no changeset was ever applied; then `drift` is null too.
    applied: Option<AppliedChangeset>,
    drift: Option<LocalDrift>,
}

/// Changes made here since the last apply
///
/// Names every configuration change an administrator made on this deployment after its last
/// applied changeset: on a production deployment, what an emergency window changed and nobody has
/// pulled back yet. Read-only. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/drift",
    tag = "admin-metadata",
    responses(
        (status = 200, description = "The last applied changeset and what changed since", body = DriftReport),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn drift(
    State(state): State<EngineState>,
    _ctx: Authorized<Admin>,
) -> Result<Json<DriftReport>, AppError> {
    let applied: Option<AppliedChangeset> = sqlx::query_as(
        "SELECT id AS apply_id, ref AS changeset_ref, finished_at FROM changeset_apply \
          WHERE status IN ('succeeded', 'adopted') AND layer <> 'platform' \
            AND finished_at IS NOT NULL \
          ORDER BY finished_at DESC LIMIT 1",
    )
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some(applied) = applied else {
        return Ok(Json(DriftReport {
            applied: None,
            drift: None,
        }));
    };
    let changes: Vec<LocalChange> = sqlx::query_as(
        "SELECT o.op, o.target, c.origin, o.recorded_at \
           FROM changeset_operation o JOIN changeset c ON c.id = o.changeset_ref \
          WHERE o.recorded_at > $1 ORDER BY o.recorded_at LIMIT $2",
    )
    .bind(applied.finished_at)
    .bind(MAX_DRIFT_CHANGES)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(Json(DriftReport {
        applied: Some(applied),
        drift: Some(LocalDrift {
            clean: changes.is_empty(),
            changes,
        }),
    }))
}

/// Pull the deployment's configuration
///
/// Fetches the signed configuration `deployment.bundle_ref` names, verifies it and plans what
/// differs here as a changeset. A development deployment applies it at once; a production one
/// keeps the plan for an administrator to apply with a backup, as any other change. Answers
/// `not_configured` when no source is set and `no_change` when nothing differs. Removals are never
/// planned. Administrators only.
#[utoipa::path(
    post,
    path = "/api/v1/admin/metadata/sync",
    tag = "admin-metadata",
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(attome_audit::security::ExemptReason::Delegated, Some("EngineJob::ApplyChangesets (changeset/apply.rs::Ctx::audit)"), "plans the deployment's configured source and queues it through the changeset apply; the job writes a per-entity audit event for every schema change it applies")))),
    responses(
        (status = 200, description = "What was planned or queued", body = SyncOutcome),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "The pulled artifact failed to verify or parse", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn sync(
    State(state): State<EngineState>,
    ctx: Authorized<Admin>,
) -> Result<Json<SyncOutcome>, AppError> {
    super::pull::sync(&state, Some(&ctx)).await.map(Json)
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/metadata/export", get(export))
        .route("/api/v1/admin/metadata/drift", get(drift))
        .route("/api/v1/admin/metadata/sync", post(sync))
        .merge(super::package_routes::routes())
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(export, drift, sync))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    let mut doc = <ApiDocFragment as utoipa::OpenApi>::openapi();
    doc.merge(super::package_routes::openapi_fragment());
    doc
}
