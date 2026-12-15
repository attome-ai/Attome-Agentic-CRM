//! N18-T5: how a signed-in customer's chat learns who they are. The portal
//! page asks for a short-lived, single-use code with its own session and gives
//! it to the chat, which sends it with the next message. The code says who the
//! customer is; it opens no session and reads nothing by itself.

use attome_audit::security::{MandatoryCategory, x_audit};
use attome_audit::{AuditCategory, AuditOperation, AuditOutcome};
use attome_core::EngineState;
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::post,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::json;
use utoipa::ToSchema;

use super::{authenticate, budget, event, portal_for, write};

/// Codes one account may ask for per minute.
const CODES_RPM: i32 = 10;

/// A code that signs this customer in to the chat assistant.
#[derive(Serialize, ToSchema)]
pub struct AssistantCode {
    /// Send it as `customer_code` with the next web chat message. Works once.
    pub code: String,
    pub expires_at: DateTime<Utc>,
}

impl std::fmt::Debug for AssistantCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AssistantCode").finish_non_exhaustive()
    }
}

/// Create a chat sign-in code
///
/// A single-use code, valid for two minutes, that tells the chat assistant which signed-in customer
/// it is talking to, so it can act with that customer's own permissions. Audited.
#[utoipa::path(
    post,
    operation_id = "portal_assistant_code",
    path = "/{keyword}/api/v1/assistant/code",
    tag = "auth",
    params(("keyword" = String, Path, description = "Web portal keyword")),
    extensions(("x-audit" = json!(x_audit(&[(AuditCategory::Credential, AuditOperation::Create)])))),
    responses(
        (status = 200, description = "The code and when it expires", body = AssistantCode),
        (status = 401, description = "No valid portal session", body = ErrorResponse),
        (status = 403, description = "MFA enrollment required first, or cross-site request", body = ErrorResponse),
        (status = 404, description = "No such portal", body = ErrorResponse),
        (status = 429, description = "Too many codes requested", body = ErrorResponse),
    ),
)]
async fn create_code(
    State(state): State<EngineState>,
    Path(keyword): Path<String>,
    headers: HeaderMap,
) -> Result<Json<AssistantCode>, AppError> {
    let portal = portal_for(&state, &keyword).await?;
    let principal = authenticate(&state, &portal, &headers, false).await?;
    budget(
        &state,
        format!(
            "attome-portal:rl:assistant-code:{}:{}",
            portal.id, principal.user_id
        ),
        CODES_RPM,
    )
    .await?;
    let ring = state.base.pepper_ring();
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let (code, expires_at) = crate::assistant::issue_code(&mut tx, &ring, &principal).await?;
    write(
        &state,
        &mut tx,
        event(
            MandatoryCategory::Credential,
            AuditOperation::Create,
            Some(principal.user_id),
        )
        .named("portal assistant code issued")
        .outcome(AuditOutcome::Succeeded),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(Json(AssistantCode { code, expires_at }))
}

pub(super) fn routes() -> Router<EngineState> {
    Router::new().route("/{keyword}/api/v1/assistant/code", post(create_code))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(create_code))]
pub(super) struct AssistantApiDoc;
