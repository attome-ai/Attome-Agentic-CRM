//! P-data-protection-governance §4 "DSR admin surface" — the data-subject-
//! rights (access/erasure/portability/objection) request-tracking and
//! fulfillment API. A dedicated route (guidelines §9: this isn't CRUD on a
//! registered entity), gated on `system.admin` and mounted with the
//! `strict_authz` re-resolve layer at `system.rs`'s composition point —
//! matching `retention_admin.rs`'s established pattern, not
//! `erasure_admin.rs`'s older one (this plan's own §4 design note on
//! privileged-authz freshness, guidelines §7).
//!
//! Access/portability fulfillment reuses D-177's masked NDJSON -> object
//! store -> checksum-verify export mechanism
//! (`retention::export_columns`/`masked_select_expr`/
//! `stream_masked_export_to_store`/`verify_uploaded_checksum`), scoped by
//! `(entity_logicalname, match_attribute)` pairs instead of by partition — a
//! request is inherently cross-entity (an email address doesn't map to one
//! table). `GET …/{id}` (`dsr_detail`) proposes the pairs; the administrator
//! confirms them or adds others. `match_attribute` is validated against the
//! entity's live registered attributes before use (`dsr_subject`). The copy is
//! for the person, so encrypted fields are opened in it.
//!
//! Erasure fulfillment calls the existing D-107 `attome_audit::destroy_key`
//! (unchanged signature aside from this plan's new `entity_logicalname`
//! parameter — see that function's own doc comment) for every live record
//! matching the request's scopes, and writes the same shape of
//! `AuditOperation::Erasure` event `erasure_admin.rs::do_erase_record`
//! writes, linking the DSR request to that evidence via `evidence_ref`. The
//! record itself goes too (`attome_metadata::purge::erase_record`): it leaves
//! every list and the recycle bin, and all its fields are emptied, so nothing
//! about the person can be read anywhere; its id stays, so records that point
//! to it keep their shape. A user's or a portal user's account is not erased
//! here ([`ACCOUNTS`]): it is closed where accounts are managed. Nor is a
//! record that never changes once it is saved (a message, a posted entry, the
//! audit log). The copies earlier requests made of the person's data are
//! deleted (`dsr_copies`).
//!
//! All three fulfillment paths check `attome_core::legal_hold::
//! record_is_held` per matching record. Access/portability exclude a held
//! record from the export and report how many were withheld (a partial,
//! visible export, not a silent one) rather than failing the whole request —
//! a subject's right to access their non-held data isn't extinguished by a
//! hold on one specific other record. Erasure is all-or-nothing per request:
//! a request whose scope includes ANY held record erases nothing and is set
//! to `status = "blocked"` with `block_reason` naming the matter
//! (P-data-protection-governance §3: "must show as blocked/pending with the
//! hold as the attributed reason"). It stays open: once the hold is released,
//! the same route erases it.
//!
//! D-268: `fulfill_erasure` is now routed through the D-195 four-eyes
//! approval gate (`ACTION_DSR_FULFILL_ERASURE`, a distinct action_type from
//! `erasure_admin::ACTION_SECURITY_ERASURE` since the payload shapes differ —
//! see that constant's own doc comment). `fulfill_access`/`fulfill_portability`
//! remain ungated: neither is irreversible the way key destruction is (an
//! access/portability export can simply be re-run), matching
//! `approval_admin::PRODUCTION_MANDATORY_ACTIONS`'s existing
//! reversible-vs-irreversible line.
//!
//! Live-verified against a real Postgres/Redis/object store — see D-268
//! (`crates/engine/attome-api/tests/dsr_admin.rs`).

use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_audit::{
    AuditCategory, AuditEvent, AuditOperation, AuditRequestContext, AuditService, AuditSource,
};
use attome_config::KeyRing;
use attome_core::{AttrInfo, DataClassification, EngineState, TransferDecision, quote_ident};
use attome_records::attr_crypto;
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::ErrorResponse;
use attome_types::{AppError, PaginatedResponse};
use attome_types::{DEFAULT_PAGE_SIZE, PageBase, PageWindow};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use futures_util::TryStreamExt;
use object_store::path::Path as ObjectPath;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::dsr_copies;
use crate::dsr_subject::{Reference, Rows, refuse_unchanging, scoped_records};

/// The accounts people sign in with. A copy of a person's data includes
/// theirs; an erasure does not touch it: whoever manages the accounts closes
/// it (Users, Web portals), which also ends its sessions.
pub const ACCOUNTS: [&str; 2] = ["user_account", "webportal_user"];

/// D-195/P-four-eyes-approval — gates `fulfill_erasure` below the same way
/// `erasure_admin::ACTION_SECURITY_ERASURE` gates direct-record erasure: both
/// ultimately call the same D-107 `attome_audit::destroy_key`, so both are
/// equally irreversible once executed (see `approval_admin::
/// PRODUCTION_MANDATORY_ACTIONS`'s doc comment for that exact criterion — this
/// action_type is listed there alongside `security.erasure`). A distinct
/// action_type rather than reusing `ACTION_SECURITY_ERASURE`: that one's
/// `execute_approved` arm assumes a `{logicalname, record_id}` payload
/// (erasing one record), not this flow's `{request_id, scopes}` (erasing
/// every record a DSR request's scopes resolve to) — exactly the distinction
/// this module's own former TODO named as the reason not to misroute through
/// it.
pub const ACTION_DSR_FULFILL_ERASURE: &str = "dsr.fulfill_erasure";

fn valid_request_type(s: &str) -> bool {
    matches!(
        s,
        "access" | "erasure" | "portability" | "objection" | "restriction" | "rectification"
    )
}

/// Worst-case severity ordering for picking one classification across a
/// whole entity's attributes — local to this module rather than an `Ord`
/// impl on `DataClassification` itself, since no other caller needs to
/// compare classifications (attribute-level code only ever reads one field's
/// value directly).
fn classification_rank(c: DataClassification) -> u8 {
    match c {
        DataClassification::General => 0,
        DataClassification::Personal => 1,
        DataClassification::SensitiveSpecialCategory => 2,
    }
}

/// A1-T2: an attribute's classification for the export transfer gate, its
/// confirmed sensitivity label counted too: Personal and Financial as
/// personal data, Health and Secret as special category. Pure.
fn effective_classification(attr: &attome_core::AttrInfo) -> DataClassification {
    use attome_core::Sensitivity;
    let from_label = if attr.sensitivity_confirmed {
        match attr.sensitivity {
            Sensitivity::Personal | Sensitivity::Financial => DataClassification::Personal,
            Sensitivity::Health | Sensitivity::Secret => {
                DataClassification::SensitiveSpecialCategory
            }
            Sensitivity::Public | Sensitivity::Internal => DataClassification::General,
        }
    } else {
        DataClassification::General
    };
    if classification_rank(from_label) > classification_rank(attr.data_classification) {
        from_label
    } else {
        attr.data_classification
    }
}

// ── Request tracking ───────────────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct DsrRequestQuery {
    /// `pending`, `blocked`, `fulfilled` or `rejected`; `open` is the first two.
    status: Option<String>,
    /// `"access" | "erasure" | "portability" | "objection" | "restriction" |
    /// "rectification"`.
    request_type: Option<String>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// Rows per page.
    page_size: Option<i64>,
}

/// What every answer about a request shows of it.
const REQUEST_COLUMNS: &str = "id, subject_reference, request_type, status, block_reason, \
     requested_by, requested_at, fulfilled_at, due_at, law, resolution";

#[derive(Serialize, sqlx::FromRow, ToSchema)]
pub(crate) struct DsrRequestSummary {
    id: Uuid,
    pub(crate) subject_reference: String,
    pub(crate) request_type: String,
    /// `pending`, `blocked` (a legal hold keeps a record it would erase; it
    /// can be tried again once the hold is released), `fulfilled` or `rejected`.
    status: String,
    /// The matter of the legal hold that blocks an erasure.
    block_reason: Option<String>,
    requested_by: Uuid,
    requested_at: DateTime<Utc>,
    fulfilled_at: Option<DateTime<Utc>>,
    /// R1-T1: when the request must be answered by.
    due_at: Option<DateTime<Utc>>,
    /// The law the deadline follows, when the platform knows it.
    law: Option<String>,
    /// What was done, or why the request was turned down, as it was written
    /// on closing it.
    resolution: Option<String>,
}

impl DsrRequestSummary {
    /// Still to be answered.
    pub(crate) fn is_open(&self) -> bool {
        matches!(self.status.as_str(), "pending" | "blocked")
    }
}

/// One request, unless it is deleted or never existed.
pub(crate) async fn request_by_id<'e, E>(
    db: E,
    id: Uuid,
) -> Result<Option<DsrRequestSummary>, AppError>
where
    E: sqlx::PgExecutor<'e>,
{
    sqlx::query_as(&format!(
        "SELECT {REQUEST_COLUMNS} FROM dsr_request WHERE id = $1 AND is_deleted = false"
    ))
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)
}

/// List personal data requests
///
/// The open ones first, the one due soonest on top; then the closed ones, newest first. Compliance
/// administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/dsr/requests",
    tag = "admin",
    params(DsrRequestQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<DsrRequestSummary>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_requests(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Query(query): Query<DsrRequestQuery>,
) -> Result<Json<PaginatedResponse<DsrRequestSummary>>, AppError> {
    let PageWindow {
        page,
        page_size,
        offset,
    } = PageWindow::resolve(
        query.page,
        query.page_size,
        PageBase::One,
        DEFAULT_PAGE_SIZE,
    );

    let asked = "is_deleted = false \
         AND ($1::text IS NULL OR status = $1 \
              OR ($1 = 'open' AND status IN ('pending', 'blocked'))) \
         AND ($2::text IS NULL OR request_type = $2)";
    let items: Vec<DsrRequestSummary> = sqlx::query_as(&format!(
        "SELECT {REQUEST_COLUMNS} FROM dsr_request WHERE {asked} \
          ORDER BY status IN ('pending', 'blocked') DESC, \
                   CASE WHEN status IN ('pending', 'blocked') THEN due_at END, \
                   requested_at DESC, id \
          LIMIT $3 OFFSET $4"
    ))
    .bind(&query.status)
    .bind(&query.request_type)
    .bind(page_size)
    .bind(offset)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM dsr_request WHERE {asked}"))
        .bind(&query.status)
        .bind(&query.request_type)
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;

    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

#[derive(Deserialize, ToSchema)]
struct CreateDsrRequestBody {
    subject_reference: String,
    request_type: String,
}

/// Record a data subject request
///
/// Records the request as pending; fulfilling it is a separate call to one of the fulfil routes.
/// Compliance administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests",
    tag = "admin",
    request_body = CreateDsrRequestBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Create)])))),
    responses(
        (status = 201, description = "Success", body = DsrRequestSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn create_request(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Json(body): Json<CreateDsrRequestBody>,
) -> Result<(StatusCode, Json<DsrRequestSummary>), AppError> {
    let subject_reference = body.subject_reference.trim();
    if subject_reference.is_empty() {
        return Err(AppError::Validation("subject_reference is required".into()));
    }
    let request_type = body.request_type.trim().to_lowercase();
    if !valid_request_type(&request_type) {
        return Err(AppError::Validation(
            "request_type must be one of: access, erasure, portability, objection, \
             restriction, rectification"
                .into(),
        ));
    }

    let row = insert_request(&state, subject_reference, &request_type, ctx.user_id).await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// R1-T1: the deadline a new request gets, from `compliance.dsr_response_days`
/// and `core.country` (`attome_core::processing_restriction::response_deadline`).
fn response_deadline(state: &EngineState) -> (Option<&'static str>, i64) {
    let settings = state.settings.load();
    let registry = attome_core::setting_registry();
    let override_days = registry
        .get("compliance.dsr_response_days")
        .and_then(|d| settings.resolve(d, None, None).0.as_i64());
    let country = registry.get("core.country").and_then(|d| {
        settings
            .resolve(d, None, None)
            .0
            .as_str()
            .map(str::to_owned)
    });
    attome_core::processing_restriction::response_deadline(country.as_deref(), override_days)
}

/// Records a pending request and its business event in one transaction.
async fn insert_request(
    state: &EngineState,
    subject_reference: &str,
    request_type: &str,
    actor: Uuid,
) -> Result<DsrRequestSummary, AppError> {
    let (law, days) = response_deadline(state);
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let row: DsrRequestSummary = sqlx::query_as(&format!(
        "INSERT INTO dsr_request (subject_reference, request_type, requested_by, due_at, law) \
         VALUES ($1, $2, $3, NOW() + make_interval(days => $4), $5) RETURNING {REQUEST_COLUMNS}"
    ))
    .bind(subject_reference)
    .bind(request_type)
    .bind(actor)
    .bind(i32::try_from(days).unwrap_or(30))
    .bind(law)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    // D-062: the request and its event commit together. The subject
    // reference is personal data and stays out of the event.
    attome_audit::write_business_event_in_tx(
        &mut tx,
        &attome_audit::audit_service(state),
        attome_audit::BusinessEvent::new(
            "dsr_request",
            row.id,
            AuditOperation::Create,
            "dsr.request_create",
            actor,
        )
        .comment(format!("{request_type} request recorded")),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(row)
}

/// R1-T2: a request as the person who made it through a web portal sees
/// it, for tracking: never the subject reference or staff notes.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
pub struct PortalDsrRequest {
    pub id: Uuid,
    pub request_type: String,
    /// `pending`, `blocked`, `fulfilled` or `rejected`.
    pub status: String,
    pub requested_at: DateTime<Utc>,
    /// When it must be answered by, under the deployment's law.
    pub due_at: Option<DateTime<Utc>>,
    pub fulfilled_at: Option<DateTime<Utc>>,
}

/// R1-T2: records a request a portal user made about themselves, `subject`
/// being their verified email address; the caller has verified who they are
/// (their password, again). The same table, deadline and business event as
/// a request staff record, so staff work it the same way.
pub async fn record_portal_request(
    state: &EngineState,
    subject: &str,
    request_type: &str,
    portal_user_id: Uuid,
) -> Result<PortalDsrRequest, AppError> {
    let request_type = request_type.trim().to_lowercase();
    if !valid_request_type(&request_type) {
        return Err(AppError::Validation(
            "request_type must be one of: access, erasure, portability, objection, \
             restriction, rectification"
                .into(),
        ));
    }
    let row = insert_request(state, subject, &request_type, portal_user_id).await?;
    Ok(PortalDsrRequest {
        id: row.id,
        request_type: row.request_type,
        status: row.status,
        requested_at: row.requested_at,
        due_at: row.due_at,
        fulfilled_at: row.fulfilled_at,
    })
}

/// R1-T2: the requests a portal user made about `subject`, newest first.
pub async fn portal_requests(
    state: &EngineState,
    subject: &str,
    portal_user_id: Uuid,
) -> Result<Vec<PortalDsrRequest>, AppError> {
    sqlx::query_as(
        "SELECT id, request_type, status, requested_at, due_at, fulfilled_at FROM dsr_request \
          WHERE subject_reference = $1 AND requested_by = $2 AND is_deleted = false \
          ORDER BY requested_at DESC LIMIT 100",
    )
    .bind(subject)
    .bind(portal_user_id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// Records an `access` request for `subject_reference` and fulfills it at
/// once, through the same export as `POST …/fulfill-access` (masked NDJSON,
/// checksum-verified, legal-hold aware, one `Security`/`Export` event), plus
/// `supplements`. For another engine's own "export this person's data"
/// action (web portal plan G-14), so there is one export mechanism. The
/// request stays listed under `GET /api/v1/admin/dsr/requests`; if the export
/// fails it stays `pending` there, like a failed manual fulfillment.
pub async fn record_and_fulfill_access(
    state: &EngineState,
    subject_reference: &str,
    scopes: Vec<DsrScope>,
    supplements: &[DsrSupplement],
    actor: Uuid,
) -> Result<FulfillExportResult, AppError> {
    let subject_reference = subject_reference.trim();
    if subject_reference.is_empty() {
        return Err(AppError::Validation("subject_reference is required".into()));
    }
    let request = insert_request(state, subject_reference, "access", actor).await?;
    do_fulfill_export(
        state,
        request.id,
        ExportKind::Access,
        FulfillExportBody {
            scopes,
            admin_override: false,
        },
        supplements,
        actor,
    )
    .await
}

// ── Access / portability fulfillment ────────────────────────────────────────

/// `pub(crate)`/`Serialize` (beyond the `Deserialize` every other body-only
/// struct in this file needs): `approval_admin::gate`'s payload round-trips
/// through `approval_request.payload` (JSONB) as an opaque `Value`,
/// and `execute_approved`'s `ACTION_DSR_FULFILL_ERASURE` arm deserializes it
/// straight back into `Vec<DsrScope>` — reusing this type there rather than
/// duplicating its two fields, same as every other wired action_type's
/// payload struct lives next to its own flow, not in `approval_admin.rs`.
#[derive(Deserialize, Serialize, Clone, ToSchema, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct DsrScope {
    entity_logicalname: String,
    /// Attribute logicalname identifying the subject within this entity
    /// (e.g. `"email"`) — validated against the entity's live registered
    /// attributes before use.
    match_attribute: String,
}

impl std::fmt::Debug for DsrScope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DsrScope").finish_non_exhaustive()
    }
}

impl DsrScope {
    /// The entity the scope searches.
    pub fn entity(&self) -> &str {
        &self.entity_logicalname
    }

    /// The attribute that identifies the subject in it.
    pub fn match_attribute(&self) -> &str {
        &self.match_attribute
    }

    /// A scope for another engine's own access export (web portal plan G-14).
    /// Validated like a caller-supplied one when the export runs.
    pub fn new(entity_logicalname: impl Into<String>, match_attribute: impl Into<String>) -> Self {
        Self {
            entity_logicalname: entity_logicalname.into(),
            match_attribute: match_attribute.into(),
        }
    }
}

/// Rows another engine owns outside any registered entity (an
/// infrastructure table the scopes above can't name), exported into the same
/// request through the same masked NDJSON -> object store -> checksum path,
/// under `dsr-exports/{type}/{request_id}/{name}.ndjson`. Each row is one JSON
/// object; the supplying engine chooses the columns (web portal plan G-14:
/// `webportal_consent`). Gated as `Personal` data.
pub struct DsrSupplement {
    /// `[a-z0-9_]`, 1-63 chars: it becomes an object-key segment.
    pub name: String,
    pub rows: Vec<String>,
}

impl std::fmt::Debug for DsrSupplement {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DsrSupplement").finish_non_exhaustive()
    }
}

#[derive(Deserialize, ToSchema)]
struct FulfillExportBody {
    scopes: Vec<DsrScope>,
    /// P-data-protection-governance §4 cross-border transfer gate. Set only
    /// once an admin has separately confirmed the export destination is
    /// authorized to receive out-of-region restricted data — every use is
    /// logged (`tracing::warn!`), never silent.
    #[serde(default)]
    admin_override: bool,
}

#[derive(Serialize, ToSchema)]
pub struct ScopeExportResult {
    pub entity_logicalname: String,
    pub object_key: String,
    pub checksum: String,
    pub exported_rows: i64,
    pub withheld_for_legal_hold: i64,
}

impl std::fmt::Debug for ScopeExportResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ScopeExportResult").finish_non_exhaustive()
    }
}

#[derive(Serialize, ToSchema)]
pub struct FulfillExportResult {
    /// The DSR request this export fulfilled.
    pub id: Uuid,
    pub status: String,
    pub scopes: Vec<ScopeExportResult>,
}

impl std::fmt::Debug for FulfillExportResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FulfillExportResult")
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Copy)]
enum ExportKind {
    Access,
    Portability,
}

impl ExportKind {
    fn request_type(self) -> &'static str {
        match self {
            Self::Access => "access",
            Self::Portability => "portability",
        }
    }
}

/// One row of the copy as the person may read it: encrypted fields opened,
/// the columns that only serve their search left out.
fn readable_row(ring: &KeyRing, entity: &str, attrs: &[AttrInfo], row: String) -> String {
    let Ok(serde_json::Value::Object(mut fields)) = serde_json::from_str(&row) else {
        return row;
    };
    attr_crypto::open_fields(ring, entity, attrs, &mut fields, |_| false);
    fields.retain(|column, _| !column.ends_with(attr_crypto::INDEX_SUFFIX));
    serde_json::Value::Object(fields).to_string()
}

/// Shared by `fulfill_access`/`fulfill_portability` — same masked-export
/// mechanism, same evidence shape; only the request's own `request_type`
/// column and the object-key prefix differ, matching this plan's §4 note
/// that portability is "the same export in a documented machine-readable
/// shape" as access, not a different mechanism.
async fn do_fulfill_export(
    state: &EngineState,
    request_id: Uuid,
    kind: ExportKind,
    body: FulfillExportBody,
    supplements: &[DsrSupplement],
    actor: Uuid,
) -> Result<FulfillExportResult, AppError> {
    for supplement in supplements {
        let name = &supplement.name;
        if name.is_empty()
            || name.len() > 63
            || !name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(AppError::internal(format!(
                "invalid DSR supplement name: {name}"
            )));
        }
    }

    let subject_reference: Option<String> = sqlx::query_scalar(
        "SELECT subject_reference FROM dsr_request \
          WHERE id = $1 AND request_type = $2 AND status = 'pending' AND is_deleted = false",
    )
    .bind(request_id)
    .bind(kind.request_type())
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let subject_reference = subject_reference.ok_or(AppError::Conflict(
        "DSR request was not found, is not pending, or its type does not match this endpoint",
    ))?;

    let registry = state.entities.load();

    // M24/D-428: an access/portability export must include the subject's
    // consent history (every grant AND withdrawal — audit_consent is
    // append-only, so this is the full timeline, not just the current
    // state) so a subject can see everything the platform holds about their
    // permissions, without every DSR caller having to remember to name
    // audit_consent explicitly. A caller-supplied scope for it (e.g. a
    // different match_attribute) is left alone rather than duplicated.
    let mut scopes = body.scopes.clone();
    if !scopes
        .iter()
        .any(|s| s.entity_logicalname == "audit_consent")
    {
        scopes.push(DsrScope {
            entity_logicalname: "audit_consent".to_string(),
            match_attribute: "subject_reference".to_string(),
        });
    }
    let reference = Reference::new(state, &subject_reference);
    // One file for each entity, however many of its fields hold the reference.
    let found = scoped_records(state, &scopes, &reference, Rows::Live).await?;
    let mut results = Vec::with_capacity(found.len() + 1);

    // M35 v1 Track A: the subject's memory rows are always exported too (see
    // `export_subject_memories`). Memory is free-text personal data with no
    // attribute metadata to classify, so it is gated as `Personal` — and gated
    // here, before any scope uploads, so a blocked memory transfer cannot
    // leave the entity scopes' objects already written.
    check_export_transfer(
        state,
        DataClassification::Personal,
        MEMORY_EXPORT_SCOPE,
        request_id,
        actor,
        body.admin_override,
    )?;
    // Supplements are personal data with no attribute metadata, gated like
    // memory and before any upload.
    for supplement in supplements {
        check_export_transfer(
            state,
            DataClassification::Personal,
            &supplement.name,
            request_id,
            actor,
            body.admin_override,
        )?;
    }

    for (entity, matching_ids) in found {
        let meta = registry
            .get(&entity)
            .ok_or_else(|| AppError::Validation(format!("unknown entity: {entity}")))?;

        // Cross-border transfer gate (§4) — worst-case classification
        // across this entity's attributes. A no-op when
        // deployment.data_region is unset (no residency claim configured).
        let classification = meta
            .attrs
            .iter()
            .map(effective_classification)
            .max_by_key(|c| classification_rank(*c))
            .unwrap_or_default();
        check_export_transfer(
            state,
            classification,
            &entity,
            request_id,
            actor,
            body.admin_override,
        )?;

        let table = quote_ident(&entity);
        let mut live_ids = Vec::with_capacity(matching_ids.len());
        let mut withheld = 0i64;
        for record_id in matching_ids {
            if attome_core::legal_hold::record_is_held(&state.base.db, &entity, record_id)
                .await?
                .is_some()
            {
                withheld += 1;
            } else {
                live_ids.push(record_id);
            }
        }

        let object_key = dsr_copies::object_key(kind.request_type(), request_id, &entity);
        let path = ObjectPath::parse(&object_key)
            .map_err(|e| AppError::internal(format!("invalid DSR export object key: {e}")))?;

        let (exported_rows, checksum) = if live_ids.is_empty() {
            // Every match withheld, or none matched — still a valid result,
            // not a skipped scope: the caller must see zero rows explicitly.
            (0i64, String::new())
        } else {
            let columns = crate::retention::export_columns(&state.base.db, &entity).await?;
            let select_expr = crate::retention::masked_select_expr(&columns);
            let sql = format!(
                "SELECT row_to_json(t)::text FROM (SELECT {select_expr} FROM {table} \
                 WHERE id = ANY($1) ORDER BY id) t"
            );
            let ring = &state.base.config.storage.attribute_encryption_key;
            let sealed = attr_crypto::has_encrypted(&meta.attrs);
            let rows = sqlx::query_scalar::<_, String>(&sql)
                .bind(&live_ids)
                .fetch(&state.base.db)
                .map_ok(|row| {
                    if sealed {
                        readable_row(ring, &entity, &meta.attrs, row)
                    } else {
                        row
                    }
                });
            crate::retention::stream_masked_export_to_store(
                rows,
                state.base.storage.store_arc(),
                path.clone(),
            )
            .await?
        };

        if exported_rows > 0
            && !crate::retention::verify_uploaded_checksum(
                state.base.storage.store(),
                &path,
                &checksum,
            )
            .await?
        {
            return Err(AppError::internal(format!(
                "DSR export checksum mismatch after upload for {object_key}"
            )));
        }

        results.push(ScopeExportResult {
            entity_logicalname: entity,
            object_key,
            checksum,
            exported_rows,
            withheld_for_legal_hold: withheld,
        });
    }

    for supplement in supplements {
        results.push(export_supplement(state, kind, request_id, supplement).await?);
    }
    results.push(export_subject_memories(state, kind, request_id, &subject_reference).await?);

    let evidence_ref = serde_json::to_string(&results).map_err(AppError::internal)?;
    let exported_rows: i64 = results.iter().map(|r| r.exported_rows).sum();
    // D-541 rule 7: a data-subject export is `Security` + `Export`, written in
    // the transaction that marks the request fulfilled (D-062). The object
    // uploads above happen before it, so no transaction spans external I/O;
    // a failed event leaves the request pending and the request fails.
    let mut tx = SecurityTx::begin(
        state,
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Export,
            actor,
            "dsr_request",
            Some(request_id),
        )
        .named(format!("dsr_{}_export", kind.request_type()))
        .comment(format!(
            "{} export fulfilled: {} scope file(s), {exported_rows} row(s)",
            kind.request_type(),
            results.len()
        )),
    )
    .await?;
    let fulfilled = sqlx::query(
        "UPDATE dsr_request SET status = 'fulfilled', fulfilled_at = NOW(), \
                evidence_ref = $2, updated_at = NOW(), row_version = row_version + 1 \
          WHERE id = $1 AND status = 'pending'",
    )
    .bind(request_id)
    .bind(&evidence_ref)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    if fulfilled != 1 {
        return Err(AppError::Conflict(
            "this request was fulfilled or changed concurrently",
        ));
    }
    tx.commit().await?;

    Ok(FulfillExportResult {
        id: request_id,
        status: "fulfilled".to_string(),
        scopes: results,
    })
}

/// Fulfil an access request
///
/// Gathers the subject's data in the scopes given and completes the request. Compliance
/// administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests/{id}/fulfill-access",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The request")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Export)])))),
    request_body = FulfillExportBody,
    responses(
        (status = 200, description = "Success", body = FulfillExportResult),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn fulfill_access(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Json(body): Json<FulfillExportBody>,
) -> Result<Json<FulfillExportResult>, AppError> {
    let result = do_fulfill_export(&state, id, ExportKind::Access, body, &[], ctx.user_id).await?;
    Ok(Json(result))
}

/// Fulfil a portability request
///
/// Exports the subject's data in the scopes given and completes the request. Compliance administrators
/// only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests/{id}/fulfill-portability",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The request")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Export)])))),
    request_body = FulfillExportBody,
    responses(
        (status = 200, description = "Success", body = FulfillExportResult),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn fulfill_portability(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Json(body): Json<FulfillExportBody>,
) -> Result<Json<FulfillExportResult>, AppError> {
    let result =
        do_fulfill_export(&state, id, ExportKind::Portability, body, &[], ctx.user_id).await?;
    Ok(Json(result))
}

// ── Erasure fulfillment ─────────────────────────────────────────────────────

#[derive(Deserialize, ToSchema)]
struct FulfillErasureBody {
    scopes: Vec<DsrScope>,
}

#[derive(Serialize)]
struct ErasedRecord {
    entity_logicalname: String,
    record_id: Uuid,
    key_destroyed: bool,
}

#[derive(Serialize)]
pub struct FulfillErasureResult {
    id: Uuid,
    status: String,
    block_reason: Option<String>,
    erased: Vec<ErasedRecord>,
    /// M24/D-428 — count of `audit_consent` withdrawal rows appended for this
    /// subject. Always 0 on a `blocked` result (nothing is written, same
    /// all-or-nothing posture as `erased`).
    consents_withdrawn: i64,
    /// M35/D-451 — count of `memory` rows deleted for this subject.
    /// Always 0 on a `blocked` result, and also 0 when `subject_reference`
    /// does not resolve to a known `user_account` (most DSR subjects
    /// are named by an entity attribute, not necessarily a platform user) —
    /// same unconditional-but-often-a-no-op shape as `consents_withdrawn`.
    memories_deleted: i64,
    /// How many copies made for their earlier access and portability requests
    /// were taken away. Always 0 on a `blocked` result.
    copies_deleted: i64,
}

impl std::fmt::Debug for FulfillErasureResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FulfillErasureResult")
            .finish_non_exhaustive()
    }
}

#[derive(sqlx::FromRow)]
struct LatestConsent {
    purpose_ref: Uuid,
    status: String,
    regarding_entity: Option<String>,
    regarding_id: Option<String>,
}

/// M24/D-428: appends a withdrawal row for every one of `subject_reference`'s
/// currently `granted` consent purposes — "currently granted" meaning the
/// most recent `audit_consent` row per `purpose_ref` (by `created_at`) has
/// `status = 'granted'`. Deliberately does NOT touch (let alone
/// crypto-shred) the consent records themselves: the evidentiary value of
/// "a grant happened and was later withdrawn" is exactly what a
/// privacy-erasure request must preserve, not destroy — see D-428.
///
/// The ledger every sender asks (`crate::consent`) keeps a person's word on
/// each record they are known by. The records this request erases end theirs
/// with them (`crate::consent::ConsentErasure`); this ends what is still
/// allowed on every other record a consent was written down for under the
/// same reference.
async fn withdraw_consents_for_subject(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    subject_reference: &str,
    reference: &Reference,
    dsr_request_id: Uuid,
) -> Result<i64, AppError> {
    let latest: Vec<LatestConsent> = sqlx::query_as(
        "SELECT DISTINCT ON (purpose_ref) purpose_ref, status, regarding_entity, regarding_id \
         FROM audit_consent WHERE lower(subject_reference) = ANY($1) \
         ORDER BY purpose_ref, created_at DESC",
    )
    .bind(reference.spellings())
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;

    let mut withdrawn = 0i64;
    for row in latest {
        if row.status != "granted" {
            continue;
        }
        let evidence = format!("withdrawn via DSR erasure request {dsr_request_id}");
        sqlx::query(
            "INSERT INTO audit_consent \
                 (purpose_ref, regarding_entity, regarding_id, subject_reference, status, \
                  withdrawn_at, source, evidence) \
             VALUES ($1, $2, $3, $4, 'withdrawn', NOW(), 'api', $5)",
        )
        .bind(row.purpose_ref)
        .bind(&row.regarding_entity)
        .bind(&row.regarding_id)
        .bind(subject_reference)
        .bind(&evidence)
        .execute(&mut **tx)
        .await
        .map_err(AppError::internal)?;
        withdrawn += 1;
    }

    let named: Vec<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT DISTINCT regarding_entity, regarding_id FROM audit_consent \
          WHERE lower(subject_reference) = ANY($1) AND regarding_id IS NOT NULL",
    )
    .bind(reference.spellings())
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let proof = serde_json::json!({ "dsr_request_id": dsr_request_id });
    for (entity, id) in &named {
        if let Some((entity, id)) = crate::consent::subject_of(entity.as_deref(), id.as_deref()) {
            crate::consent::withdraw_all(&mut *tx, (&entity, id), "erasure", &proof).await?;
        }
    }
    Ok(withdrawn)
}

#[derive(Serialize)]
struct FulfillErasurePending {
    approval_pending: bool,
    approval_request_id: Uuid,
}

/// Fulfil an erasure request
///
/// Empties every record the scopes find, in use or in the recycle bin, and takes it off all lists;
/// its change history, archived values and copies go with it. The person's consents are withdrawn,
/// and what the assistant remembered about them and the copies made for their earlier requests are
/// deleted. A record under a legal hold blocks the whole request (`status: blocked`), which can be
/// sent again once the hold is released. Accounts, and records that never change once they are
/// saved, are refused. When
/// `approval.required_actions` gates it, this submits an approval request instead (202,
/// `approval_pending`). Compliance administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests/{id}/fulfill-erasure",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The request")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Erasure)])))),
    request_body = FulfillErasureBody,
    responses(
        (status = 200, description = "Success"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn fulfill_erasure(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Json(body): Json<FulfillErasureBody>,
) -> Result<Response, AppError> {
    // Empty `scopes` is allowed: an erasure can still withdraw the subject's
    // active consents (M24/D-428). `do_fulfill_erasure` refuses with a
    // conflict when there is truly nothing to erase. Whoever approves it reads
    // how many records it is about.
    let (_, _, plan) = erasure_plan(&state, id, &body.scopes).await?;
    if let Some(request) = attome_audit::approval::gate(
        &state,
        ACTION_DSR_FULFILL_ERASURE,
        serde_json::json!({ "request_id": id, "scopes": body.scopes, "records": plan.len() }),
        ctx.user_id,
    )
    .await?
    {
        return Ok((
            StatusCode::ACCEPTED,
            Json(FulfillErasurePending {
                approval_pending: true,
                approval_request_id: request.id,
            }),
        )
            .into_response());
    }

    let result = do_fulfill_erasure(&state, ctx.user_id, id, body.scopes).await?;
    Ok(Json(result).into_response())
}

/// What an erasure would empty: what the person is known by, and every record
/// of the scopes, in use or in the recycle bin. Refuses a request that is no
/// open erasure, an account people sign in with, and records that never change
/// once they are saved.
async fn erasure_plan(
    state: &EngineState,
    id: Uuid,
    scopes: &[DsrScope],
) -> Result<(String, Reference, Vec<(String, Uuid)>), AppError> {
    let subject_reference: Option<String> = sqlx::query_scalar(
        "SELECT subject_reference FROM dsr_request \
          WHERE id = $1 AND request_type = 'erasure' AND status IN ('pending', 'blocked') \
            AND is_deleted = false",
    )
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let subject_reference = subject_reference.ok_or(AppError::Conflict(
        "DSR request was not found, is not an open erasure request, or already actioned",
    ))?;
    if let Some(account) = scopes.iter().find(|s| ACCOUNTS.contains(&s.entity())) {
        return Err(AppError::Validation(format!(
            "a {} is closed where accounts are managed, not erased by a request",
            account.entity()
        )));
    }
    refuse_unchanging(state, scopes)?;
    let reference = Reference::new(state, &subject_reference);
    let plan = scoped_records(state, scopes, &reference, Rows::WithBin)
        .await?
        .into_iter()
        .flat_map(|(entity, ids)| ids.into_iter().map(move |id| (entity.clone(), id)))
        .collect();
    Ok((subject_reference, reference, plan))
}

/// The real mutation, factored out so `fulfill_erasure` (the direct, un-gated
/// path) and `approval_admin::execute_approved` (the approved-and-executed
/// path) call the exact same code — one execution path per action, same
/// convention `erasure_admin::do_erase_record` established.
pub async fn do_fulfill_erasure(
    state: &EngineState,
    actor_id: Uuid,
    id: Uuid,
    scopes: Vec<DsrScope>,
) -> Result<FulfillErasureResult, AppError> {
    // Resolve every scope's matching live record ids first — erasure is
    // all-or-nothing per request (plan §3: "a DSR erasure request cannot
    // force through a hold"), so nothing is destroyed until every candidate
    // record has been checked.
    let (subject_reference, reference, plan) = erasure_plan(state, id, &scopes).await?;

    for (entity_logicalname, record_id) in &plan {
        if let Some(hold) =
            attome_core::legal_hold::record_is_held(&state.base.db, entity_logicalname, *record_id)
                .await?
        {
            let mut tx = SecurityTx::begin(
                state,
                SecurityEvent::new(
                    MandatoryCategory::Security,
                    AuditOperation::Erasure,
                    actor_id,
                    "dsr_request",
                    Some(id),
                )
                .named("dsr_erasure_blocked")
                .outcome(attome_audit::AuditOutcome::Failed)
                .comment(format!(
                    "record {record_id} in {entity_logicalname} is under legal hold (matter: {})",
                    hold.matter_reference
                )),
            )
            .await?;
            sqlx::query(
                "UPDATE dsr_request SET status = 'blocked', block_reason = $2, \
                        updated_at = NOW(), row_version = row_version + 1 \
                  WHERE id = $1 AND status IN ('pending', 'blocked')",
            )
            .bind(id)
            .bind(&hold.matter_reference)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            tx.commit().await?;

            return Ok(FulfillErasureResult {
                id,
                status: "blocked".to_string(),
                block_reason: Some(hold.matter_reference),
                erased: vec![],
                consents_withdrawn: 0,
                memories_deleted: 0,
                copies_deleted: 0,
            });
        }
    }

    let copies = dsr_copies::find(state, &reference).await?;
    dsr_copies::delete_files(state, &copies).await?;
    let copies_deleted = i64::try_from(copies.len()).unwrap_or(i64::MAX);

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let (user_ctx, organization_ref) = attome_audit::fetch_audit_ctx(state, actor_id).await;
    let audit_service = AuditService::new(&state.base.db, state.audit_signer.as_deref())
        .with_ingest_capture(state.base.config.audit.ingest_capture_enabled)
        .with_chainer_enabled(state.base.config.audit.chainer_enabled)
        .with_erasure_key(state.audit_erasure_key.clone());

    let mut erased = Vec::with_capacity(plan.len());
    for (entity_logicalname, record_id) in &plan {
        let key_destroyed =
            attome_audit::destroy_key(&mut tx, entity_logicalname, *record_id, actor_id).await?;
        // D-788 rule 9 / security review L6: the subject's record values in
        // the 30-day recovery archive are erased with it, in the same
        // transaction (as the direct erasure route does).
        let archived_erased =
            attome_core::recovery_archive::erase_record(&mut tx, entity_logicalname, *record_id)
                .await?;
        if archived_erased > 0 {
            tracing::info!(record_id = %record_id, archived_erased,
                "DSR erasure: recovery-archive values deleted");
        }
        // Solution 7 Phase 2 design §9.3: release-report conflict items seal
        // the record's values (theirs and ours) and its business key, and the
        // record baseline hashes them; both go with the subject, in the same
        // transaction.
        let report_erased =
            attome_core::release_report::erase_record(&mut tx, entity_logicalname, *record_id)
                .await?;
        if report_erased > 0 {
            tracing::info!(record_id = %record_id, report_erased,
                "DSR erasure: release-report conflict items deleted");
        }
        // E8-T9: the engines' own rows about the subject.
        attome_core::erasure_hook::run(state, &mut tx, entity_logicalname, *record_id).await?;
        // M3-T4: workflow step payloads that mention the record go too.
        attome_core::run_payload::erase_record(&mut tx, *record_id).await?;
        // The record itself: off every list, and empty.
        let attrs = state
            .entities
            .load()
            .get(entity_logicalname)
            .map(|meta| meta.attrs.clone())
            .unwrap_or_default();
        attome_metadata::purge::erase_record(
            &mut tx,
            entity_logicalname,
            &attrs,
            *record_id,
            actor_id,
        )
        .await?;

        let event = AuditEvent {
            organization_ref,
            category: AuditCategory::Security,
            entity_name: Some(entity_logicalname.clone()),
            record_id: Some(*record_id),
            operation: AuditOperation::Erasure,
            version_before: None,
            version_after: None,
            user_context: user_ctx.clone(),
            changed_on: Utc::now(),
            source: AuditSource::Api,
            request_context: AuditRequestContext::default(),
            correlation_id: None,
            batch_id: None,
            event_name: Some("dsr_erasure".to_string()),
            event_comment: Some(format!(
                "record emptied and its encryption key destroyed: {entity_logicalname}/{record_id}, \
                 data request {id}"
            )),
            changed_fields: vec![],
            snapshot_json: None,
        };
        audit_service.write_in_tx(&mut tx, event).await?;

        erased.push(ErasedRecord {
            entity_logicalname: entity_logicalname.clone(),
            record_id: *record_id,
            key_destroyed,
        });
    }

    // M24/D-428: withdraw every currently `granted` consent this subject
    // holds — appending a new row each time, never touching the row that
    // recorded the grant (see that function's own doc comment for why this
    // does NOT crypto-shred audit_consent itself, unlike the caller-named
    // `scopes` above).
    let consents_withdrawn =
        withdraw_consents_for_subject(&mut tx, &subject_reference, &reference, id).await?;

    // M35/D-451: memory is per-principal (`owner_principal`), never named by
    // the caller-supplied `scopes` (those name entities, and `memory`
    // is an infra table, not a provisioned entity) — so this is an
    // unconditional step, same shape as `withdraw_consents_for_subject`
    // above. Most DSR subjects are named by an arbitrary entity attribute
    // (frequently, but not always, an email), so resolution is best-effort:
    // a `subject_reference` that doesn't match a known
    // `user_account.email` simply deletes nothing, the same
    // "unconditional but often a no-op" shape consent withdrawal already has
    // for a subject with no consent rows.
    let memories_deleted = match memory_owner_for_subject(&mut *tx, &subject_reference).await? {
        Some(owner_principal) => attome_search::erase_for_subject(&mut tx, owner_principal).await?,
        None => 0,
    };
    dsr_copies::take_off_record(&mut tx, &copies).await?;
    // Nothing about this person anywhere: the request stays open (dropping the
    // transaction undoes nothing, for nothing was done).
    if erased.is_empty() && consents_withdrawn == 0 && memories_deleted == 0 && copies_deleted == 0
    {
        return Err(AppError::Conflict(
            "no records matched this request's scopes, and there are no active consents or \
             memories: nothing to erase",
        ));
    }

    let mut evidence = Vec::with_capacity(erased.len() + 3);
    for record in &erased {
        evidence.push(serde_json::to_value(record).map_err(AppError::internal)?);
    }
    for (name, records) in [
        ("audit_consent", consents_withdrawn),
        (MEMORY_EXPORT_SCOPE, memories_deleted),
        (dsr_copies::COPIES, copies_deleted),
    ] {
        if records > 0 {
            evidence.push(serde_json::json!({ "entity_logicalname": name, "records": records }));
        }
    }
    let evidence_ref = serde_json::to_string(&evidence).map_err(AppError::internal)?;
    let fulfilled = sqlx::query(
        "UPDATE dsr_request SET status = 'fulfilled', fulfilled_at = NOW(), block_reason = NULL, \
                evidence_ref = $2, updated_at = NOW(), row_version = row_version + 1 \
          WHERE id = $1 AND status IN ('pending', 'blocked')",
    )
    .bind(id)
    .bind(&evidence_ref)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    if fulfilled != 1 {
        return Err(AppError::Conflict(
            "somebody else answered this request meanwhile",
        ));
    }
    // The request-level summary: per-record `dsr_erasure` events above exist
    // only when a scope matched a record; this one exists for every
    // fulfilment, including a consent- or memory-only one.
    attome_audit::security::write_security_event(
        &mut tx,
        &audit_service,
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Erasure,
            actor_id,
            "dsr_request",
            Some(id),
        )
        .named("dsr_erasure_fulfilled")
        .outcome(attome_audit::AuditOutcome::Succeeded)
        .comment(format!(
            "{} record key(s) destroyed, {consents_withdrawn} consent(s) withdrawn, \
             {memories_deleted} memorie(s) and {copies_deleted} earlier copie(s) deleted",
            erased.len()
        )),
    )
    .await?;

    tx.commit().await.map_err(AppError::internal)?;
    // R2-T1: outside the database, so a restore cannot bring them back.
    let records = erased
        .iter()
        .map(|record| (record.entity_logicalname.as_str(), record.record_id));
    let taken_away = copies
        .iter()
        .map(|copy| (dsr_copies::COPIES, copy.request_id));
    for (entity, record_id) in records.chain(taken_away) {
        attome_audit::erasure_ledger::record_or_log(
            &state.base.storage,
            &attome_audit::erasure_ledger::LedgerEntry {
                kind: attome_audit::erasure_ledger::ErasureKind::Purge,
                entity: entity.to_owned(),
                record_id,
            },
        )
        .await;
    }

    Ok(FulfillErasureResult {
        id,
        status: "fulfilled".to_string(),
        block_reason: None,
        erased,
        consents_withdrawn,
        memories_deleted,
        copies_deleted,
    })
}

/// M35/D-451 — resolves a DSR `subject_reference` to a memory owner's user
/// id via `user_account.email`, the same case-insensitive match
/// `idx_core_systemuser_lower_email` (migration `0000`) exists to serve.
/// `None` when the subject isn't a known platform user — see
/// `FulfillErasureResult::memories_deleted`'s doc comment for why that's a
/// normal, expected outcome rather than an error.
async fn memory_owner_for_subject<'e, E>(
    db: E,
    subject_reference: &str,
) -> Result<Option<Uuid>, AppError>
where
    E: sqlx::PgExecutor<'e>,
{
    let owner: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM user_account WHERE lower(email) = lower($1)")
            .bind(subject_reference)
            .fetch_optional(db)
            .await
            .map_err(AppError::internal)?;
    Ok(owner)
}

/// The name the memory export is reported under in `FulfillExportResult::
/// scopes` and in its object key — the infra table's own name, the same way
/// the consent history is reported under `audit_consent`.
const MEMORY_EXPORT_SCOPE: &str = "memory";

/// P-data-protection-governance §4 cross-border transfer gate for one export
/// scope. A no-op when `deployment.data_region` is unset (no residency claim
/// configured).
fn check_export_transfer(
    state: &EngineState,
    classification: DataClassification,
    scope_name: &str,
    request_id: Uuid,
    actor: Uuid,
    admin_override: bool,
) -> Result<(), AppError> {
    let Some(deployment_region) = state.base.config.deployment.data_region.as_deref() else {
        return Ok(());
    };
    match attome_core::assert_transfer_allowed(
        classification,
        &state.base.config.storage.s3_region,
        deployment_region,
        admin_override,
    ) {
        TransferDecision::Blocked => Err(AppError::Conflict(
            "the files are stored outside the region this data has to stay in; \
             set admin_override to go on",
        )),
        TransferDecision::AllowedWithOverride => {
            tracing::warn!(
                entity = %scope_name,
                request_id = %request_id,
                actor = %actor,
                "DSR export proceeding cross-region under an explicit admin override"
            );
            Ok(())
        }
        TransferDecision::Allowed => Ok(()),
    }
}

/// M35 v1 Track A (M24/D-428): the subject's `memory` rows, exported
/// unconditionally alongside the caller-named scopes. Memory is per-principal
/// (D-451) and lives in an infra table, so no `DsrScope` can name it — the
/// same reason erasure runs `erase_for_subject` as its own step. The subject
/// resolves to a memory owner exactly as erasure resolves it
/// (`memory_owner_for_subject`); a subject who is not a platform user owns no
/// memory and gets an explicit zero-row scope, never a skipped one. Legal
/// holds attach to entity records, so nothing here is withheld. The caller
/// runs this scope's transfer gate before any upload.
async fn export_subject_memories(
    state: &EngineState,
    kind: ExportKind,
    request_id: Uuid,
    subject_reference: &str,
) -> Result<ScopeExportResult, AppError> {
    let object_key = dsr_copies::object_key(kind.request_type(), request_id, MEMORY_EXPORT_SCOPE);
    let path = ObjectPath::parse(&object_key)
        .map_err(|e| AppError::internal(format!("invalid DSR export object key: {e}")))?;

    let (exported_rows, checksum) =
        match memory_owner_for_subject(&state.base.db, subject_reference).await? {
            None => (0i64, String::new()),
            Some(owner_principal) => {
                let rows = sqlx::query_scalar::<_, String>(
                    attome_search::corpus::memory::MEMORY_EXPORT_SQL,
                )
                .bind(owner_principal)
                .fetch(&state.base.db);
                crate::retention::stream_masked_export_to_store(
                    rows,
                    state.base.storage.store_arc(),
                    path.clone(),
                )
                .await?
            }
        };

    if exported_rows > 0
        && !crate::retention::verify_uploaded_checksum(state.base.storage.store(), &path, &checksum)
            .await?
    {
        return Err(AppError::internal(format!(
            "DSR export checksum mismatch after upload for {object_key}"
        )));
    }

    Ok(ScopeExportResult {
        entity_logicalname: MEMORY_EXPORT_SCOPE.to_string(),
        object_key,
        checksum,
        exported_rows,
        withheld_for_legal_hold: 0,
    })
}

/// One [`DsrSupplement`], exported like [`export_subject_memories`].
async fn export_supplement(
    state: &EngineState,
    kind: ExportKind,
    request_id: Uuid,
    supplement: &DsrSupplement,
) -> Result<ScopeExportResult, AppError> {
    let object_key = dsr_copies::object_key(kind.request_type(), request_id, &supplement.name);
    let path = ObjectPath::parse(&object_key)
        .map_err(|e| AppError::internal(format!("invalid DSR export object key: {e}")))?;
    let (exported_rows, checksum) = if supplement.rows.is_empty() {
        (0i64, String::new())
    } else {
        let rows = futures_util::stream::iter(
            supplement
                .rows
                .iter()
                .cloned()
                .map(Ok::<String, sqlx::Error>),
        );
        crate::retention::stream_masked_export_to_store(
            rows,
            state.base.storage.store_arc(),
            path.clone(),
        )
        .await?
    };
    if exported_rows > 0
        && !crate::retention::verify_uploaded_checksum(state.base.storage.store(), &path, &checksum)
            .await?
    {
        return Err(AppError::internal(format!(
            "DSR export checksum mismatch after upload for {object_key}"
        )));
    }
    Ok(ScopeExportResult {
        entity_logicalname: supplement.name.clone(),
        object_key,
        checksum,
        exported_rows,
        withheld_for_legal_hold: 0,
    })
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/dsr/requests",
            get(list_requests).post(create_request),
        )
        .route(
            "/api/v1/admin/dsr/requests/{id}/fulfill-access",
            post(fulfill_access),
        )
        .route(
            "/api/v1/admin/dsr/requests/{id}/fulfill-portability",
            post(fulfill_portability),
        )
        .route(
            "/api/v1/admin/dsr/requests/{id}/fulfill-erasure",
            post(fulfill_erasure),
        )
        .merge(crate::dsr_restriction::routes())
        .merge(crate::dsr_detail::routes())
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI document. Separate per file
/// because `#[utoipa::path]` generates a `__path_*` type with the handler's
/// own visibility, and these handlers are module-private — the crate's
/// `openapi()` merges every fragment back into one document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(
    list_requests,
    create_request,
    fulfill_access,
    fulfill_portability,
    fulfill_erasure
))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    let mut doc = <ApiDocFragment as utoipa::OpenApi>::openapi();
    doc.merge(crate::dsr_restriction::openapi_fragment());
    doc.merge(crate::dsr_detail::openapi_fragment());
    doc
}

#[cfg(test)]
mod tests {
    use super::*;
    use attome_core::{AttrInfo, Sensitivity};

    fn attr(
        sensitivity: Sensitivity,
        confirmed: bool,
        classification: DataClassification,
    ) -> AttrInfo {
        AttrInfo {
            logicalname: "f".into(),
            field_type_int: 0,
            is_required: false,
            max_length: None,
            is_sensitive: false,
            is_write_restricted: false,
            is_sortable: false,
            is_filterable: false,
            lookup_entity_ref: None,
            on_target_delete: Default::default(),
            data_classification: classification,
            sensitivity,
            sensitivity_confirmed: confirmed,
            options: None,
        }
    }

    /// A1-T2: a confirmed label raises the export gate's classification; an
    /// unconfirmed one or a lower one never lowers it.
    #[test]
    fn labels_count_in_the_export_transfer_gate() {
        let g = DataClassification::General;
        assert_eq!(
            effective_classification(&attr(Sensitivity::Health, true, g)),
            DataClassification::SensitiveSpecialCategory
        );
        assert_eq!(
            effective_classification(&attr(Sensitivity::Financial, true, g)),
            DataClassification::Personal
        );
        assert_eq!(
            effective_classification(&attr(Sensitivity::Health, false, g)),
            g
        );
        assert_eq!(
            effective_classification(&attr(
                Sensitivity::Public,
                true,
                DataClassification::Personal
            )),
            DataClassification::Personal
        );
    }
}
