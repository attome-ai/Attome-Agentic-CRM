//! Consent Management (M24, D-428) — the workflow endpoints
//! `entity_crud`'s generic `/api/v1/audit_consent[/…]` cannot express on its
//! own: staff writing down that somebody gave or withdrew consent (always a
//! NEW row, never an UPDATE — D-428), and an anonymous capture endpoint for
//! public web forms. Ordinary reads, and an import of consents given
//! elsewhere, work through the generic entity API once `consent_seed::seed`
//! registers the entity — nothing here duplicates that.
//!
//! `grant` and `withdraw` are authenticated (D-428: a deliberate,
//! attributable act, same posture as every other mutation on this
//! platform). They exist beside the generic create because a consent names
//! the person by a protected field (`subject_reference`), which somebody who
//! records consents need not be allowed to write in general, and because the
//! record and the ledger every sender asks (`crate::consent`) are written in
//! one transaction. `capture` is the one genuinely public, anonymous route
//! this crate mounts — see its own doc comment for the bypass/CSRF/rate-limit
//! reasoning. What a person allows is read in [`crate::consent_status`].

use attome_core::{EngineState, quote_ident};
use attome_db::DbPool;
use attome_server::authz::{Authorized, Privilege, PrivilegeKey};
use attome_server::security::SecurityContext;
use attome_types::{AppError, ErrorResponse, FieldError};
use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

const CONSENT_ENTITY: &str = "audit_consent";

/// `audit_consent.read`: may see what people consented to.
#[derive(Debug)]
pub struct ConsentRead;

impl PrivilegeKey for ConsentRead {
    const KEY: &'static str = "audit_consent.read";
}

/// `audit_consent.create`: may write down that somebody gave or withdrew
/// consent.
#[derive(Debug)]
pub struct ConsentCreate;

impl PrivilegeKey for ConsentCreate {
    const KEY: &'static str = "audit_consent.create";
}

async fn purpose_id_by_key(db: &DbPool, key: &str) -> Result<Uuid, AppError> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM audit_consent_purpose WHERE key = $1 AND is_active IS NOT FALSE",
    )
    .bind(key)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?
    .ok_or_else(|| AppError::Validation(format!("unknown consent purpose key: {key}")))
}

fn require_non_empty(field: &str, value: &str) -> Result<(), AppError> {
    if value.trim().is_empty() {
        Err(AppError::Validation(format!("{field} is required")))
    } else {
        Ok(())
    }
}

#[derive(Serialize, ToSchema)]
struct ConsentRow {
    id: Uuid,
    status: String,
    /// E27-T3: what became of a captured grant in the consent ledger, when
    /// the form named a contact, lead or account.
    #[serde(skip_serializing_if = "Option::is_none")]
    ledger: Option<crate::double_opt_in::CaptureOutcome>,
}

// ── Grant and withdraw ───────────────────────────────────────────────────

/// What staff write down about one person and one purpose.
#[derive(Deserialize, ToSchema)]
struct RecordConsentBody {
    purpose_key: String,
    /// What the person is known by, usually an email address. May be left
    /// out when a record is named: the reference last written down for that
    /// record is taken, else its own email address or phone number.
    #[serde(default)]
    subject_reference: Option<String>,
    /// The type of the record the consent is about (`contact`). Without a
    /// record the consent is only kept: nothing is sent because of it.
    #[serde(default)]
    regarding_entity: Option<String>,
    /// The id of that record.
    #[serde(default)]
    regarding_id: Option<Uuid>,
    /// How this is known: a signed form, a phone call.
    #[serde(default)]
    evidence: Option<String>,
    /// E27-T1: the channel the consent is for (`any` when absent): `email`,
    /// `sms`, `whatsapp`, `phone` or `ads`.
    #[serde(default)]
    channel: Option<String>,
    /// When it was given or withdrawn, for one written down later; now when
    /// absent. Not in the future.
    #[serde(default)]
    occurred_at: Option<DateTime<Utc>>,
}

fn refused(field: &str, code: &str, message: &str) -> AppError {
    AppError::FieldValidation(vec![FieldError {
        field: field.to_owned(),
        code: code.to_owned(),
        message: message.to_owned(),
    }])
}

/// The channel a consent is for: `any` unless one is named. Pure.
fn channel_of(given: Option<&str>) -> Result<&str, AppError> {
    match given.map(str::trim).filter(|channel| !channel.is_empty()) {
        None => Ok("any"),
        Some(channel) if crate::consent::CHANNELS.contains(&channel) => Ok(channel),
        Some(_) => Err(refused(
            "channel",
            "unknown_channel",
            "channel is any, email, sms, whatsapp, phone or ads",
        )),
    }
}

/// When a consent was given or withdrawn: now unless a day is named. A date
/// in the future is refused: it would outlast every change until then. Pure.
fn moment_of(given: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Result<DateTime<Utc>, AppError> {
    match given {
        None => Ok(now),
        Some(at) if at <= now => Ok(at),
        // A clock a little ahead of the server's is not the future.
        Some(at) if at <= now + chrono::Duration::minutes(5) => Ok(now),
        Some(_) => Err(refused(
            "occurred_at",
            "in_the_future",
            "a consent is written down once it was given or withdrawn, not before",
        )),
    }
}

/// A record the caller may read, by its type and id; 404 for any other, also
/// for a type there is not.
pub(crate) async fn visible_record(
    state: &EngineState,
    ctx: &SecurityContext,
    entity: &str,
    id: Uuid,
) -> Result<(String, Uuid), AppError> {
    let entity = entity.trim();
    if !attome_records::entity_crud::referenced_record_visible(state, ctx, entity, id).await? {
        return Err(AppError::NotFound);
    }
    // Whoever may read everything is told yes for an id that nothing has.
    let (_, entity, _, is_append_only) =
        attome_records::entity_crud::resolve_entity(state, entity).await?;
    attome_records::entity_crud::timeline::require_live_record(state, &entity, is_append_only, id)
        .await?;
    Ok((entity, id))
}

/// The record a consent is about, when one is named; 404 unless the caller
/// may read it.
async fn named_record(
    state: &EngineState,
    ctx: &SecurityContext,
    entity: Option<&str>,
    id: Option<Uuid>,
) -> Result<Option<(String, Uuid)>, AppError> {
    let (entity, id) = match (
        entity.map(str::trim).filter(|entity| !entity.is_empty()),
        id,
    ) {
        (None, None) => return Ok(None),
        (Some(entity), Some(id)) => (entity, id),
        (None, Some(_)) => {
            return Err(refused(
                "regarding_entity",
                "required",
                "name the type of the record as well as its id",
            ));
        }
        (Some(_), None) => {
            return Err(refused(
                "regarding_id",
                "required",
                "name the id of the record as well as its type",
            ));
        }
    };
    visible_record(state, ctx, entity, id).await.map(Some)
}

/// The fields a record's person is known by, the best one first.
const KNOWN_BY: [&str; 4] = ["email", "mobile_phone", "mobile", "phone"];

/// What the person behind a record is known by: the reference last written
/// down for it, else its own email address or phone number, else its id. It
/// goes into the consent record, where it is protected like every other
/// reference; the caller, who may not be allowed to read it, is not told.
async fn reference_of(state: &EngineState, entity: &str, id: Uuid) -> Result<String, AppError> {
    let db = &state.base.db;
    let last: Option<String> = sqlx::query_scalar(
        "SELECT subject_reference FROM audit_consent \
          WHERE regarding_entity = $1 AND regarding_id = $2 AND subject_reference <> '' \
          ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(entity)
    .bind(id.to_string())
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    if let Some(last) = last {
        return Ok(last);
    }
    let known: Vec<&str> = {
        let entities = state.entities.load();
        let attrs = entities.get(entity).map(|meta| meta.attrs.as_slice());
        KNOWN_BY
            .iter()
            .filter(|name| {
                attrs.unwrap_or_default().iter().any(|attr| {
                    attr.logicalname == **name
                        && attome_records::attr_crypto::mode_for(attr).is_none()
                })
            })
            .copied()
            .collect()
    };
    if known.is_empty() {
        return Ok(id.to_string());
    }
    // The first of these fields that holds something, in their order. `t.*`
    // is the whole record even where one of its fields is called `t`.
    let own: Option<String> = sqlx::query_scalar(&format!(
        "SELECT trim(r.record ->> k.name) \
           FROM {} t CROSS JOIN LATERAL to_jsonb(t.*) AS r(record) \
                CROSS JOIN unnest($2::text[]) WITH ORDINALITY AS k(name, at) \
          WHERE t.id = $1 AND trim(r.record ->> k.name) <> '' \
          ORDER BY k.at LIMIT 1",
        quote_ident(entity),
    ))
    .bind(id)
    .bind(&known)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    Ok(own.unwrap_or_else(|| id.to_string()))
}

/// Writes down that a person gave (`grant`) or withdrew consent: the consent
/// record with its evidence, what it means for the ledger, and the audit
/// event, in one transaction.
async fn record_by_staff(
    state: &EngineState,
    ctx: &SecurityContext,
    body: &RecordConsentBody,
    grant: bool,
) -> Result<(StatusCode, Json<ConsentRow>), AppError> {
    require_non_empty("purpose_key", &body.purpose_key)?;
    let purpose_key = body.purpose_key.trim();
    let channel = channel_of(body.channel.as_deref())?;
    let occurred_at = moment_of(body.occurred_at, Utc::now())?;
    let purpose_id = purpose_id_by_key(&state.base.db, purpose_key).await?;
    let record = named_record(
        state,
        ctx,
        body.regarding_entity.as_deref(),
        body.regarding_id,
    )
    .await?;
    let given = body
        .subject_reference
        .as_deref()
        .map(str::trim)
        .filter(|reference| !reference.is_empty());
    let subject_reference = match (given, &record) {
        (Some(given), _) => given.to_owned(),
        (None, Some((entity, id))) => reference_of(state, entity, *id).await?,
        (None, None) => {
            return Err(refused(
                "subject_reference",
                "required",
                "name the person, or the record the consent is about",
            ));
        }
    };

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let row: (Uuid, String) = sqlx::query_as(
        "INSERT INTO audit_consent \
             (purpose_ref, regarding_entity, regarding_id, subject_reference, status, \
              granted_at, withdrawn_at, source, evidence, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'staff', $8, $9) \
         RETURNING id, status",
    )
    .bind(purpose_id)
    .bind(record.as_ref().map(|(entity, _)| entity))
    .bind(record.as_ref().map(|(_, id)| id.to_string()))
    .bind(&subject_reference)
    .bind(if grant { "granted" } else { "withdrawn" })
    .bind(grant.then_some(occurred_at))
    .bind((!grant).then_some(occurred_at))
    .bind(
        body.evidence
            .as_deref()
            .map(str::trim)
            .filter(|e| !e.is_empty()),
    )
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;

    if let Some((entity, id)) = record {
        crate::consent::record(
            &mut tx,
            &crate::consent::ConsentChange {
                subject_entity: entity,
                subject_id: id,
                purpose_key: purpose_key.to_owned(),
                channel: channel.to_owned(),
                grant,
                source: "staff".to_owned(),
                proof: serde_json::json!({ "audit_consent_id": row.0 }),
                occurred_at,
                recorded_by: Some(ctx.user_id),
            },
        )
        .await?;
    }

    let (operation, name) = if grant {
        (attome_audit::AuditOperation::Grant, "consent.grant")
    } else {
        (attome_audit::AuditOperation::Revoke, "consent.withdraw")
    };
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Security,
            operation,
            ctx.user_id,
            CONSENT_ENTITY,
            Some(row.0),
        )
        .named(name),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;

    Ok((
        StatusCode::CREATED,
        Json(ConsentRow {
            id: row.0,
            status: row.1,
            ledger: None,
        }),
    ))
}

/// Record a consent
///
/// Writes down that a person agreed to a purpose, on one channel or on all of them, with how that is
/// known. When it names a contact, lead or account, messages for the purpose may go to them from then
/// on. Written down later, it counts from the day it was given: a withdrawal since then stands.
/// Audited.
#[utoipa::path(
    post,
    path = "/api/v1/consents/grant",
    tag = "compliance",
    request_body = RecordConsentBody,
    responses(
        (status = 201, description = "Written down", body = ConsentRow),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks audit_consent.create", body = ErrorResponse),
        (status = 404, description = "No such record, or the caller may not read it", body = ErrorResponse),
        (status = 422, description = "Unknown purpose or channel, nobody named, or a date in the future", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Grant)])))),
)]
async fn grant_consent(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<ConsentCreate>>,
    Json(body): Json<RecordConsentBody>,
) -> Result<(StatusCode, Json<ConsentRow>), AppError> {
    record_by_staff(&state, &ctx, &body, true).await
}

/// Withdraw a consent
///
/// Writes down that a person no longer agrees to a purpose, on one channel or on all of them. Always a
/// record of its own: the one that kept the consent stays as it was (D-428). It needs no earlier
/// consent, since somebody may withdraw what they gave elsewhere. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/consents/withdraw",
    tag = "compliance",
    request_body = RecordConsentBody,
    responses(
        (status = 201, description = "Written down", body = ConsentRow),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks audit_consent.create", body = ErrorResponse),
        (status = 404, description = "No such record, or the caller may not read it", body = ErrorResponse),
        (status = 422, description = "Unknown purpose or channel, nobody named, or a date in the future", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Revoke)])))),
)]
async fn withdraw_consent(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<ConsentCreate>>,
    Json(body): Json<RecordConsentBody>,
) -> Result<(StatusCode, Json<ConsentRow>), AppError> {
    record_by_staff(&state, &ctx, &body, false).await
}

// ── Public capture ──────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
struct CaptureConsentBody {
    purpose_key: String,
    subject_reference: String,
    regarding_entity: Option<String>,
    regarding_id: Option<String>,
    evidence: Option<String>,
    /// E27-T3: the person's country (ISO code), for the double opt-in
    /// rule; the deployment's own country when unset.
    #[serde(default)]
    country: Option<String>,
    /// E27-T3: the channel consented to; `email` when unset.
    #[serde(default)]
    channel: Option<String>,
}

/// `POST /api/v1/consents/capture` — the platform's public, anonymous
/// consent-capture entry point for a customer's own web forms (a newsletter
/// signup checkbox, a cookie-preferences banner, …). Registered as an exact
/// `attome_server::middleware::bypass::EXACT_BYPASS_PATHS` entry, so it skips
/// authn/authz the same way `/api/v1/content/view` and
/// `/api/v1/service-portal/offerings` do.
///
/// CSRF is a non-issue here by construction, not by exemption: this route
/// never reads a session cookie (there is no `SecurityContext` for it to
/// act on), and the session/refresh cookies are `SameSite=Strict`
/// (`attome_auth::cookie::build`), so a browser never attaches either one to
/// a cross-site request in the first place — the same reasoning
/// `middleware::csrf::csrf_protect`'s own doc comment gives for every other
/// bypass-listed, non-session-acting route. It is therefore *not* added to
/// `CSRF_ENFORCED_BYPASS_PATHS` (that list is for the opposite case: a
/// bypass route that DOES act on a live cookie, e.g. logout/refresh).
///
/// Rate-limited like every other route (`middleware::rate_limit::rate_limit`
/// runs regardless of the bypass list) — see
/// `RATE_LIMIT_CATEGORIES`'s `consent_capture` entry — and additionally
/// covered by the coarse, pre-authn `pre_auth_rate_limit` IP backstop that
/// wraps the whole app before any body is read (`attome_server::app`), so an
/// abusive caller is throttled before this handler, or even the JSON body
/// extractor, ever runs.
#[utoipa::path(
    post,
    path = "/api/v1/consents/capture",
    tag = "compliance",
    request_body = CaptureConsentBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Grant)])))),
    responses(
        (status = 201, description = "Success", body = ConsentRow),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
        (status = 429, description = "Rate limited", body = ErrorResponse),
    ),
)]
async fn capture_consent(
    State(state): State<EngineState>,
    Json(body): Json<CaptureConsentBody>,
) -> Result<(StatusCode, Json<ConsentRow>), AppError> {
    require_non_empty("subject_reference", &body.subject_reference)?;
    require_non_empty("purpose_key", &body.purpose_key)?;
    let subject_reference = body.subject_reference.trim();
    let purpose_id = purpose_id_by_key(&state.base.db, body.purpose_key.trim()).await?;

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let row: (Uuid, String) = sqlx::query_as(
        "INSERT INTO audit_consent \
             (purpose_ref, regarding_entity, regarding_id, subject_reference, status, \
              granted_at, source, evidence) \
         VALUES ($1, $2, $3, $4, 'granted', NOW(), 'form', $5) \
         RETURNING id, status",
    )
    .bind(purpose_id)
    .bind(&body.regarding_entity)
    .bind(&body.regarding_id)
    .bind(subject_reference)
    .bind(&body.evidence)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;

    // E27-T3: a form naming a contact, lead or account puts the grant in
    // the consent ledger, or asks the person to confirm it first where their
    // country requires double opt-in.
    let subject = crate::consent::subject_of(
        body.regarding_entity.as_deref(),
        body.regarding_id.as_deref(),
    );
    let ledger = match subject {
        Some((entity, subject_id))
            if crate::preference_centre::SUBJECTS.contains(&entity.as_str()) =>
        {
            Some(
                crate::double_opt_in::capture_grant(
                    &state,
                    &mut tx,
                    &crate::double_opt_in::CapturedGrant {
                        subject_entity: entity,
                        subject_id,
                        purpose_key: body.purpose_key.trim().to_owned(),
                        channel: body.channel.clone().unwrap_or_else(|| "email".to_owned()),
                        email: Some(subject_reference.to_owned()),
                        country: body.country.clone(),
                    },
                )
                .await?,
            )
        }
        _ => None,
    };

    // No authenticated actor: this is the one genuinely public, anonymous
    // route in this crate (see module doc). `Uuid::nil()` per D-541 rule 6,
    // the same convention a failed, unauthenticated login uses.
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Security,
            attome_audit::AuditOperation::Grant,
            Uuid::nil(),
            CONSENT_ENTITY,
            Some(row.0),
        )
        .named("consent.capture"),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;

    Ok((
        StatusCode::CREATED,
        Json(ConsentRow {
            id: row.0,
            status: row.1,
            ledger,
        }),
    ))
}

/// Authenticated routes — mounted through the standard authn/authz/CSRF/
/// rate-limit stack in `system.rs`, same as every other admin bundle in
/// this crate.
pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/consents/grant", post(grant_consent))
        .route("/api/v1/consents/withdraw", post(withdraw_consent))
        .merge(crate::consent_status::routes())
        // E26-T1: preference links, under the same authenticated stack.
        .merge(crate::preference_centre::routes())
}

/// The one public route — merged directly (like `content_public::routes()`
/// / `service_public::routes()`), NOT wrapped by the authenticated stack.
/// Its path must also be added to
/// `attome_server::middleware::bypass::EXACT_BYPASS_PATHS`.
pub fn public_routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/consents/capture", post(capture_consent))
        // E26-T1: the preference page, through its signed link.
        .merge(crate::preference_centre::public_routes())
        // E27-T3: confirming a double opt-in.
        .merge(crate::double_opt_in::public_routes())
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document. Separate per file because `#[utoipa::path]` generates a
/// `__path_*` type with the handler's own visibility, and these handlers
/// are module-private — the crate's `openapi()` merges every fragment back
/// into one document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(grant_consent, withdraw_consent, capture_consent))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    let mut doc = <ApiDocFragment as utoipa::OpenApi>::openapi();
    doc.merge(crate::consent_status::openapi_fragment());
    doc.merge(crate::preference_centre::openapi_fragment());
    doc.merge(crate::double_opt_in::openapi_fragment());
    doc
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    #[test]
    fn a_consent_is_for_every_channel_unless_one_is_named() {
        assert_eq!(channel_of(None).ok(), Some("any"));
        assert_eq!(channel_of(Some("  ")).ok(), Some("any"));
        assert_eq!(channel_of(Some(" sms ")).ok(), Some("sms"));
        assert!(channel_of(Some("fax")).is_err());
    }

    #[test]
    fn a_consent_is_not_written_down_before_it_was_given() {
        let now = Utc::now();
        let last_month = now - Duration::days(30);
        assert_eq!(moment_of(None, now).ok(), Some(now));
        assert_eq!(moment_of(Some(last_month), now).ok(), Some(last_month));
        assert_eq!(
            moment_of(Some(now + Duration::minutes(1)), now).ok(),
            Some(now),
            "a clock a little ahead is not the future"
        );
        assert!(moment_of(Some(now + Duration::days(1)), now).is_err());
    }
}
