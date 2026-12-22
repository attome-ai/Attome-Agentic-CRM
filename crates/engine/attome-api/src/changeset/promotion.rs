//! `POST /api/v1/admin/metadata/changesets/from-configuration`: plans a whole
//! configuration (an export, a folder in git, a package) as one changeset
//! holding only what differs here ([`super::from_state`]). Applying it is the
//! changeset apply every other change goes through, with its backup, customer
//! tests, governance and approval gates.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::EngineState;
use attome_security::MetadataRollout;
use attome_server::authz::{Authorized, Privilege};
use attome_types::{AppError, ErrorResponse};
use axum::{Json, Router, extract::State, routing::post};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

use super::from_state::{Envelope, KeptObject, PROMOTION_SCOPE, difference, seal};
use super::ledger::ApplySource;
use super::plan::{self, ChangesetPlan, PlanContext, Planned};
use crate::bundle::model::{Bundle, parse_bundle};
use crate::bundle::{PLATFORM_VERSION, applied_schema_version, check_requires, export_bundle};

/// `POST …/from-configuration`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct FromConfigurationBody {
    /// The wanted configuration, as `GET /api/v1/admin/metadata/export`
    /// writes it.
    #[schema(value_type = Object)]
    pub configuration: Value,
    /// Remove what this deployment has and the configuration does not.
    /// Without it those objects stay and are listed in `kept`.
    #[serde(default)]
    pub allow_removals: bool,
    /// Only show the plan: nothing is stored, so it cannot be applied.
    #[serde(default)]
    pub dry_run: bool,
    /// Replace what an administrator changed here in an emergency
    /// (break-glass) window and the configuration does not have. Without it
    /// such a change blocks the plan: pull it into the folder first.
    #[serde(default)]
    pub replace_emergency_changes: bool,
    /// The review title of the changeset, when there is one to give.
    #[serde(default)]
    pub title: Option<String>,
}

/// A configuration planned as a changeset.
#[derive(Debug, Serialize, ToSchema)]
pub struct ConfigurationPlan {
    /// The generated `attome-changeset/v1` document; null when this
    /// deployment already has the configuration.
    #[schema(value_type = Option<Object>)]
    pub changeset: Option<Value>,
    /// Its plan. On a dry run it carries no ledger row ids.
    pub plan: Option<ChangesetPlan>,
    /// What this deployment has and the configuration does not, left as it
    /// is.
    pub kept: Vec<KeptObject>,
}

/// The targets changed here inside a break-glass window that no changeset
/// applied since has set, among `targets`.
async fn emergency_changes(
    db: &attome_db::DbPool,
    targets: &[Value],
) -> Result<Vec<(String, Value, DateTime<Utc>)>, AppError> {
    sqlx::query_as(
        "SELECT o.op, o.target, max(o.recorded_at) \
         FROM changeset_operation o JOIN changeset c ON c.id = o.changeset_ref \
         WHERE c.origin = 'break_glass' AND o.target = ANY($1) \
           AND NOT EXISTS ( \
             SELECT 1 FROM changeset_apply a \
             WHERE a.status = 'succeeded' AND a.created_at > o.recorded_at \
               AND a.document -> 'operations' @> \
                   jsonb_build_array(jsonb_build_object('target', o.target))) \
         GROUP BY o.op, o.target ORDER BY 3 LIMIT 100",
    )
    .bind(targets)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

/// Blocks a plan that would undo an emergency change the configuration does
/// not know about. A change that was pulled into the folder is in both, so
/// no operation touches it and nothing is refused.
async fn guard_emergency_changes(
    db: &attome_db::DbPool,
    document: &Value,
    planned: &mut Planned,
) -> Result<(), AppError> {
    let targets: Vec<Value> = document["operations"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|op| op["target"].clone())
        .collect();
    let found = emergency_changes(db, &targets).await?;
    let Some(changeset) = planned.plan.changesets.first_mut() else {
        return Ok(());
    };
    for (op, target, at) in found {
        changeset.blocked.push(format!(
            "emergency_change: {op} {target} was made here in an emergency window at {}; pull it \
             into the configuration, or plan with replace_emergency_changes",
            at.to_rfc3339()
        ));
    }
    if !changeset.blocked.is_empty() {
        changeset.status = "blocked".to_owned();
        planned.plan.applicable = false;
    }
    Ok(())
}

/// Longest accepted title (the document's own limit).
const MAX_TITLE_CHARS: usize = 200;

/// Plans `wanted` as one changeset of `scope`, without writing anything.
pub(crate) async fn plan_configuration(
    state: &EngineState,
    wanted: &Bundle,
    allow_removals: bool,
    scope: &str,
    title: Option<&str>,
    ctx: PlanContext,
) -> Result<(Option<(Value, Planned)>, Vec<KeptObject>), AppError> {
    let db = &state.base.db;
    let refused = check_requires(
        wanted,
        &state.modules.load(),
        applied_schema_version(db).await?,
        PLATFORM_VERSION,
    );
    if !refused.is_empty() {
        let reasons: Vec<String> = refused
            .iter()
            .map(|e| {
                format!(
                    "{}: {}",
                    e.key,
                    e.reason.as_deref().unwrap_or("not met here")
                )
            })
            .collect();
        return Err(AppError::Validation(reasons.join("; ")));
    }
    let live = export_bundle(&state.base.db_migrator).await?;
    let found = difference(&live, wanted, allow_removals);
    if found.operations.is_empty() {
        return Ok((None, found.kept));
    }
    let seq: i32 = sqlx::query_scalar(
        "SELECT COALESCE(max(seq), 0) + 1 FROM changeset_apply \
         WHERE layer = 'project' AND scope = $1",
    )
    .bind(scope)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    let at: DateTime<Utc> = Utc::now();
    let author = match ctx.requested_by {
        Some(user) => super::routes::author_label(state, user).await?,
        None => "attome".to_owned(),
    };
    let title = match title.map(str::trim).filter(|t| !t.is_empty()) {
        Some(title) => title.chars().take(MAX_TITLE_CHARS).collect(),
        None => format!(
            "Configuration change: {} operations",
            found.operations.len()
        ),
    };
    let document = seal(
        &Envelope {
            scope,
            seq,
            name: at.format("config-%Y%m%d-%H%M%S").to_string(),
            title,
            author,
            at,
        },
        &wanted.requires,
        found.operations,
    )
    .map_err(AppError::Validation)?;
    let planned = plan::plan(state, std::slice::from_ref(&document), ctx).await?;
    Ok((Some((document, planned)), found.kept))
}

/// Plan a configuration as a changeset
///
/// Compares a whole configuration with this deployment's and plans the
/// difference as one changeset; `POST /api/v1/admin/metadata/changesets/apply`
/// applies it. Needs the metadata rollout privilege. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/metadata/changesets/from-configuration",
    tag = "admin-changesets",
    request_body = FromConfigurationBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Create)])))),
    responses(
        (status = 200, description = "The changeset and its plan, or neither when nothing differs", body = ConfigurationPlan),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks system.admin and metadata.rollout", body = ErrorResponse),
        (status = 422, description = "Not a configuration this server reads, or it needs a newer server, a newer schema or a module that is off here", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn plan_from_configuration(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<MetadataRollout>>,
    Json(body): Json<FromConfigurationBody>,
) -> Result<Json<ConfigurationPlan>, AppError> {
    let wanted = parse_bundle(body.configuration.to_string().as_bytes())?;
    let plan_ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: Some(ctx.user_id),
        trusted: false,
        accept_clashes: false,
    };
    let (found, kept) = plan_configuration(
        &state,
        &wanted,
        body.allow_removals,
        PROMOTION_SCOPE,
        body.title.as_deref(),
        plan_ctx,
    )
    .await?;
    let Some((document, mut planned)) = found else {
        return Ok(Json(ConfigurationPlan {
            changeset: None,
            plan: None,
            kept,
        }));
    };
    if !body.replace_emergency_changes {
        guard_emergency_changes(&state.base.db, &document, &mut planned).await?;
    }
    if !body.dry_run {
        let mut stx = SecurityTx::begin(
            &state,
            SecurityEvent::new(
                MandatoryCategory::Configuration,
                AuditOperation::Create,
                ctx.user_id,
                "changeset_apply",
                None,
            )
            .named("changeset.plan_configuration"),
        )
        .await?;
        plan::persist(stx.tx(), &mut planned, plan_ctx).await?;
        stx.commit().await?;
    }
    Ok(Json(ConfigurationPlan {
        changeset: Some(document),
        plan: Some(planned.plan),
        kept,
    }))
}

pub fn routes() -> Router<EngineState> {
    Router::new().route(
        "/api/v1/admin/metadata/changesets/from-configuration",
        post(plan_from_configuration),
    )
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(plan_from_configuration))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}
