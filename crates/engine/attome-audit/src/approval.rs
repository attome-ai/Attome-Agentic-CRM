//! The XRM half of D-195's four-eyes gate: `attome_approval::submit` plus the
//! `Submitted` audit event that `attome-approval` (base layer, zero `xrm-*`
//! knowledge) cannot write itself.
//!
//! Lived in `attome-server::approval_admin` until ARCH-5
//! (PLATFORM-REVIEW-2026-08-24). Two things forced it down the stack:
//!
//! - the compliance route bundles that call it at the top of every gated
//!   handler (`dsr_admin`, `retention_admin`, `erasure_admin`,
//!   `rewrap_admin`) moved into `attome-compliance`, which may not depend on
//!   `attome-server`;
//! - `attome-security::admin::user_roles` had already been carrying a
//!   line-for-line **duplicate** (`gate_role_grant`) for the same reason —
//!   an engine crate cannot reach `attome-server` — which is the clearest
//!   possible sign that the function was filed in the wrong crate.
//!
//! It lives here rather than in `attome-core` because the only
//! XRM-specific work it does *is* the audit write, and `AuditService`/
//! `AuditEvent` are this crate's. The dispatch side (`execute_approved`, the
//! approve/reject endpoints, `KNOWN_ACTION_TYPES`) deliberately stays in
//! `attome-server::approval_admin`: it has to name every gated flow's `do_*`
//! across every engine, which only the composition layer can.

use std::collections::{HashMap, HashSet};

use attome_approval::{ApprovalPlan, ApprovalRequest, ApprovalStep, Decision};
use attome_core::EngineState;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::security::{AuditHook, HookEvent, MandatoryCategory, SecurityEvent};
use crate::{
    AuditCategory, AuditEvent, AuditOperation, AuditRequestContext, AuditSource, audit_service,
    fetch_audit_ctx,
};

/// Checked at the top of every gated handler, before it does anything else.
/// Returns `Ok(None)` when `action_type` is neither in
/// `approval.required_actions` (attome-config; empty/off by default) NOR
/// matched by an active `approval_policy` (D-421) — the caller
/// proceeds exactly as it always has, no behavior change.
///
/// Returns `Ok(Some(request))` when the action IS gated: this has already
/// submitted a pending `approval_request` row and written its
/// `Submitted` audit event in that same transaction. The caller MUST NOT execute its
/// mutation in this case — it should return the submitted request's id to
/// the client (see `attome-compliance`'s `rewrap_admin` or `attome-server`'s
/// `license_admin` for the response shape) so a different `system.admin`
/// can later decide it.
///
/// D-421 — when a policy matches `action_type`, the request is submitted
/// through `attome_approval::submit_with_plan` (its `ApprovalPlan`, sequenced
/// steps and all) instead of the original flat `attome_approval::submit`. This
/// is the one hook that makes every existing `gate()` caller (retention,
/// stored-query publish, dashboard publish, metadata bundle apply/break-
/// glass, schema change, role grant, erasure, DSR erasure) policy-aware
/// automatically, with no change to any of their own call sites — a policy
/// can require approval for an `action_type` even when it is not also
/// listed in `approval.required_actions` (the reverse of the old rule, where
/// that list was the only thing that could ever turn gating on).
///
/// BAP-19b (this function's former "known gap"): the `Submitted` audit
/// event is now written through `attome_approval::submit_*_with`'s
/// `BeforeCommit` hook, inside the insert's own transaction (D-062, D-545).
/// The request and the one event that names who asked for a sensitive
/// action commit together, or neither does; before this, the event was a
/// second round-trip after `submit` had already committed, and a crash
/// between the two left a real, still-approvable request with no
/// `Submitted` trail.
pub async fn gate(
    state: &EngineState,
    action_type: &str,
    payload: Value,
    requester: Uuid,
) -> Result<Option<ApprovalRequest>, AppError> {
    gate_inner(state, action_type, payload, requester, None, false).await
}

/// [`gate`], with `required` forcing approval even when no policy and no
/// `approval.required_actions` entry asks for it (a per-record setting, such
/// as an entity whose bin setting wants a second person for permanent
/// deletes, A18-T6).
pub async fn gate_required(
    state: &EngineState,
    action_type: &str,
    payload: Value,
    requester: Uuid,
    required: bool,
) -> Result<Option<ApprovalRequest>, AppError> {
    gate_inner(state, action_type, payload, requester, None, required).await
}

/// [`gate`] with a "regarding" record pointer (Dashboard 10/10 Phase 6
/// prerequisite, migration 0477): the specific record `action_type`'s
/// mutation is about, so a My-Work-style caller can run
/// `require_record_access` against it before ever showing the request as
/// actionable. `None` (what every existing `gate()` call site still gets)
/// leaves the request exactly as record-unfilterable as it is today —
/// wiring a specific `action_type` caller (`rewrap_admin`, `retention_admin`,
/// dashboard publish, …) to pass its own regarding record is each caller's
/// own follow-up, not done wholesale here.
pub async fn gate_regarding(
    state: &EngineState,
    action_type: &str,
    payload: Value,
    requester: Uuid,
    regarding: Option<(&str, Uuid)>,
) -> Result<Option<ApprovalRequest>, AppError> {
    gate_inner(state, action_type, payload, requester, regarding, false).await
}

/// An approval that is always required, regarding a record (F10-T7's
/// period close): unlike [`gate`], it never answers "no approval needed".
pub async fn gate_regarding_required(
    state: &EngineState,
    action_type: &str,
    payload: Value,
    requester: Uuid,
    regarding: Option<(&str, Uuid)>,
) -> Result<ApprovalRequest, AppError> {
    gate_inner(state, action_type, payload, requester, regarding, true)
        .await?
        .ok_or_else(|| AppError::internal("a required approval was not opened"))
}

/// W3-T2: an approval that is always required, with a plan the caller built
/// (a procurement delegation-of-authority table picking approvers by
/// amount, category and cost centre) instead of the action's single policy.
/// The plan and its approver tokens are checked as a saved policy's are,
/// and the `Submitted` event commits with the request, as in [`gate`].
pub async fn gate_with_plan_regarding(
    state: &EngineState,
    action_type: &str,
    payload: Value,
    requester: Uuid,
    plan: ApprovalPlan,
    regarding: Option<(&str, Uuid)>,
) -> Result<ApprovalRequest, AppError> {
    plan.validate()?;
    validate_plan_approvers(&plan)?;
    let (user_ctx, organization_ref) = fetch_audit_ctx(state, requester).await;
    let submitted = SubmittedAudit {
        state,
        action_type,
        organization_ref,
        user_ctx,
    };
    let backstop_ttl = plan_backstop_ttl(&plan);
    attome_approval::submit_with_plan_regarding_with(
        &state.base.db,
        action_type,
        payload,
        requester,
        plan,
        backstop_ttl,
        None,
        regarding,
        &submitted,
    )
    .await
}

async fn gate_inner(
    state: &EngineState,
    action_type: &str,
    payload: Value,
    requester: Uuid,
    regarding: Option<(&str, Uuid)>,
    required: bool,
) -> Result<Option<ApprovalRequest>, AppError> {
    // M45 Phase 3 (REVIEW-2026-09-02 finding #8): a policy that matched by
    // `action_type` is dropped back to "no policy" when its `condition`
    // does not permit this specific payload — the fallback below (the flat
    // `config_required` gate) still applies exactly as if no policy had
    // matched at all.
    let policy = find_matching_policy(&state.base.db, action_type)
        .await?
        .filter(|p| condition_permits(p.condition.as_deref(), &payload));
    let config_required = state
        .base
        .config
        .approval
        .required_actions
        .iter()
        .any(|a| a == action_type);
    if !config_required && !required && policy.is_none() {
        return Ok(None);
    }

    // BAP-19b: read the actor and organization *before* the submit opens its
    // transaction — a `BeforeCommit` hook runs on that transaction's own
    // connection and must do database work only (guidelines §4) — then hand
    // the event to whichever submit runs, so the request and its `Submitted`
    // trail commit together.
    let (user_ctx, organization_ref) = fetch_audit_ctx(state, requester).await;
    let submitted = SubmittedAudit {
        state,
        action_type,
        organization_ref,
        user_ctx,
    };

    let request = if let Some(policy) = policy {
        let backstop_ttl = plan_backstop_ttl(&policy.plan);
        // Z10-T5: steps whose condition is false for this payload are
        // skipped, and the request records the policy version it ran under.
        let skipped = skipped_steps(&policy.plan, &payload);
        attome_approval::submit_with_plan_skipping_with(
            &state.base.db,
            action_type,
            payload,
            requester,
            policy.plan,
            backstop_ttl,
            attome_approval::PolicyRef {
                id: Some(policy.id),
                version: Some(policy.version),
            },
            regarding,
            &skipped,
            &submitted,
        )
        .await?
    } else {
        let ttl = chrono::Duration::hours(state.base.config.approval.ttl_hours);
        attome_approval::submit_regarding_with(
            &state.base.db,
            action_type,
            payload,
            requester,
            1,
            ttl,
            regarding,
            &submitted,
        )
        .await?
    };

    Ok(Some(request))
}

/// Writes `gate`'s `Submitted` event inside the submit's own transaction
/// (BAP-19b, D-062/D-545). Every field it needs is read *before* the submit
/// opens that transaction, so the hook itself does one insert and nothing
/// else. The event's shape is exactly what the old after-commit write
/// produced (Security category, `Submitted` operation, no entity name), so
/// existing audit rows and readers are unaffected.
struct SubmittedAudit<'s> {
    state: &'s EngineState,
    action_type: &'s str,
    organization_ref: Uuid,
    user_ctx: crate::AuditUserContext,
}

impl attome_db::BeforeCommit<ApprovalRequest> for SubmittedAudit<'_> {
    fn before_commit<'a>(
        &'a self,
        tx: &'a mut attome_db::Tx<'_>,
        request: &'a ApprovalRequest,
    ) -> attome_db::HookFuture<'a> {
        Box::pin(async move {
            let event = AuditEvent {
                organization_ref: self.organization_ref,
                category: AuditCategory::Security,
                entity_name: None,
                record_id: Some(request.id),
                operation: AuditOperation::Submitted,
                version_before: None,
                version_after: None,
                user_context: self.user_ctx.clone(),
                changed_on: Utc::now(),
                source: AuditSource::Api,
                request_context: AuditRequestContext::default(),
                correlation_id: None,
                batch_id: None,
                event_name: Some(self.action_type.to_string()),
                event_comment: Some(format!(
                    "four-eyes approval request {} submitted for {}",
                    request.id, self.action_type
                )),
                changed_fields: vec![],
                snapshot_json: None,
            };
            audit_service(self.state).write_in_tx(tx, event).await?;
            Ok(())
        })
    }
}

// ── D-421 / M10 (Approval & Governance) — policy lookup, approver
// resolution, and delegation. All below is the "approver *resolution* stays
// in attome-audit" half of D-421's split with `attome-approval` (see that
// crate's `ApprovalPlan` doc comment for the other half). ──────────────────

/// One active `approval_policy` row, resolved down to just what
/// `gate`/the workflow approval node need.
pub struct ResolvedPolicy {
    pub id: Uuid,
    pub plan: ApprovalPlan,
    pub condition: Option<String>,
    /// Z10-T5: the policy's `current_version`.
    pub version: i32,
}

impl std::fmt::Debug for ResolvedPolicy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ResolvedPolicy").finish_non_exhaustive()
    }
}

/// Looks up the single active, non-deleted policy for `action_type` — the
/// partial unique index on `approval_policy(action_type) WHERE
/// is_active AND NOT is_deleted` (migration `0183_xrm_core_approval_policy.sql`)
/// guarantees there is at most one, so "which policy applies" never needs
/// tie-breaking today, condition evaluation included: `condition_permits`
/// only ever decides "does the one candidate policy apply", never has to
/// choose among several.
///
/// Returns the raw `condition` text unevaluated — the caller (`gate`, the
/// workflow approval node) is the one with a `payload` to check it against,
/// via `condition_permits`.
pub async fn find_matching_policy(
    db: &PgPool,
    action_type: &str,
) -> Result<Option<ResolvedPolicy>, AppError> {
    #[derive(sqlx::FromRow)]
    struct Row {
        id: Uuid,
        plan: Value,
        condition: Option<String>,
        current_version: i32,
    }
    let row: Option<Row> = sqlx::query_as(
        "SELECT id, plan, condition, current_version FROM approval_policy \
         WHERE action_type = $1 AND is_active AND NOT is_deleted",
    )
    .bind(action_type)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let plan: ApprovalPlan = serde_json::from_value(row.plan)
        .map_err(|e| AppError::internal(format!("corrupt approval_policy.plan: {e}")))?;
    Ok(Some(ResolvedPolicy {
        id: row.id,
        plan,
        condition: row.condition,
        version: row.current_version,
    }))
}

/// Z10-T5: the plan steps a request with this `payload` skips — those whose
/// `skip_unless` evaluates cleanly to false. A condition that fails to
/// compile or evaluate keeps its step ([`condition_permits`] fails closed).
pub fn skipped_steps(plan: &ApprovalPlan, payload: &Value) -> Vec<i32> {
    plan.steps
        .iter()
        .enumerate()
        .filter(|(_, step)| {
            step.extras
                .skip_unless
                .as_deref()
                .is_some_and(|condition| !condition_permits(Some(condition), payload))
        })
        .filter_map(|(i, _)| i32::try_from(i).ok())
        .collect()
}

/// Builds a `attome_rules` `Schema`/`Context` pair from `payload`'s top-level
/// object entries. A policy condition has no fixed entity to type-check
/// against — `action_type` varies (retention, role grant, schema change,
/// erasure, dashboard publish, ...), each with its own payload shape — so
/// field types come from the JSON values actually present rather than a
/// declared schema. Only scalar JSON types (number/string/bool) map to a
/// `attome_rules::Type`; a nested object/array field is skipped, so a
/// condition referencing one is rejected at compile time as `UnknownField`,
/// same as referencing any other absent field.
pub fn schema_and_context_for_payload(
    payload: &Value,
) -> (attome_rules::Schema, attome_rules::Context) {
    let mut schema = attome_rules::Schema::new();
    let mut ctx = attome_rules::Context::new(Utc::now());
    let Some(obj) = payload.as_object() else {
        return (schema, ctx);
    };
    for (k, v) in obj {
        let field = match v {
            Value::Number(n) => n
                .as_f64()
                .map(|f| (attome_rules::Type::Number, attome_rules::Value::Number(f))),
            Value::String(s) => Some((
                attome_rules::Type::Text,
                attome_rules::Value::Text(s.clone()),
            )),
            Value::Bool(b) => Some((attome_rules::Type::Bool, attome_rules::Value::Bool(*b))),
            _ => None,
        };
        if let Some((ty, val)) = field {
            schema = schema.with_field(k.clone(), ty);
            ctx = ctx.with_field(k.clone(), val);
        }
    }
    (schema, ctx)
}

/// Evaluates `condition` (an M45/attome-rules expression, `
/// approval_policy.condition`) against `payload` — M45 Phase 3
/// (REVIEW-2026-09-02 finding #8). No condition always permits, the same
/// unconditional-match posture Phase 1/2 had for every policy. **Fails
/// closed**: a condition that fails to compile or evaluate, or evaluates to
/// anything other than a clean `Value::Bool`, is treated as satisfied (the
/// stricter policy still applies, approval is still required) — a malformed
/// or unresolvable condition must never be the reason a gated action skips
/// its approval policy. Only a condition that compiles and evaluates cleanly
/// to `Bool(false)` genuinely means "this policy does not apply to this
/// payload".
///
/// An amount travels as text ("12500.00"), so that it keeps its cents: a
/// condition such as `amount > 10000`, which cannot read it so, is worked
/// out a second time with those texts read as the numbers they write.
pub fn condition_permits(condition: Option<&str>, payload: &Value) -> bool {
    let Some(expr) = condition.map(str::trim).filter(|c| !c.is_empty()) else {
        return true;
    };
    works_out(expr, payload)
        .or_else(|error| works_out(expr, &amounts_as_numbers(payload)).map_err(|_| error))
        .unwrap_or_else(|error| {
            tracing::warn!(
                condition = expr,
                %error,
                "approval policy condition did not evaluate to a plain bool; failing closed (approval still required)"
            );
            true
        })
}

/// What `expr` says of `payload`, or why it says neither true nor false.
fn works_out(expr: &str, payload: &Value) -> Result<bool, String> {
    let (schema, ctx) = schema_and_context_for_payload(payload);
    let compiled = attome_rules::compile(expr, &schema).map_err(|e| e.to_string())?;
    match compiled.eval(&ctx) {
        Ok(attome_rules::Value::Bool(answer)) => Ok(answer),
        Ok(other) => Err(format!("it gives {other:?}")),
        Err(e) => Err(e.to_string()),
    }
}

/// `payload` with every text that writes a plain decimal number read as that
/// number.
fn amounts_as_numbers(payload: &Value) -> Value {
    let fields = payload.as_object().into_iter().flatten();
    Value::Object(
        fields
            .map(|(name, value)| {
                let number = value.as_str().and_then(plain_decimal);
                let number = number.and_then(serde_json::Number::from_f64);
                (
                    name.clone(),
                    number.map_or_else(|| value.clone(), Value::Number),
                )
            })
            .collect(),
    )
}

/// The number `text` writes: digits, at most one point between them, and a
/// minus. No exponent and no grouping, so a code or a date is never one.
fn plain_decimal(text: &str) -> Option<f64> {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let plain = match unsigned.split_once('.') {
        Some((whole, cents)) => digits(whole) && digits(cents),
        None => digits(unsigned),
    };
    plain.then(|| text.parse().ok()).flatten()
}

/// The overall backstop TTL `gate`/the workflow approval node passes to
/// `attome_approval::submit_with_plan` — deliberately generous, and
/// deliberately not any one step's own SLA (see that function's doc
/// comment). Sums every step's `sla_minutes`, defaulting a step with none to
/// 7 days (same "a request can never live forever, even loosely
/// configured" posture the pre-D-421 fixed `approval.ttl_hours` already
/// had), plus a day of slack.
pub fn plan_backstop_ttl(plan: &ApprovalPlan) -> chrono::Duration {
    const DEFAULT_STEP_MINUTES: i64 = 7 * 24 * 60;
    const SLACK_MINUTES: i64 = 24 * 60;
    // BAP-16: a plan saved through the admin API is bounded by
    // `attome_approval::{MAX_PLAN_STEPS, MAX_SLA_MINUTES}` before it is ever
    // stored, so this sum is tiny for any real policy. A plan read back from
    // a row written before those caps existed — or edited by hand — must
    // still not panic here: the old `sum::<i64>()` overflowed and
    // `Duration::minutes` panicked on the wrapping value. Saturate instead,
    // and fall back to chrono's own maximum if even that is out of range;
    // the `submit_*` call this feeds maps the result through
    // `checked_add_signed`, so an unusable TTL is a 422, never a panic.
    let total = plan.steps.iter().fold(SLACK_MINUTES, |acc: i64, step| {
        acc.saturating_add(step.sla_minutes.unwrap_or(DEFAULT_STEP_MINUTES))
    });
    chrono::Duration::try_minutes(total).unwrap_or(chrono::Duration::MAX)
}

/// The literal `position:` token this release resolves — `position`
/// has no other well-known role to name generically (unlike `team:<uuid>`,
/// a position's *meaning* is relative to a request's requester, not a fixed
/// id), so this is the one accepted `position:` shape.
pub const POSITION_MANAGER_OF_REQUESTER: &str = "position:manager_of_requester";

/// Rejects an `approvers` token no registered resolver can resolve,
/// *before* it is ever saved into a policy — the strict counterpart of
/// `resolve_step_approvers`'s skip-unknown-tokens behavior at decide time,
/// so an operator finds out at policy-save time, not the first time a
/// request against it can never be decided. The tokens are the prefixes of
/// [`crate::approval_resolvers::registry`] (Z10-T6).
pub fn validate_approver_token(token: &str) -> Result<(), AppError> {
    let registry = crate::approval_resolvers::registry();
    match registry.lookup(token) {
        Some((resolver, rest)) => resolver.validate(rest),
        None => Err(AppError::Validation(format!(
            "unsupported approver token {token:?}: the known kinds are {}",
            registry.prefixes().join(", ")
        ))),
    }
}

/// Runs [`validate_approver_token`] over every step of a plan — called by
/// attome-server's policy admin handler before insert/update, alongside
/// `ApprovalPlan::validate()`'s own structural checks.
pub fn validate_plan_approvers(plan: &ApprovalPlan) -> Result<(), AppError> {
    // Z10-T9: a signed step needs a provider to check the signature.
    if signature_verifier().is_none() && plan.steps.iter().any(|s| s.extras.requires_signature) {
        return Err(AppError::Validation(NO_SIGNATURE_PROVIDER.into()));
    }
    for step in &plan.steps {
        for token in &step.approvers {
            validate_approver_token(token)?;
        }
    }
    Ok(())
}

/// D-421 — turns one plan step's opaque `approvers` tokens into concrete
/// user ids, expands active delegation, and excludes the request's own
/// requester (self-approval is never eligible, delegated or not).
///
/// Returns `(step_population, principals, allowed_decider_ids, delegate_of)`:
/// - `step_population` / `principals` — the distinct named principals this
///   step resolved to, after removing the requester. `step_population` is
///   the basis `ApprovalStep::required_count` uses for `all`/`n_of_m`;
///   `principals` is who is allowed to *create* a delegation for this step
///   (`create_request_delegation`) — a delegate may not re-delegate further.
/// - `allowed_decider_ids` — `principals` plus every delegate currently
///   standing in for one of them. A delegation whose `to_user` would be the
///   requester is dropped before it ever reaches this set — D-421's core
///   invariant: delegation must never manufacture a path to self-approval.
/// - `delegate_of` — maps a delegate's id back to the principal they are
///   deputizing for, so the caller can pass the right `on_behalf_of` to
///   `attome_approval::decide_step`.
pub async fn resolve_step_approvers(
    state: &EngineState,
    step: &ApprovalStep,
    request: &ApprovalRequest,
) -> Result<(usize, Vec<Uuid>, Vec<Uuid>, HashMap<Uuid, Uuid>), AppError> {
    let (population, principals, mut allowed, delegate_of) = resolve_step_approvers_for(
        state,
        step,
        &crate::approval_resolvers::ResolveCtx::of(request),
    )
    .await?;
    // Z10-T8: the person the step's reminder escalated to may decide it too
    // (never the requester). They decide in their own slot.
    if let Some(escalated) = request.escalated_to
        && escalated != request.requested_by
        && !allowed.contains(&escalated)
    {
        allowed.push(escalated);
    }
    Ok((population, principals, allowed, delegate_of))
}

/// Z10-T8: why a step's due time could not be worked out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepDueError {
    /// The step counts business hours and the deployment has no usable
    /// calendar. Never answered with wall-clock time (D-517).
    CalendarUnresolved,
    /// The calendar could not cover the minutes (closed, or too far out).
    Calendar(attome_calendar::CalendarError),
    /// The minutes overflow the time range.
    OutOfRange,
}

impl std::fmt::Display for StepDueError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::CalendarUnresolved => f.write_str("no business calendar is resolved"),
            Self::Calendar(e) => write!(f, "business calendar: {e}"),
            Self::OutOfRange => f.write_str("step minutes are out of range"),
        }
    }
}

/// Z10-T8: when a step's `minutes` run out from `started`: business time
/// through `calendar` when the step counts business hours, wall-clock
/// otherwise.
pub fn step_due_at(
    step: &ApprovalStep,
    started: DateTime<Utc>,
    minutes: i64,
    calendar: Option<&attome_calendar::BusinessCalendar>,
) -> Result<DateTime<Utc>, StepDueError> {
    let duration = chrono::Duration::minutes(minutes);
    if !step.extras.business_hours {
        return started
            .checked_add_signed(duration)
            .ok_or(StepDueError::OutOfRange);
    }
    let calendar = calendar.ok_or(StepDueError::CalendarUnresolved)?;
    calendar
        .add_business_duration(started, duration)
        .map_err(StepDueError::Calendar)
}

/// Z10-T8: the first user a step's `escalate_to` token names for this
/// request, never the requester; `None` when it names nobody (or is a
/// token no resolver knows).
pub async fn resolve_escalation_target(
    state: &EngineState,
    request: &ApprovalRequest,
    token: &str,
) -> Result<Option<Uuid>, AppError> {
    let registry = crate::approval_resolvers::registry();
    let Some((resolver, rest)) = registry.lookup(token) else {
        return Ok(None);
    };
    let ctx = crate::approval_resolvers::ResolveCtx::of(request);
    let mut users = resolver.resolve(state, rest, &ctx).await?;
    users.sort();
    Ok(users.into_iter().find(|u| *u != request.requested_by))
}

/// Z10-T8: marks `request`'s current step reminded (and escalated to
/// `escalated_to`, when set) with an audit event in the same transaction
/// when it escalates: who may decide a step changed. `Ok(None)` when another
/// node or a decision got there first.
pub async fn mark_reminded_and_audit(
    state: &EngineState,
    request: &ApprovalRequest,
    escalated_to: Option<Uuid>,
) -> Result<Option<ApprovalRequest>, AppError> {
    let (_discarded_ctx, organization_ref) = fetch_audit_ctx(state, request.requested_by).await;
    let audit = AuditHook::new(audit_service(state), move |updated: &ApprovalRequest| {
        let Some(to) = updated.escalated_to.filter(|_| escalated_to.is_some()) else {
            return Vec::new();
        };
        vec![HookEvent::Security(
            SecurityEvent::new(
                MandatoryCategory::Security,
                AuditOperation::Escalated,
                attome_approval::POLICY_ACTOR_ID,
                "approval_request",
                Some(updated.id),
            )
            .named(updated.action_type.clone())
            .comment(format!(
                "approval request {} step {} escalated to {to} on its reminder (decided_by=policy)",
                updated.id, updated.step
            ))
            .source(AuditSource::BackgroundJob)
            .organization(organization_ref),
        )]
    });
    attome_approval::mark_reminded_with(
        &state.base.db,
        request.id,
        request.row_version,
        escalated_to,
        &audit,
    )
    .await
}

/// [`resolve_step_approvers`] from a [`crate::approval_resolvers::ResolveCtx`]
/// rather than a stored request.
pub async fn resolve_step_approvers_for(
    state: &EngineState,
    step: &ApprovalStep,
    ctx: &crate::approval_resolvers::ResolveCtx<'_>,
) -> Result<(usize, Vec<Uuid>, Vec<Uuid>, HashMap<Uuid, Uuid>), AppError> {
    let action_type = ctx.action_type;
    let requested_by = ctx.requested_by;
    let registry = crate::approval_resolvers::registry();
    let mut principals: HashSet<Uuid> = HashSet::new();
    for token in &step.approvers {
        // An unknown token is skipped here (best-effort at decide time) —
        // validate_approver_token/validate_plan_approvers is what actually
        // stops one being saved into a policy in the first place.
        if let Some((resolver, rest)) = registry.lookup(token) {
            principals.extend(resolver.resolve(state, rest, ctx).await?);
        }
    }
    principals.remove(&requested_by);

    let principals: Vec<Uuid> = principals.into_iter().collect();
    let mut allowed: Vec<Uuid> = principals.clone();
    let mut delegate_of: HashMap<Uuid, Uuid> = HashMap::new();
    for &principal in &principals {
        let delegates: Vec<(Uuid,)> = sqlx::query_as(
            "SELECT to_user FROM approval_delegation \
             WHERE from_user = $1 AND NOT is_deleted \
               AND valid_from <= NOW() AND valid_to > NOW() \
               AND (scope = 'all' OR scope = $2)",
        )
        .bind(principal)
        .bind(action_type)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        for (delegate,) in delegates {
            if delegate == requested_by {
                // D-421: never let a delegation reach the requester — the
                // eligible set stays exactly as if this delegation didn't
                // exist, rather than silently widening self-approval.
                continue;
            }
            delegate_of.entry(delegate).or_insert(principal);
            if !allowed.contains(&delegate) {
                allowed.push(delegate);
            }
        }
    }

    Ok((principals.len(), principals, allowed, delegate_of))
}

/// The slot a decider fills (BAP-D2): a named principal of the step always
/// decides in their *own* slot, even when another principal has also
/// delegated to them — only a decider who is not themselves a principal
/// stands in for someone (`on_behalf_of`). Stamping a principal's own
/// decision into the delegating principal's slot would leave their own slot
/// unfillable and an `all` step unable to ever close.
fn decider_on_behalf_of(
    decider_id: Uuid,
    principals: &[Uuid],
    delegate_of: &HashMap<Uuid, Uuid>,
) -> Option<Uuid> {
    if principals.contains(&decider_id) {
        None
    } else {
        delegate_of.get(&decider_id).copied()
    }
}

/// The plan-aware counterpart of a caller invoking `attome_approval::decide`
/// directly: resolves `request`'s *current* step's eligible approvers
/// (including delegation) and calls `attome_approval::decide_step` with them.
/// Only valid when `request.plan` is `Some` — `attome-server`'s decide handler
/// is the one that already branched on that before calling this.
pub async fn decide_request_step(
    state: &EngineState,
    request: &ApprovalRequest,
    decider_id: Uuid,
    decision: Decision,
    expected_row_version: i64,
) -> Result<ApprovalRequest, AppError> {
    decide_request_step_with(
        state,
        request,
        decider_id,
        decision,
        expected_row_version,
        None,
        &attome_db::NoHook,
    )
    .await
}

/// [`decide_request_step`] with the approver's optional decision `comment`
/// and a [`attome_db::BeforeCommit`] hook, both passed through to
/// `attome_approval::decide_step_with` (audit plan 3.6).
pub async fn decide_request_step_with(
    state: &EngineState,
    request: &ApprovalRequest,
    decider_id: Uuid,
    decision: Decision,
    expected_row_version: i64,
    comment: Option<&str>,
    hook: &dyn attome_db::BeforeCommit<ApprovalRequest>,
) -> Result<ApprovalRequest, AppError> {
    decide_request_step_with_evidence(
        state,
        request,
        decider_id,
        decision,
        expected_row_version,
        comment,
        &attome_approval::GrantEvidence::default(),
        hook,
    )
    .await
}

/// [`decide_request_step_with`] storing `grant`'s attachments and evidence
/// on the grant row (Z10-T9).
#[allow(clippy::too_many_arguments)]
pub async fn decide_request_step_with_evidence(
    state: &EngineState,
    request: &ApprovalRequest,
    decider_id: Uuid,
    decision: Decision,
    expected_row_version: i64,
    comment: Option<&str>,
    grant: &attome_approval::GrantEvidence,
    hook: &dyn attome_db::BeforeCommit<ApprovalRequest>,
) -> Result<ApprovalRequest, AppError> {
    let plan = request.plan.as_ref().ok_or_else(|| {
        AppError::internal("decide_request_step called on a request with no plan")
    })?;
    let step_index = usize::try_from(request.step).map_err(AppError::internal)?;
    let step = plan.steps.get(step_index).ok_or_else(|| {
        AppError::internal("approval request step index out of range for its own plan")
    })?;
    // Z10-T3: a parallel group's branches are decided at once, each by its
    // own approvers. The decider decides the first branch they may decide;
    // the other branches' populations let the stage close only when each
    // has what it needs.
    let stage = plan.active_stage(step_index, &request.skipped_steps);
    if stage.len() > 1 {
        let mut branches = Vec::with_capacity(stage.len());
        for &index in &stage {
            branches.push((
                index,
                resolve_step_approvers(state, &plan.steps[index], request).await?,
            ));
        }
        if let Some((index, (population, principals, allowed, delegate_of))) = branches
            .iter()
            .find(|(_, (_, _, allowed, _))| allowed.contains(&decider_id))
        {
            let on_behalf_of = decider_on_behalf_of(decider_id, principals, delegate_of);
            let siblings: Vec<(i32, usize)> = branches
                .iter()
                .filter(|(other, _)| other != index)
                .map(|(other, (population, ..))| {
                    i32::try_from(*other)
                        .map(|other| (other, *population))
                        .map_err(AppError::internal)
                })
                .collect::<Result<_, _>>()?;
            return attome_approval::decide_stage_step_with_evidence(
                &state.base.db,
                request.id,
                i32::try_from(*index).map_err(AppError::internal)?,
                decider_id,
                on_behalf_of,
                allowed,
                *population,
                &siblings,
                decision,
                expected_row_version,
                comment,
                grant,
                hook,
            )
            .await;
        }
    }
    let (population, principals, allowed, delegate_of) =
        resolve_step_approvers(state, step, request).await?;
    let on_behalf_of = decider_on_behalf_of(decider_id, &principals, &delegate_of);
    attome_approval::decide_step_with_evidence(
        &state.base.db,
        request.id,
        decider_id,
        on_behalf_of,
        &allowed,
        population,
        decision,
        expected_row_version,
        comment,
        grant,
        hook,
    )
    .await
}

/// Z10-T9: verifies a decider's national-ID signature on a decision. No
/// provider ships yet; one is installed with [`install_signature_verifier`].
pub trait SignatureVerifier: Send + Sync {
    /// Checks `signature_ref` for `decider` deciding `request_id`; the
    /// signature evidence to store on the grant.
    fn verify<'a>(
        &'a self,
        request_id: Uuid,
        decider: Uuid,
        signature_ref: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, AppError>> + Send + 'a>>;
}

static SIGNATURE_VERIFIER: std::sync::OnceLock<std::sync::Arc<dyn SignatureVerifier>> =
    std::sync::OnceLock::new();

/// Installs the process's signature provider, once at boot; `false` when one
/// was already installed (the first stays).
pub fn install_signature_verifier(verifier: std::sync::Arc<dyn SignatureVerifier>) -> bool {
    SIGNATURE_VERIFIER.set(verifier).is_ok()
}

/// The installed signature provider, if any.
pub fn signature_verifier() -> Option<&'static std::sync::Arc<dyn SignatureVerifier>> {
    SIGNATURE_VERIFIER.get()
}

/// The message a plan asking for signatures gets while no provider is
/// installed.
pub const NO_SIGNATURE_PROVIDER: &str = "no national-ID signature provider is installed";

/// Backs `POST /api/v1/admin/approvals/{id}/delegate` — lets `from_user`
/// (who must actually be a *named* approver on `request`'s current step, not
/// merely a delegate themselves — delegation is one hop, not a chain) hand
/// their standing on this one request's `action_type` to `to_user`, for the
/// rest of this request's window unless `valid_to` narrows it. Returns the
/// new `approval_delegation` row's id.
pub async fn create_request_delegation(
    state: &EngineState,
    request: &ApprovalRequest,
    from_user: Uuid,
    to_user: Uuid,
    valid_to: Option<DateTime<Utc>>,
) -> Result<Uuid, AppError> {
    if from_user == to_user {
        return Err(AppError::Validation(
            "cannot delegate to yourself".to_string(),
        ));
    }
    if to_user == request.requested_by {
        return Err(AppError::Validation(
            "cannot delegate approval authority to this request's own requester".to_string(),
        ));
    }
    let plan = request.plan.as_ref().ok_or_else(|| {
        AppError::Validation("this request has no policy plan to delegate on".to_string())
    })?;
    let step_index = usize::try_from(request.step).map_err(AppError::internal)?;
    let step = plan.steps.get(step_index).ok_or_else(|| {
        AppError::internal("approval request step index out of range for its own plan")
    })?;
    let (_population, principals, _allowed, _delegate_of) =
        resolve_step_approvers(state, step, request).await?;
    if !principals.contains(&from_user) {
        return Err(AppError::Forbidden);
    }

    let valid_to = valid_to.unwrap_or(request.expires_at);
    let id = Uuid::now_v7();
    // D-541 rule 4 / D-062: delegating approval standing changes who may
    // authorize an action, so the grant and its `Access` + `Grant` event
    // commit together.
    let mut tx = crate::security::SecurityTx::begin(
        state,
        crate::security::SecurityEvent::new(
            crate::security::MandatoryCategory::Access,
            AuditOperation::Grant,
            from_user,
            "approval_delegation",
            Some(id),
        )
        .named(request.action_type.clone())
        .comment(format!(
            "approval standing on request {} delegated by {from_user} to {to_user} until {valid_to}",
            request.id
        )),
    )
    .await?;
    sqlx::query(
        "INSERT INTO approval_delegation \
             (id, from_user, to_user, valid_from, valid_to, scope, created_by) \
         VALUES ($1, $2, $3, NOW(), $4, $5, $2)",
    )
    .bind(id)
    .bind(from_user)
    .bind(to_user)
    .bind(valid_to)
    .bind(&request.action_type)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    tx.commit().await?;
    Ok(id)
}

/// Z10-T7: hands all of `from_user`'s approval standing to `to_user` for an
/// absence, from `valid_from` to `valid_to`. `source` is `out_of_office` (the
/// signed-in user's own `PUT /api/v1/approvals/out-of-office`) or `leave`:
/// W6 calls this with `leave` when a leave request is approved, so
/// approvals keep moving while the approver is away. An earlier delegation
/// of the same user and source that overlaps the new window is ended
/// (soft-deleted) in the same transaction as the insert and the `Access` +
/// `Grant` event. Returns the new delegation's id.
pub async fn upsert_absence_delegation(
    state: &EngineState,
    from_user: Uuid,
    to_user: Uuid,
    valid_from: DateTime<Utc>,
    valid_to: DateTime<Utc>,
    source: &str,
) -> Result<Uuid, AppError> {
    if from_user == to_user {
        return Err(AppError::Validation(
            "cannot delegate to yourself".to_string(),
        ));
    }
    if valid_to <= valid_from {
        return Err(AppError::Validation(
            "valid_to must be after valid_from".to_string(),
        ));
    }
    if !matches!(source, "leave" | "out_of_office") {
        return Err(AppError::Validation(format!(
            "unknown delegation source {source:?}"
        )));
    }
    let live: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM user_account          WHERE id = $1 AND (is_active IS NULL OR is_active = true))",
    )
    .bind(to_user)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if !live {
        return Err(AppError::Validation(
            "the delegate is not an active user".to_string(),
        ));
    }

    let id = Uuid::now_v7();
    let mut tx = crate::security::SecurityTx::begin(
        state,
        SecurityEvent::new(
            MandatoryCategory::Access,
            AuditOperation::Grant,
            from_user,
            "approval_delegation",
            Some(id),
        )
        .named(format!("absence:{source}"))
        .comment(format!(
            "approval standing of {from_user} delegated to {to_user} from {valid_from} to              {valid_to} ({source})"
        )),
    )
    .await?;
    sqlx::query(
        "UPDATE approval_delegation SET is_deleted = true          WHERE from_user = $1 AND source = $2 AND NOT is_deleted            AND valid_from < $4 AND valid_to > $3",
    )
    .bind(from_user)
    .bind(source)
    .bind(valid_from)
    .bind(valid_to)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    sqlx::query(
        "INSERT INTO approval_delegation              (id, from_user, to_user, valid_from, valid_to, scope, created_by, source)          VALUES ($1, $2, $3, $4, $5, 'all', $2, $6)",
    )
    .bind(id)
    .bind(from_user)
    .bind(to_user)
    .bind(valid_from)
    .bind(valid_to)
    .bind(source)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    tx.commit().await?;
    Ok(id)
}

/// Z10-T7: ends `from_user`'s current and future absence delegations of
/// `source`, with an `Access` + `Revoke` event in the same transaction.
/// Returns how many were ended.
pub async fn end_absence_delegation(
    state: &EngineState,
    from_user: Uuid,
    source: &str,
) -> Result<u64, AppError> {
    let mut tx = crate::security::SecurityTx::begin(
        state,
        SecurityEvent::new(
            MandatoryCategory::Access,
            AuditOperation::Revoke,
            from_user,
            "approval_delegation",
            None,
        )
        .named(format!("absence:{source}"))
        .comment(format!(
            "absence delegation ({source}) of {from_user} ended"
        )),
    )
    .await?;
    let ended = sqlx::query(
        "UPDATE approval_delegation SET is_deleted = true          WHERE from_user = $1 AND source = $2 AND NOT is_deleted AND valid_to > NOW()",
    )
    .bind(from_user)
    .bind(source)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    tx.commit().await?;
    Ok(ended)
}

/// Applies one due step timeout and writes the matching audit event — the
/// audit-aware wrapper around `attome_approval::apply_step_timeout_with`, which
/// has no audit-writing capability of its own (base layer, guidelines §1).
/// Reused by `attome_notification::poller`'s tick (M51's escalation sweep) so
/// approval-plan timeouts ride the same periodic scanner notification
/// escalation already does, rather than a second background-task system
/// (guidelines §13).
///
/// D-545 / BAP-6b: the event is written through a `BeforeCommit` hook, so it
/// commits **inside** the timeout's own transaction or not at all (D-062).
/// Before this, the event was written after the timeout committed and a
/// failure was only logged, leaving an automatic approval with no audit
/// trail.
///
/// Returns `Ok(None)` when nothing was due (already covered by
/// `attome_approval::apply_step_timeout`'s own doc comment). On `Escalated`,
/// also returns the resolved ids of the step's eligible approvers so the
/// caller — which actually owns a notification-send API, this crate
/// deliberately does not — knows who to notify. An `Expired` outcome (BAP-6a)
/// is reported the same way any automatic decision is: nothing to send, its
/// event already written.
pub async fn apply_and_audit_step_timeout(
    state: &EngineState,
    request_id: Uuid,
) -> Result<Option<(ApprovalRequest, attome_approval::TimeoutOutcome, Vec<Uuid>)>, AppError> {
    apply_and_audit_step_timeout_with(state, request_id, &attome_db::NoHook).await
}

/// [`apply_and_audit_step_timeout`] with a caller-owned hook that runs in the
/// same transaction, after the audit event. BAP-11b: the sweep enqueues the
/// auto-approved request's execution job here, so the approval and the job
/// that carries it out commit together or not at all — this crate cannot
/// enqueue it itself without a attome-jobs dependency it has no other use for.
pub async fn apply_and_audit_step_timeout_with(
    state: &EngineState,
    request_id: Uuid,
    extra: &dyn attome_db::BeforeCommit<(ApprovalRequest, attome_approval::TimeoutOutcome)>,
) -> Result<Option<(ApprovalRequest, attome_approval::TimeoutOutcome, Vec<Uuid>)>, AppError> {
    apply_and_audit_step_timeout_due(state, request_id, extra, &attome_approval::wall_clock_due)
        .await
}

/// Z10-T8: [`apply_and_audit_step_timeout_with`] with the step's due time
/// from `due` (the sweep passes business hours through the deployment
/// calendar, [`step_due_at`]).
pub async fn apply_and_audit_step_timeout_due(
    state: &EngineState,
    request_id: Uuid,
    extra: &dyn attome_db::BeforeCommit<(ApprovalRequest, attome_approval::TimeoutOutcome)>,
    due: &attome_approval::StepDue<'_>,
) -> Result<Option<(ApprovalRequest, attome_approval::TimeoutOutcome, Vec<Uuid>)>, AppError> {
    // The event names the request's organization, and the hook cannot look
    // it up itself: it runs on the timeout's own connection, inside its
    // transaction (guidelines §4). One cheap read before that transaction
    // opens, exactly as the old after-the-fact write did.
    let existing = attome_approval::get(&state.base.db, request_id).await?;
    let (_discarded_ctx, organization_ref) = fetch_audit_ctx(state, existing.requested_by).await;

    // D-545 / BAP-6b: the timeout's audit event goes through a
    // `BeforeCommit` hook, so it commits with the status change or not at
    // all. It used to be written after the timeout committed, with a failure
    // only logged — an automatic approval (or an escalation) with no audit
    // trail. The hook's value carries the outcome as well as the request,
    // because an escalated step and an auto-decided one are different
    // operations.
    //
    // The actor stays `POLICY_ACTOR_ID` (nil), this crate's sentinel for a
    // decision with no human behind it; a reader shows it as "policy".
    let audit = AuditHook::new(
        audit_service(state),
        move |committed: &(ApprovalRequest, attome_approval::TimeoutOutcome)| {
            let (request, outcome) = committed;
            let (operation, outcome_word) = match outcome {
                attome_approval::TimeoutOutcome::Escalated => {
                    (AuditOperation::Escalated, "escalated")
                }
                attome_approval::TimeoutOutcome::AutoApproved => {
                    (AuditOperation::Approved, "auto-approved")
                }
                attome_approval::TimeoutOutcome::AutoRejected => {
                    (AuditOperation::Rejected, "auto-rejected")
                }
                // BAP-6a: the request was past its backstop, so the timeout
                // expired it instead of deciding it.
                attome_approval::TimeoutOutcome::Expired => (AuditOperation::Closed, "expired"),
            };
            vec![HookEvent::Security(
                SecurityEvent::new(
                    MandatoryCategory::Security,
                    operation,
                    attome_approval::POLICY_ACTOR_ID,
                    "approval_request",
                    Some(request.id),
                )
                .named(request.action_type.clone())
                .comment(format!(
                    "four-eyes approval request {} step {} {outcome_word} on SLA timeout \
                     (decided_by=policy)",
                    request.id, request.step
                ))
                .source(AuditSource::BackgroundJob)
                .organization(organization_ref),
            )]
        },
    );

    let Some((request, outcome)) = attome_approval::apply_step_timeout_due_at(
        &state.base.db,
        request_id,
        &attome_db::Chain(&audit, extra),
        &attome_types::SystemClock,
        due,
    )
    .await?
    else {
        return Ok(None);
    };

    // BAP-13 / BAP-F8: one point per automatic decision, labelled by
    // outcome. A policy timeout is the only automatic decider in the
    // platform, so this is the one place the counter can be incremented;
    // `Escalated` decides nothing and is deliberately not counted. A
    // decision the hook rolled back never reaches here, so the counter
    // tracks decisions that actually committed.
    match outcome {
        attome_approval::TimeoutOutcome::Escalated => {}
        attome_approval::TimeoutOutcome::AutoApproved => {
            metrics::counter!("approval_auto_decisions_total", "outcome" => "auto_approved")
                .increment(1);
        }
        attome_approval::TimeoutOutcome::AutoRejected => {
            metrics::counter!("approval_auto_decisions_total", "outcome" => "auto_rejected")
                .increment(1);
        }
        attome_approval::TimeoutOutcome::Expired => {
            metrics::counter!("approval_auto_decisions_total", "outcome" => "expired").increment(1);
        }
    }

    // Only an `Escalated` outcome has someone to notify, and only this
    // function can resolve who they are (approver resolution is this
    // crate's half of D-421's split). The audit event is already written —
    // inside the timeout's transaction — by the hook above.
    let mut notify_ids = Vec::new();
    if outcome == attome_approval::TimeoutOutcome::Escalated
        && let Some(plan) = &request.plan
    {
        let step_index = usize::try_from(request.step).unwrap_or(0);
        if let Some(step) = plan.steps.get(step_index)
            && let Ok((_pop, _principals, allowed, _delegate_of)) =
                resolve_step_approvers(state, step, &request).await
        {
            notify_ids = allowed;
        }
    }

    Ok(Some((request, outcome, notify_ids)))
}

// ── Z10-T11: recommendations ──────────────────────────────────────────────────

/// One recommendation on an approval request: approve or reject and why,
/// from an eligible approver or an agent acting for one. It decides nothing.
#[derive(Debug, Clone, PartialEq, serde::Serialize, sqlx::FromRow, utoipa::ToSchema)]
pub struct Recommendation {
    pub id: Uuid,
    pub request_id: Uuid,
    /// `approve` or `reject`.
    pub recommended: String,
    pub reasons: String,
    pub recommended_by: Uuid,
    /// The agent session that wrote it, when an agent did.
    pub agent_session: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

/// The most recommendations one request lists.
pub const MAX_RECOMMENDATIONS: i64 = 100;

/// Checks a recommendation and answers its trimmed reasons. Pure.
pub fn check_recommendation(recommended: &str, reasons: &str) -> Result<String, AppError> {
    if !matches!(recommended, "approve" | "reject") {
        return Err(AppError::Validation(
            "recommended is approve or reject".into(),
        ));
    }
    let reasons = reasons.trim();
    let n = reasons.chars().count();
    if n == 0 || n > 2000 {
        return Err(AppError::Validation(
            "reasons are 1 to 2000 characters".into(),
        ));
    }
    Ok(reasons.to_owned())
}

/// Stores a recommendation by `by` (eligibility is the caller's to check)
/// with its BusinessEvent, in one transaction. Inside an agent's scope the
/// session is recorded too.
pub async fn record_recommendation(
    state: &EngineState,
    request_id: Uuid,
    by: Uuid,
    recommended: &str,
    reasons: &str,
) -> Result<Recommendation, AppError> {
    let reasons = check_recommendation(recommended, reasons)?;
    let agent_session = attome_core::agent_scope::current().map(|a| a.session_id);
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let row: Recommendation = sqlx::query_as(
        "INSERT INTO approval_recommendation \
             (request_id, recommended, reasons, recommended_by, agent_session) \
         VALUES ($1, $2, $3, $4, $5) \
         RETURNING id, request_id, recommended, reasons, recommended_by, agent_session, created_at",
    )
    .bind(request_id)
    .bind(recommended)
    .bind(&reasons)
    .bind(by)
    .bind(agent_session)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    crate::business::write_business_event_in_tx(
        &mut tx,
        &crate::audit_service(state),
        crate::business::BusinessEvent::new(
            "approval_request",
            request_id,
            crate::AuditOperation::Create,
            "approval.recommendation",
            by,
        )
        .comment(format!("recommended {recommended}")),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(row)
}

/// A request's recommendations, oldest first.
pub async fn recommendations(
    state: &EngineState,
    request_id: Uuid,
) -> Result<Vec<Recommendation>, AppError> {
    sqlx::query_as(
        "SELECT id, request_id, recommended, reasons, recommended_by, agent_session, created_at \
           FROM approval_recommendation WHERE request_id = $1 \
          ORDER BY created_at, id LIMIT $2",
    )
    .bind(request_id)
    .bind(MAX_RECOMMENDATIONS)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// Z10-T11: whether the caller is an agent and the request's current step
/// must be decided by a person.
pub fn agent_blocked_from(request: &ApprovalRequest) -> bool {
    attome_core::agent_scope::current().is_some()
        && request
            .plan
            .as_ref()
            .and_then(|plan| {
                usize::try_from(request.step)
                    .ok()
                    .and_then(|i| plan.steps.get(i))
            })
            .is_some_and(|step| step.extras.requires_human)
}

#[cfg(test)]
mod condition_permits_tests {
    use super::*;

    #[test]
    fn no_condition_always_permits() {
        assert!(condition_permits(None, &serde_json::json!({})));
    }

    #[test]
    fn a_true_condition_permits() {
        let payload = serde_json::json!({ "amount": 15000.0 });
        assert!(condition_permits(Some("amount > 10000"), &payload));
    }

    #[test]
    fn a_false_condition_does_not_permit() {
        let payload = serde_json::json!({ "amount": 500.0 });
        assert!(!condition_permits(Some("amount > 10000"), &payload));
    }

    /// A write-off sends its amount as text; before, that condition could not
    /// be worked out, so every amount asked for approval.
    #[test]
    fn an_amount_written_as_text_is_compared_as_a_number() {
        let says = |amount: &str| {
            condition_permits(
                Some("amount > 10000 and kind == \"write_off\""),
                &serde_json::json!({ "amount": amount, "kind": "write_off" }),
            )
        };
        assert!(says("12500.00"));
        assert!(!says("500.00"));
        assert!(!says("-12500.00"));
        // Not a plain number: nobody can say, so approval is still asked for.
        for unclear in ["", "1e2", "1,250.00", "500 SAR", ".", "5.", "NaN"] {
            assert!(says(unclear), "{unclear:?}");
        }
    }

    /// A text that happens to be all digits stays a text where the condition
    /// reads it as one.
    #[test]
    fn a_number_in_a_text_stays_a_text_when_the_condition_reads_it_so() {
        let payload = serde_json::json!({ "branch": "0042" });
        assert!(condition_permits(Some("branch == \"0042\""), &payload));
        assert!(!condition_permits(Some("branch == \"0043\""), &payload));
    }

    #[test]
    fn an_empty_condition_is_none() {
        assert!(condition_permits(Some("  "), &serde_json::json!({})));
    }

    #[test]
    fn a_condition_referencing_a_missing_field_fails_closed_to_permit() {
        // `amount` is absent from the payload -> compile fails
        // (`UnknownField`) -> fail closed -> still gated.
        let payload = serde_json::json!({ "other_field": "x" });
        assert!(condition_permits(Some("amount > 10000"), &payload));
    }

    #[test]
    fn a_syntactically_invalid_condition_fails_closed_to_permit() {
        let payload = serde_json::json!({});
        assert!(condition_permits(Some("amount >>> 10000"), &payload));
    }

    #[test]
    fn a_non_bool_condition_result_fails_closed_to_permit() {
        let payload = serde_json::json!({ "amount": 42.0 });
        assert!(condition_permits(Some("amount"), &payload));
    }

    #[test]
    fn string_and_bool_payload_fields_are_usable_too() {
        let payload = serde_json::json!({ "kind": "erasure", "urgent": true });
        assert!(condition_permits(
            Some("kind == \"erasure\" and urgent"),
            &payload
        ));
        assert!(!condition_permits(
            Some("kind == \"erasure\" and urgent"),
            &serde_json::json!({ "kind": "erasure", "urgent": false })
        ));
    }
}

#[cfg(test)]
mod step_due_tests {
    use super::*;
    use attome_calendar::{BusinessCalendar, TimeRange};
    use chrono::{TimeZone, Weekday};

    fn step(business_hours: bool) -> ApprovalStep {
        let mut step: ApprovalStep = serde_json::from_value(serde_json::json!({
            "mode": "any", "approvers": ["user:a"], "sla_minutes": 120,
        }))
        .unwrap();
        step.extras.reminder_minutes = Some(60);
        step.extras.business_hours = business_hours;
        step
    }

    #[test]
    fn step_due_at_skips_weekend() {
        let mon_fri = [
            Weekday::Mon,
            Weekday::Tue,
            Weekday::Wed,
            Weekday::Thu,
            Weekday::Fri,
        ];
        let calendar = BusinessCalendar::simple(
            chrono_tz::UTC,
            mon_fri.into_iter().collect(),
            TimeRange::new(9 * 60, 17 * 60),
        )
        .unwrap();
        // Friday 16:30: half an hour on Friday, the rest on Monday morning.
        let started = Utc.with_ymd_and_hms(2026, 10, 23, 16, 30, 0).unwrap();
        assert_eq!(
            step_due_at(&step(true), started, 60, Some(&calendar)).unwrap(),
            Utc.with_ymd_and_hms(2026, 10, 26, 9, 30, 0).unwrap()
        );
        // Wall-clock when the step does not count business hours.
        assert_eq!(
            step_due_at(&step(false), started, 60, Some(&calendar)).unwrap(),
            Utc.with_ymd_and_hms(2026, 10, 23, 17, 30, 0).unwrap()
        );
        // No calendar: refused, never wall-clock (D-517).
        assert!(matches!(
            step_due_at(&step(true), started, 60, None),
            Err(StepDueError::CalendarUnresolved)
        ));
    }
}

#[cfg(test)]
mod skipped_steps_tests {
    use super::*;

    fn plan(conditions: &[Option<&str>]) -> ApprovalPlan {
        let steps = conditions
            .iter()
            .map(|c| {
                let mut step: attome_approval::ApprovalStep =
                    serde_json::from_value(serde_json::json!({
                        "mode": "any", "approvers": ["user:a"], "sla_minutes": 60,
                    }))
                    .unwrap();
                step.extras.skip_unless = c.map(str::to_owned);
                step
            })
            .collect();
        ApprovalPlan { steps }
    }

    #[test]
    fn skip_unless_false_skips_step() {
        let payload = serde_json::json!({ "amount": 500.0 });
        let p = plan(&[None, Some("amount > 10000"), Some("amount > 100")]);
        assert_eq!(skipped_steps(&p, &payload), vec![1]);
    }

    #[test]
    fn broken_skip_condition_keeps_step() {
        let payload = serde_json::json!({ "amount": 500.0 });
        let p = plan(&[
            Some("missing_field > 1"),
            Some("amount >>> 1"),
            Some("amount"),
        ]);
        assert!(skipped_steps(&p, &payload).is_empty());
    }
}

#[cfg(test)]
mod decider_slot_tests {
    use super::*;

    /// BAP-D2: on an `all` step {A, B} where B delegated to A, A's own
    /// decision fills A's slot, never B's.
    #[test]
    fn a_principal_who_is_also_a_delegate_decides_in_their_own_slot() {
        let a = Uuid::now_v7();
        let b = Uuid::now_v7();
        let d = Uuid::now_v7();
        let principals = [a, b];
        let delegate_of = HashMap::from([(a, b), (d, b)]);
        assert_eq!(decider_on_behalf_of(a, &principals, &delegate_of), None);
        assert_eq!(decider_on_behalf_of(b, &principals, &delegate_of), None);
        // A non-principal delegate still stands in for their principal.
        assert_eq!(decider_on_behalf_of(d, &principals, &delegate_of), Some(b));
        // Someone neither: no slot of their own to stand in for.
        assert_eq!(
            decider_on_behalf_of(Uuid::now_v7(), &principals, &delegate_of),
            None
        );
    }
}

#[cfg(test)]
mod backstop_ttl_tests {
    use super::*;

    fn step(sla_minutes: Option<i64>) -> ApprovalStep {
        ApprovalStep {
            mode: attome_approval::StepMode::Any,
            threshold: None,
            approvers: vec!["user:a".to_string()],
            sla_minutes,
            on_timeout: attome_approval::OnTimeout::Escalate,
            extras: Default::default(),
        }
    }

    #[test]
    fn a_normal_plan_sums_its_steps_and_the_default_and_slack() {
        const DEFAULT_STEP_MINUTES: i64 = 7 * 24 * 60;
        const SLACK_MINUTES: i64 = 24 * 60;
        let plan = ApprovalPlan {
            steps: vec![step(Some(60)), step(None)],
        };
        assert_eq!(
            plan_backstop_ttl(&plan),
            chrono::Duration::minutes(60 + DEFAULT_STEP_MINUTES + SLACK_MINUTES)
        );
    }

    /// BAP-16: a plan whose SLAs sum past chrono's range saturates instead of
    /// panicking (the old `sum::<i64>()` + `Duration::minutes` did both).
    /// `submit_with_plan` then maps the result through `checked_add_signed`,
    /// so the caller sees a 422, never a 500 from a `CatchPanic`.
    #[test]
    fn an_enormous_plan_saturates_instead_of_panicking() {
        let plan = ApprovalPlan {
            steps: (0..attome_approval::MAX_PLAN_STEPS + 4)
                .map(|_| step(Some(i64::MAX)))
                .collect(),
        };
        assert_eq!(plan_backstop_ttl(&plan), chrono::Duration::MAX);
    }
}

#[cfg(test)]
mod recommendation_tests {
    use super::*;

    #[test]
    fn recommendation_needs_a_verdict_and_reasons() {
        assert_eq!(
            check_recommendation("approve", "  within budget  ").unwrap(),
            "within budget"
        );
        assert!(check_recommendation("maybe", "x").is_err());
        assert!(check_recommendation("reject", "   ").is_err());
        assert!(check_recommendation("reject", &"x".repeat(2001)).is_err());
    }
}
