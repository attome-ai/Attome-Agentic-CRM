//! R1-T1: restriction requests.
//!
//! `POST …/restrict` resolves a pending `restriction`
//! request's scopes to the subject's live records (the same
//! `(entity, match_attribute)` scopes access and erasure take) and places one
//! `processing_restriction` row per record; the request is fulfilled and the
//! restriction is in force until `POST …/lift`. What "in force" means is
//! `attome_core::processing_restriction`'s module doc: AI, bulk export and
//! every message that needs a consent leave those records out, while people
//! who may read them still can.
//!
//! Every request gets its response deadline when it is recorded
//! (`dsr_admin::insert_request`, `processing_restriction::response_deadline`).

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent};
use attome_core::EngineState;
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::post,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::dsr_admin::DsrScope;
use crate::dsr_subject::{Reference, Rows, scoped_records};

/// `POST …/restrict`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct RestrictBody {
    pub scopes: Vec<DsrScope>,
}

/// How many records one scope restricted.
#[derive(Debug, Serialize, ToSchema)]
pub struct ScopeRestriction {
    pub entity_logicalname: String,
    pub records: i64,
}

/// A restriction placed or lifted.
#[derive(Debug, Serialize, ToSchema)]
pub struct RestrictionResult {
    /// The DSR request.
    pub id: Uuid,
    pub status: String,
    pub scopes: Vec<ScopeRestriction>,
}

/// Restricts the processing of a subject's records (R1-T1).
///
/// For a pending `restriction` request: every live record the scopes match
/// is left out of AI, bulk export and every message that needs a consent
/// (marketing, surveys, sales calls, order updates) until the restriction is
/// lifted. People who may read the records still can. The request is
/// fulfilled.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests/{id}/restrict",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The restriction request's id")),
    request_body = RestrictBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The records are restricted", body = RestrictionResult),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "No pending restriction request with this id", body = ErrorResponse),
        (status = 422, description = "No scopes, or a scope naming an unknown entity or attribute", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn restrict(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Json(body): Json<RestrictBody>,
) -> Result<Json<RestrictionResult>, AppError> {
    if body.scopes.is_empty() {
        return Err(AppError::Validation("scopes must not be empty".into()));
    }
    let subject: Option<String> = sqlx::query_scalar(
        "SELECT subject_reference FROM dsr_request \
          WHERE id = $1 AND request_type = 'restriction' AND status = 'pending' \
            AND is_deleted = false",
    )
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let subject = subject.ok_or(AppError::Conflict(
        "no pending restriction request with this id",
    ))?;

    let reference = Reference::new(&state, &subject);
    let matched = scoped_records(&state, &body.scopes, &reference, Rows::Live).await?;

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let mut scopes = Vec::with_capacity(matched.len());
    for (entity, ids) in &matched {
        let placed = sqlx::query(
            "INSERT INTO processing_restriction \
                 (entity_logicalname, record_id, dsr_request_id, placed_by) \
             SELECT $1, r, $2, $3 FROM unnest($4::uuid[]) AS r \
              WHERE NOT EXISTS (SELECT 1 FROM processing_restriction p \
                                 WHERE p.entity_logicalname = $1 AND p.record_id = r \
                                   AND p.lifted_at IS NULL)",
        )
        .bind(entity)
        .bind(id)
        .bind(ctx.user_id)
        .bind(ids)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?
        .rows_affected();
        scopes.push(ScopeRestriction {
            entity_logicalname: entity.clone(),
            records: i64::try_from(placed).unwrap_or(i64::MAX),
        });
    }
    let updated = sqlx::query(
        "UPDATE dsr_request SET status = 'fulfilled', fulfilled_at = NOW(), \
                row_version = row_version + 1, updated_at = NOW() \
          WHERE id = $1 AND status = 'pending'",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "no pending restriction request with this id",
        ));
    }
    let total: i64 = scopes.iter().map(|s| s.records).sum();
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Update,
            ctx.user_id,
            "dsr_request",
            Some(id),
        )
        .named("dsr_restriction_placed")
        .comment(format!("{total} record(s) restricted")),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(Json(RestrictionResult {
        id,
        status: "fulfilled".to_owned(),
        scopes,
    }))
}

/// Lifts a restriction (R1-T1).
///
/// Every record the restriction request restricted is processed normally
/// again. The request stays fulfilled; the lift is recorded on each
/// restriction and in the audit trail.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests/{id}/lift",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The restriction request's id")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The restriction is lifted", body = RestrictionResult),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No restriction request with this id", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn lift(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
) -> Result<Json<RestrictionResult>, AppError> {
    let status: Option<String> = sqlx::query_scalar(
        "SELECT status FROM dsr_request \
          WHERE id = $1 AND request_type = 'restriction' AND is_deleted = false",
    )
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let status = status.ok_or(AppError::NotFound)?;

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let lifted: Vec<(String, i64)> = sqlx::query_as(
        "WITH lifted AS ( \
             UPDATE processing_restriction SET lifted_at = NOW(), lifted_by = $2 \
              WHERE dsr_request_id = $1 AND lifted_at IS NULL \
              RETURNING entity_logicalname) \
         SELECT entity_logicalname, count(*) FROM lifted GROUP BY entity_logicalname",
    )
    .bind(id)
    .bind(ctx.user_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = lifted.iter().map(|(_, n)| n).sum();
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Update,
            ctx.user_id,
            "dsr_request",
            Some(id),
        )
        .named("dsr_restriction_lifted")
        .comment(format!("{total} record(s) no longer restricted")),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(Json(RestrictionResult {
        id,
        status,
        scopes: lifted
            .into_iter()
            .map(|(entity_logicalname, records)| ScopeRestriction {
                entity_logicalname,
                records,
            })
            .collect(),
    }))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/dsr/requests/{id}/restrict", post(restrict))
        .route("/api/v1/admin/dsr/requests/{id}/lift", post(lift))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(restrict, lift))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}
