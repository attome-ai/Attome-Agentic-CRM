//! Per-write approval policies (roadmap N30-T3..T5): an administrator can
//! require that an agent's write of one action (optionally on one entity)
//! waits for a second person, even when the action is only `Reversible`.
//!
//! **Off by default.** With no active policy nothing changes: an agent's
//! reversible write runs once the person it acts for confirms it. With a
//! matching policy, that confirmation submits the write for four-eyes
//! approval instead (`execute::dispatch_confirmed_agent_action`), through the
//! same `attome_approval` request a consequential action raises, so the same
//! rules hold: the person the agent acts for cannot approve it, the request
//! expires, and an approved write is re-checked against its record
//! (N30-T2) before it runs.
//!
//! A policy may also name a `field` and an amount `above` (N18-T6/T7): it then
//! applies only to a write that sets that field to more than the amount, such
//! as a customer's order over 1000. A value that is not a number is taken as
//! over the limit.
//!
//! A policy table that cannot be read refuses the write (fails closed).

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_core::EngineState;
use attome_db::DbPool;
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::{AppError, ErrorResponse, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

/// The most policies one listing returns.
const MAX_POLICIES: i64 = 500;

/// Whether an active policy makes this agent write wait for approval: one
/// naming the action with no entity, or naming the action and the entity
/// the arguments name, and with an amount limit only when the write goes
/// over it.
pub async fn requires_approval(
    db: &DbPool,
    action_id: &str,
    args: &Value,
) -> Result<bool, AppError> {
    let entity = args.get("entity").and_then(Value::as_str).map(str::trim);
    let limits: Vec<(Option<String>, Option<f64>)> = sqlx::query_as(
        "SELECT field, above::float8 FROM ai_write_approval_policy \
         WHERE is_active AND action_id = $1 AND (entity IS NULL OR entity = $2) \
         LIMIT $3",
    )
    .bind(action_id)
    .bind(entity)
    .bind(MAX_POLICIES)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    Ok(limits.iter().any(|(field, above)| match (field, above) {
        (Some(field), Some(above)) => over_limit(args, field, *above),
        _ => true,
    }))
}

/// Whether the write `args` sets `field` to more than `above`. A field it
/// does not set is not over; a value that is not a number is. Pure.
fn over_limit(args: &Value, field: &str, above: f64) -> bool {
    let Some(value) = args.get("values").and_then(|v| v.get(field)) else {
        return false;
    };
    let amount = match value {
        Value::Null => return false,
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    amount.is_none_or(|amount| !amount.is_finite() || amount > above)
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct WritePolicy {
    pub id: Uuid,
    pub action_id: String,
    /// `null`: every entity.
    pub entity: Option<String>,
    /// With `above`: the policy applies only when the write sets this field
    /// to more than `above`. `null`: every write.
    pub field: Option<String>,
    pub above: Option<f64>,
    pub reason: Option<String>,
    pub created_by: Uuid,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NewWritePolicy {
    /// A write action id, such as `record.update`.
    pub action_id: String,
    /// One entity's logical name; omit for every entity.
    #[serde(default)]
    pub entity: Option<String>,
    /// A number field of `entity`: with `above`, only a write that sets it to
    /// more than `above` waits. Both or neither; `entity` is then required.
    #[serde(default)]
    pub field: Option<String>,
    /// The amount, 0 or more.
    #[serde(default)]
    pub above: Option<f64>,
    #[serde(default)]
    pub reason: Option<String>,
}

/// The policy's `(field, above)` once checked. Pure.
fn limit_of(
    body: &NewWritePolicy,
    entity: Option<&str>,
) -> Result<Option<(String, f64)>, AppError> {
    let field = body
        .field
        .as_deref()
        .map(str::trim)
        .filter(|f| !f.is_empty());
    match (field, body.above) {
        (None, None) => Ok(None),
        (Some(field), Some(above)) => {
            if entity.is_none() {
                return Err(AppError::Validation(
                    "an amount limit needs the entity it applies to".into(),
                ));
            }
            if field.chars().count() > 100 || !above.is_finite() || above < 0.0 {
                return Err(AppError::Validation(
                    "field is at most 100 characters and above is a number of 0 or more".into(),
                ));
            }
            Ok(Some((field.to_owned(), above)))
        }
        _ => Err(AppError::Validation(
            "field and above go together: give both or neither".into(),
        )),
    }
}

/// List AI write approval policies
///
/// The active policies that make an agent's write of an action (optionally on one entity) wait for a
/// second person. AI administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/ai/write-policies",
    operation_id = "list_write_policies",
    tag = "action",
    responses(
        (status = 200, description = "Active per-write approval policies", body = PaginatedResponse<WritePolicy>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_policies(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
) -> Result<Json<PaginatedResponse<WritePolicy>>, AppError> {
    let items: Vec<WritePolicy> = sqlx::query_as(
        "SELECT id, action_id, entity, field, above::float8 AS above, reason, created_by, \
                created_at \
         FROM ai_write_approval_policy WHERE is_active \
         ORDER BY action_id, entity NULLS FIRST LIMIT $1",
    )
    .bind(MAX_POLICIES)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let total = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(Json(PaginatedResponse {
        items,
        total,
        page: 1,
        page_size: MAX_POLICIES,
        warnings: Vec::new(),
    }))
}

/// Require approval for an agent's writes
///
/// From now on an agent's write of the action, optionally only on one entity, waits for a second
/// person's approval after the person it acts for confirms it. AI administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/ai/write-policies",
    operation_id = "create_write_policy",
    tag = "action",
    request_body = NewWritePolicy,
    responses(
        (status = 201, description = "The policy is active", body = WritePolicy),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 422, description = "Not a known write action, or text too long", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Create)])))),
)]
async fn create_policy(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Ai>>,
    Json(body): Json<NewWritePolicy>,
) -> Result<(StatusCode, Json<WritePolicy>), AppError> {
    let action_id = body.action_id.trim().to_owned();
    let is_write = crate::engine::REGISTRY
        .all()
        .any(|d| d.id.as_str() == action_id && d.effect == crate::descriptor::Effect::Write);
    if !is_write {
        return Err(AppError::Validation(format!(
            "{action_id} is not a write action"
        )));
    }
    let entity = body
        .entity
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .map(str::to_owned);
    if entity.as_ref().is_some_and(|e| e.chars().count() > 100)
        || body
            .reason
            .as_ref()
            .is_some_and(|r| r.chars().count() > 500)
    {
        return Err(AppError::Validation(
            "entity is at most 100 characters and reason at most 500".into(),
        ));
    }
    let limit = limit_of(&body, entity.as_deref())?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let policy: WritePolicy = sqlx::query_as(
        "INSERT INTO ai_write_approval_policy \
            (action_id, entity, field, above, reason, created_by) \
         VALUES ($1, $2, $3, $4::float8::numeric, $5, $6) \
         RETURNING id, action_id, entity, field, above::float8 AS above, reason, created_by, \
                   created_at",
    )
    .bind(&action_id)
    .bind(&entity)
    .bind(limit.as_ref().map(|(field, _)| field.as_str()))
    .bind(limit.as_ref().map(|(_, above)| *above))
    .bind(&body.reason)
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Create,
            ctx.user_id,
            "ai_write_approval_policy",
            Some(policy.id),
        )
        .named("ai.write_policy.create")
        .comment(match &limit {
            Some((field, above)) => format!(
                "agent writes of {action_id} on {} that set {field} above {above} now need \
                 approval",
                entity.as_deref().unwrap_or("any entity")
            ),
            None => format!(
                "agent writes of {action_id} on {} now need approval",
                entity.as_deref().unwrap_or("any entity")
            ),
        }),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok((StatusCode::CREATED, Json(policy)))
}

/// Remove an AI write approval policy
///
/// Deactivates the policy; the writes it covered run once confirmed again. AI administrators only.
/// Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/admin/ai/write-policies/{id}",
    tag = "action",
    params(("id" = Uuid, Path, description = "The policy")),
    responses(
        (status = 204, description = "Deactivated"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 404, description = "No active policy with this id", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn deactivate_policy(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Ai>>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let done = sqlx::query(
        "UPDATE ai_write_approval_policy \
         SET is_active = false, deactivated_by = $2, deactivated_at = now() \
         WHERE id = $1 AND is_active",
    )
    .bind(id)
    .bind(ctx.user_id)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "ai_write_approval_policy",
            Some(id),
        )
        .named("ai.write_policy.deactivate"),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/ai/write-policies",
            get(list_policies).post(create_policy),
        )
        .route(
            "/api/v1/admin/ai/write-policies/{id}",
            delete(deactivate_policy),
        )
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(list_policies, create_policy, deactivate_policy),
    components(schemas(WritePolicy, NewWritePolicy))
)]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_write_over_the_amount_is_over_the_limit() {
        let write = |amount: Value| json!({"entity": "order", "values": {"total": amount}});
        assert!(!over_limit(&write(json!(1000)), "total", 1000.0));
        assert!(over_limit(&write(json!(1000.01)), "total", 1000.0));
        assert!(over_limit(&write(json!("1500")), "total", 1000.0));
        assert!(!over_limit(&write(json!(" 20 ")), "total", 1000.0));
        assert!(!over_limit(&write(Value::Null), "total", 1000.0));
        // Not a number: taken as over, so it waits.
        assert!(over_limit(&write(json!("a lot")), "total", 1000.0));
        assert!(over_limit(&write(json!({"x": 1})), "total", 1000.0));
        // A write that does not set the field is not over.
        assert!(!over_limit(
            &json!({"entity": "order", "values": {"note": "x"}}),
            "total",
            1.0
        ));
        assert!(!over_limit(&json!({"entity": "order"}), "total", 1.0));
    }

    #[test]
    fn a_limit_needs_its_field_its_amount_and_an_entity() {
        let body = |field: Option<&str>, above: Option<f64>| NewWritePolicy {
            action_id: "customer.record.create".into(),
            entity: Some("order".into()),
            field: field.map(str::to_owned),
            above,
            reason: None,
        };
        assert_eq!(limit_of(&body(None, None), Some("order")).unwrap(), None);
        assert_eq!(
            limit_of(&body(Some("total"), Some(1000.0)), Some("order")).unwrap(),
            Some(("total".to_owned(), 1000.0))
        );
        assert!(limit_of(&body(Some("total"), None), Some("order")).is_err());
        assert!(limit_of(&body(None, Some(1.0)), Some("order")).is_err());
        assert!(limit_of(&body(Some("total"), Some(-1.0)), Some("order")).is_err());
        assert!(limit_of(&body(Some("total"), Some(f64::NAN)), Some("order")).is_err());
        assert!(limit_of(&body(Some("total"), Some(1.0)), None).is_err());
    }
}
