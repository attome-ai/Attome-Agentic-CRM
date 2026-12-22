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
use crate::bundle::model::{Bundle, Requires, parse_bundle};
use crate::bundle::plan::check_bundle_dependencies;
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
    /// Replace what an administrator changed on this production deployment
    /// itself, or in an emergency (break-glass) window, and the configuration
    /// does not have. Without it such a change blocks the plan: pull it into
    /// the folder first.
    #[serde(default)]
    pub replace_local_changes: bool,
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
    /// How many blocking customer tests guard the deployment: on the
    /// production profile they run before an apply. None means nothing but
    /// the plan's own checks stands in the way of a broken change.
    pub blocking_tests: i64,
}

/// One change made on this deployment itself.
type LocalChange = (String, Value, String, DateTime<Utc>);

/// The changes made here to `targets` that no changeset applied since has
/// set: any on a production deployment, elsewhere only those of an emergency
/// (break-glass) window.
async fn local_changes(
    db: &attome_db::DbPool,
    targets: &[Value],
    production: bool,
) -> Result<Vec<LocalChange>, AppError> {
    sqlx::query_as(
        "SELECT o.op, o.target, max(c.origin), max(o.recorded_at) \
         FROM changeset_operation o JOIN changeset c ON c.id = o.changeset_ref \
         WHERE ($2 OR c.origin = 'break_glass') AND o.target = ANY($1) \
           AND NOT EXISTS ( \
             SELECT 1 FROM changeset_apply a \
             WHERE a.status = 'succeeded' AND a.created_at > o.recorded_at \
               AND a.document -> 'operations' @> \
                   jsonb_build_array(jsonb_build_object('target', o.target))) \
         GROUP BY o.op, o.target ORDER BY 4 LIMIT 100",
    )
    .bind(targets)
    .bind(production)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

/// Blocks a plan that would undo a change made here the configuration does
/// not know about. A change that was pulled into the folder is in both, so
/// no operation touches it and nothing is refused.
pub(crate) async fn guard_local_changes(
    state: &EngineState,
    document: &Value,
    planned: &mut Planned,
) -> Result<(), AppError> {
    let targets: Vec<Value> = document["operations"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|op| op["target"].clone())
        .collect();
    let production = state.base.config.app.deployment_profile == "production";
    let found = local_changes(&state.base.db, &targets, production).await?;
    let Some(changeset) = planned.plan.changesets.first_mut() else {
        return Ok(());
    };
    for (op, target, origin, at) in found {
        let (code, how) = if origin == "break_glass" {
            ("emergency_change", " in an emergency window")
        } else {
            ("local_change", "")
        };
        changeset.blocked.push(format!(
            "{code}: {op} {target} was made here{how} at {}; pull it into the configuration, or \
             plan with replace_local_changes",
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
    let mut refused = check_requires(
        wanted,
        &state.modules.load(),
        applied_schema_version(db).await?,
        PLATFORM_VERSION,
    );
    refused.extend(check_bundle_dependencies(db, wanted).await?);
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
    let title = match title.map(str::trim).filter(|t| !t.is_empty()) {
        Some(title) => title.to_owned(),
        None => format!(
            "Configuration change: {} operations",
            found.operations.len()
        ),
    };
    let name = Utc::now().format("config-%Y%m%d-%H%M%S").to_string();
    let planned = seal_and_plan(
        state,
        &wanted.requires,
        found.operations,
        scope,
        &name,
        title,
        ctx,
    )
    .await?;
    Ok((Some(planned), found.kept))
}

/// Seals `operations` as the next changeset of `scope` and plans it, without
/// writing anything.
pub(super) async fn seal_and_plan(
    state: &EngineState,
    requires: &Requires,
    operations: Vec<Value>,
    scope: &str,
    name: &str,
    title: String,
    ctx: PlanContext,
) -> Result<(Value, Planned), AppError> {
    let seq: i32 = sqlx::query_scalar(
        "SELECT COALESCE(max(seq), 0) + 1 FROM changeset_apply \
         WHERE layer = 'project' AND scope = $1",
    )
    .bind(scope)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let author = match ctx.requested_by {
        Some(user) => super::routes::author_label(state, user).await?,
        None => "attome".to_owned(),
    };
    let document = seal(
        &Envelope {
            scope,
            seq,
            name: name.to_owned(),
            title: title.chars().take(MAX_TITLE_CHARS).collect(),
            author,
            at: Utc::now(),
        },
        requires,
        operations,
    )
    .map_err(AppError::Validation)?;
    let planned = plan::plan(state, std::slice::from_ref(&document), ctx).await?;
    Ok((document, planned))
}

/// Plans `wanted`, applies it here and now, additions first, and answers
/// what it left alone. Integration tests only: a deployment goes through the
/// apply route's gates and its worker.
#[cfg(feature = "test-support")]
pub async fn apply_configuration(
    state: &EngineState,
    wanted: &Bundle,
    allow_removals: bool,
) -> Result<Vec<KeptObject>, AppError> {
    let ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: None,
        trusted: false,
        accept_clashes: false,
    };
    let (found, kept) =
        plan_configuration(state, wanted, allow_removals, "test", None, ctx).await?;
    if let Some((_, planned)) = found {
        apply_now(state, planned, ctx).await?;
    }
    Ok(kept)
}

/// Applies `operations` as one changeset and answers its id. Integration
/// tests only.
#[cfg(feature = "test-support")]
pub async fn apply_operations(
    state: &EngineState,
    operations: Vec<Value>,
) -> Result<uuid::Uuid, AppError> {
    let ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: None,
        trusted: false,
        accept_clashes: false,
    };
    let requires = crate::bundle::export_bundle(&state.base.db).await?.requires;
    let (document, planned) = seal_and_plan(
        state,
        &requires,
        operations,
        "test",
        "operations",
        "Test operations".to_owned(),
        ctx,
    )
    .await?;
    apply_now(state, planned, ctx).await?;
    document["id"]
        .as_str()
        .and_then(|id| id.parse().ok())
        .ok_or_else(|| AppError::internal("a sealed document has an id"))
}

/// Stores `planned` and applies it here and now, additions first.
/// Integration tests only.
#[cfg(feature = "test-support")]
pub async fn apply_now(
    state: &EngineState,
    mut planned: Planned,
    ctx: PlanContext,
) -> Result<(), AppError> {
    use super::ledger::ApplyPhase;
    let blocked = planned.plan.blocked_reasons();
    if !blocked.is_empty() {
        return Err(AppError::Validation(format!("{blocked:?}")));
    }
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    plan::persist(&mut tx, &mut planned, ctx).await?;
    attome_db::tx::commit(tx).await?;
    for (phase, apply_ids) in [
        (ApplyPhase::Expand, planned.plan.apply_ids),
        (ApplyPhase::Contract, planned.plan.contract_apply_ids),
    ] {
        if apply_ids.is_empty() {
            continue;
        }
        let body = super::apply_routes::ApplyChangesetsBody {
            apply_ids,
            phase,
            backup_ref: None,
        };
        super::apply_routes::do_apply(state, &body, None).await?;
        super::apply::run_apply_job(state, &body.apply_ids).await?;
        let failed: Option<String> = sqlx::query_scalar(
            "SELECT COALESCE(error_message, status) FROM changeset_apply \
              WHERE id = ANY($1) AND status <> 'succeeded' LIMIT 1",
        )
        .bind(&body.apply_ids)
        .fetch_optional(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        if let Some(reason) = failed {
            return Err(AppError::Validation(reason));
        }
    }
    Ok(())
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
    let blocking_tests = attome_records::customer_tests::blocking_count(&state.base.db).await?;
    let Some((document, mut planned)) = found else {
        return Ok(Json(ConfigurationPlan {
            changeset: None,
            plan: None,
            kept,
            blocking_tests,
        }));
    };
    if !body.replace_local_changes {
        guard_local_changes(&state, &document, &mut planned).await?;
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
        blocking_tests,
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
