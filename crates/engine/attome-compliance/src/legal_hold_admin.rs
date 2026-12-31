//! Legal holds: what nobody may delete, archive, purge or erase while a legal
//! matter runs, and the people asked to keep what they have about it.
//!
//! A hold covers one record or every record of a type.
//! `attome_core::legal_hold::record_is_held` is the check every deletion,
//! purge and erasure makes; this module places and releases the holds. Its
//! people (custodians) are told by email when they are named and when it is
//! over, and confirm the notice on `/xrm/legal-holds/{id}`. A whole legal
//! matter places and releases its holds in `legal_matter_admin`.

use attome_core::EngineState;
use attome_server::authz::{Authorized, Privilege, SelfService, area};
use attome_types::ErrorResponse;
use attome_types::{AppError, OnePageQuery, PaginatedResponse};
use attome_types::{DEFAULT_PAGE_SIZE, PageBase, PageWindow};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// A hold and how many of its people confirmed that they know of it.
#[derive(Serialize, sqlx::FromRow, ToSchema)]
struct LegalHoldSummary {
    id: Uuid,
    entity_logicalname: String,
    /// Null for a hold on every record of the type.
    record_id: Option<Uuid>,
    matter_reference: String,
    placed_by: Uuid,
    placed_at: DateTime<Utc>,
    released_at: Option<DateTime<Utc>>,
    /// People asked to keep what the hold covers.
    people_told: i64,
    /// How many of them confirmed it.
    people_confirmed: i64,
}

/// The columns of a [`LegalHoldSummary`], from `legal_hold`.
const HOLD_COLUMNS: &str = "id, entity_logicalname, record_id, matter_reference, placed_by, \
     placed_at, released_at, \
     (SELECT count(*) FROM legal_hold_custodian c \
       WHERE c.hold_ref = legal_hold.id) AS people_told, \
     (SELECT count(c.acknowledged_at) FROM legal_hold_custodian c \
       WHERE c.hold_ref = legal_hold.id) AS people_confirmed";

/// A hold just placed.
#[derive(Serialize, ToSchema)]
struct PlaceLegalHoldResult {
    #[serde(flatten)]
    hold: LegalHoldSummary,
    /// Who looks after the held data (the steward of its data domain, else a
    /// deputy) and should know of the hold; null when nobody does.
    resolved_steward_ref: Option<Uuid>,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct ListLegalHoldsQuery {
    /// `active` (the default) or `released`.
    status: Option<String>,
    /// Only this entity (its logical name).
    entity_logicalname: Option<String>,
    /// Only matters whose reference contains this, whatever the letter case.
    matter: Option<String>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// Rows per page.
    page_size: Option<i64>,
}

/// List legal holds
///
/// The legal holds in force, or those released, the newest first. Compliance administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/legal-holds",
    tag = "admin",
    params(ListLegalHoldsQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<LegalHoldSummary>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_holds(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Query(query): Query<ListLegalHoldsQuery>,
) -> Result<Json<PaginatedResponse<LegalHoldSummary>>, AppError> {
    let status = query.status.as_deref().unwrap_or("active");
    if status != "active" && status != "released" {
        return Err(AppError::Validation(
            "status must be one of: active, released".into(),
        ));
    }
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
    let want_active = status == "active";

    let matter = query
        .matter
        .as_deref()
        .map(str::trim)
        .filter(|matter| !matter.is_empty());

    let items: Vec<LegalHoldSummary> = sqlx::query_as(&format!(
        "SELECT {HOLD_COLUMNS} FROM legal_hold \
          WHERE is_deleted = false \
            AND (released_at IS NULL) = $1 \
            AND ($2::text IS NULL OR entity_logicalname = $2) \
            AND ($3::text IS NULL OR strpos(lower(matter_reference), lower($3)) > 0) \
          ORDER BY placed_at DESC, id DESC \
          LIMIT $4 OFFSET $5"
    ))
    .bind(want_active)
    .bind(&query.entity_logicalname)
    .bind(matter)
    .bind(page_size)
    .bind(offset)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM legal_hold \
          WHERE is_deleted = false \
            AND (released_at IS NULL) = $1 \
            AND ($2::text IS NULL OR entity_logicalname = $2) \
            AND ($3::text IS NULL OR strpos(lower(matter_reference), lower($3)) > 0)",
    )
    .bind(want_active)
    .bind(&query.entity_logicalname)
    .bind(matter)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

#[derive(Deserialize, ToSchema)]
struct PlaceLegalHoldBody {
    entity_logicalname: String,
    /// `None` = a whole-entity hold. Not validated as "must currently
    /// exist" — a hold may legitimately be placed ahead of a record's
    /// creation (e.g. a litigation matter naming a customer before their
    /// first record in a new entity exists) or survive the record's own
    /// soft-delete; `record_is_held`'s check is by id match, not by live
    /// row existence.
    record_id: Option<Uuid>,
    matter_reference: String,
    /// People to ask to keep what the hold covers, as `POST …/custodians`
    /// does; at most 200.
    #[serde(default)]
    user_ids: Vec<Uuid>,
}

/// Place a legal hold
///
/// Holds one record of a known entity, or every record of it, so that nothing deletes, purges or
/// erases it; the record need not exist yet. The people named in `user_ids` are told by email in the
/// same step. Compliance administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/legal-holds",
    tag = "admin",
    request_body = PlaceLegalHoldBody,
    responses(
        (status = 201, description = "Success", body = PlaceLegalHoldResult),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Activated), (attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Update)])))),
)]
async fn place_hold(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Json(body): Json<PlaceLegalHoldBody>,
) -> Result<(StatusCode, Json<PlaceLegalHoldResult>), AppError> {
    let entity_logicalname = body.entity_logicalname.trim();
    if state.entities.load().get(entity_logicalname).is_none() {
        return Err(AppError::Validation(format!(
            "unknown entity: {entity_logicalname}"
        )));
    }
    let matter_reference = body.matter_reference.trim();
    if matter_reference.is_empty() {
        return Err(AppError::Validation("matter_reference is required".into()));
    }

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let mut row: LegalHoldSummary = sqlx::query_as(&format!(
        "INSERT INTO legal_hold (entity_logicalname, record_id, matter_reference, placed_by) \
         VALUES ($1, $2, $3, $4) RETURNING {HOLD_COLUMNS}"
    ))
    .bind(entity_logicalname)
    .bind(body.record_id)
    .bind(matter_reference)
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;

    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Security,
            attome_audit::AuditOperation::Activated,
            ctx.user_id,
            "legal_hold",
            Some(row.id),
        )
        .named("legal_hold.place"),
    )
    .await?;
    if !body.user_ids.is_empty() {
        let told = tell_people(
            &state,
            &mut tx,
            row.id,
            &row.matter_reference,
            &body.user_ids,
            ctx.user_id,
        )
        .await?;
        row.people_told = i64::try_from(told.len()).unwrap_or(i64::MAX);
    }
    tx.commit().await.map_err(AppError::internal)?;

    let resolved_steward_ref =
        attome_core::resolve_steward_for_domain(&state.base.db, entity_logicalname).await?;

    Ok((
        StatusCode::CREATED,
        Json(PlaceLegalHoldResult {
            hold: row,
            resolved_steward_ref,
        }),
    ))
}

/// Release a legal hold
///
/// Releases the hold and tells its people by email that they need not keep anything for it any more.
/// Releasing one already released changes nothing and still answers 200. Compliance administrators
/// only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/legal-holds/{id}/release",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The hold")),
    responses(
        (status = 200, description = "Success", body = LegalHoldSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such hold", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Closed)])))),
)]
async fn release_hold(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
) -> Result<Json<LegalHoldSummary>, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let released: Option<LegalHoldSummary> = sqlx::query_as(&format!(
        "UPDATE legal_hold SET released_at = NOW(), updated_at = NOW(), \
                row_version = row_version + 1 \
          WHERE id = $1 AND is_deleted = false AND released_at IS NULL \
          RETURNING {HOLD_COLUMNS}"
    ))
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let Some(row) = released else {
        let row: Option<LegalHoldSummary> = sqlx::query_as(&format!(
            "SELECT {HOLD_COLUMNS} FROM legal_hold WHERE id = $1 AND is_deleted = false"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::internal)?;
        return row.map(Json).ok_or(AppError::NotFound);
    };
    tell_released(&mut tx, &row.matter_reference).await?;

    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Security,
            attome_audit::AuditOperation::Closed,
            ctx.user_id,
            "legal_hold",
            Some(id),
        )
        .named("legal_hold.release"),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;

    Ok(Json(row))
}

/// R4-T1: what a hold on `hold_entity` (one record, or the whole entity
/// when `hold_record` is `None`) keeps: the record itself, its file
/// versions, and every captured email linked to it (`links` are an email's
/// `(entity, record)` links). Pure; the database check is
/// `attome_core::legal_hold::record_is_held`, which this mirrors.
pub fn hold_scope_covers(
    hold_entity: &str,
    hold_record: Option<Uuid>,
    item_entity: &str,
    item_record: Uuid,
    links: &[(&str, Uuid)],
) -> bool {
    let matches = |entity: &str, record: Uuid| {
        entity == hold_entity && hold_record.is_none_or(|r| r == record)
    };
    matches(item_entity, item_record)
        || (item_entity == "communication" && links.iter().any(|(e, r)| matches(e, *r)))
}

/// The most custodians one request adds.
pub const MAX_CUSTODIANS: usize = 200;

/// People to ask to keep what a hold covers.
#[derive(Debug, Deserialize, ToSchema)]
pub struct AddCustodiansBody {
    pub user_ids: Vec<Uuid>,
}

/// One custodian of a hold.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct HoldCustodian {
    pub user_id: Uuid,
    pub email: Option<String>,
    pub notified_at: DateTime<Utc>,
    pub acknowledged_at: Option<DateTime<Utc>>,
}

/// The notice a custodian receives. Pure.
pub fn custodian_notice(matter: &str, link: &str) -> (String, String) {
    (
        format!("Legal hold: {matter} / حجز قانوني: {matter}"),
        format!(
            "You are a custodian in the legal hold \"{matter}\". Do not delete, alter or \
             discard any record, file, email or chat message about it until you are told the \
             hold is released. Acknowledge this notice: {link}\n\n\
             أنت من الأمناء في الحجز القانوني \"{matter}\". لا تحذف أو تعدل أو تتلف أي سجل أو ملف \
             أو بريد أو رسالة محادثة تتعلق به حتى يُبلغك أحد برفع الحجز. أقرّ باستلام هذا الإشعار: {link}"
        ),
    )
}

/// The word that a hold is over. Pure.
pub fn release_notice(matter: &str) -> (String, String) {
    (
        format!("Legal hold released: {matter} / انتهاء الحجز القانوني: {matter}"),
        format!(
            "The legal hold \"{matter}\" is released. You need not keep records, files, emails or \
             chat messages for it any more; your usual rules apply again.\n\n\
             انتهى الحجز القانوني \"{matter}\". لم يعد مطلوبًا منك الاحتفاظ بالسجلات أو الملفات أو \
             البريد أو رسائل المحادثة من أجله، وتسري عليك القواعد المعتادة من جديد."
        ),
    )
}

/// Queues one plain message in `tx`.
async fn send_plain(
    tx: &mut attome_db::Tx<'_>,
    to: String,
    subject: String,
    text_body: String,
) -> Result<(), AppError> {
    attome_jobs::enqueue_in_tx(
        tx,
        attome_core::jobs::EngineJob::SendEmail(Box::new(attome_email::EmailMessage {
            to,
            subject,
            text_body,
            html_body: None,
            delivery_id: None,
            from_override: None,
            message_id: None,
            in_reply_to: None,
            references: None,
            communication_id: None,
            attachments: Vec::new(),
            stream: Default::default(),
            list_unsubscribe: None,
        })),
    )
    .await
    .map_err(AppError::internal)
}

/// Makes `users` custodians of `hold` and tells the new ones by email; whom it
/// told. The caller checked that the hold is in force and commits.
async fn tell_people(
    state: &EngineState,
    tx: &mut attome_db::Tx<'_>,
    hold: Uuid,
    matter: &str,
    users: &[Uuid],
    told_by: Uuid,
) -> Result<Vec<Uuid>, AppError> {
    if users.is_empty() || users.len() > MAX_CUSTODIANS {
        return Err(AppError::Validation(format!(
            "user_ids has 1 to {MAX_CUSTODIANS} users"
        )));
    }
    let known: i64 = sqlx::query_scalar(
        "SELECT count(DISTINCT id) FROM user_account WHERE id = ANY($1) AND is_active",
    )
    .bind(users)
    .fetch_one(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let distinct: std::collections::BTreeSet<&Uuid> = users.iter().collect();
    if usize::try_from(known).unwrap_or(0) != distinct.len() {
        return Err(AppError::Validation(
            "every user must exist and be active".into(),
        ));
    }
    let added: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "WITH added AS ( \
           INSERT INTO legal_hold_custodian (hold_ref, user_ref, notified_by) \
           SELECT $1, u, $2 FROM unnest($3::uuid[]) AS u \
           ON CONFLICT DO NOTHING RETURNING user_ref) \
         SELECT a.user_ref, u.email FROM added a JOIN user_account u ON u.id = a.user_ref",
    )
    .bind(hold)
    .bind(told_by)
    .bind(users)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let link = format!(
        "{}/xrm/legal-holds/{hold}",
        state.base.config.frontend_url().trim_end_matches('/')
    );
    let (subject, text) = custodian_notice(matter, &link);
    for (_, email) in &added {
        if let Some(email) = email {
            send_plain(tx, email.clone(), subject.clone(), text.clone()).await?;
        }
    }
    attome_audit::security::write_security_event(
        tx,
        &attome_audit::audit_service(state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Security,
            attome_audit::AuditOperation::Update,
            told_by,
            "legal_hold",
            Some(hold),
        )
        .named("legal_hold.custodians")
        .comment(format!("{} custodian(s) told", added.len())),
    )
    .await?;
    Ok(added.into_iter().map(|(user, _)| user).collect())
}

/// Tells everybody who kept something for `matter` that it is over, as soon as
/// none of the holds they were named in is in force any more. One message per
/// person, however many holds the matter had; nobody is told twice. The caller
/// released the holds and commits.
pub(crate) async fn tell_released(
    tx: &mut attome_db::Tx<'_>,
    matter: &str,
) -> Result<(), AppError> {
    let people: Vec<String> = sqlx::query_scalar(
        "WITH done AS ( \
           UPDATE legal_hold_custodian c SET release_told_at = now() \
             FROM legal_hold h \
            WHERE h.id = c.hold_ref AND h.matter_reference = $1 AND h.is_deleted = false \
              AND h.released_at IS NOT NULL AND c.release_told_at IS NULL \
              AND NOT EXISTS ( \
                  SELECT 1 FROM legal_hold_custodian o JOIN legal_hold open ON open.id = o.hold_ref \
                   WHERE o.user_ref = c.user_ref AND open.matter_reference = $1 \
                     AND open.is_deleted = false AND open.released_at IS NULL) \
           RETURNING c.user_ref) \
         SELECT DISTINCT u.email FROM done d JOIN user_account u ON u.id = d.user_ref \
          WHERE u.is_active AND u.email IS NOT NULL",
    )
    .bind(matter)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let (subject, text) = release_notice(matter);
    for email in people {
        send_plain(tx, email, subject.clone(), text.clone()).await?;
    }
    Ok(())
}

/// Ask people to keep what a hold covers
///
/// R4-T1: adds custodians to an active hold and emails each new one the
/// notice with a link to acknowledge it. Someone already a custodian is not
/// told again.
#[utoipa::path(
    post,
    path = "/api/v1/admin/legal-holds/{id}/custodians",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The hold")),
    request_body = AddCustodiansBody,
    responses(
        (status = 200, description = "The users newly told", body = Vec<Uuid>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such active hold", body = ErrorResponse),
        (status = 422, description = "No users, too many, or a user that does not exist", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Update)])))),
)]
async fn add_custodians(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Json(body): Json<AddCustodiansBody>,
) -> Result<Json<Vec<Uuid>>, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let matter: Option<String> = sqlx::query_scalar(
        "SELECT matter_reference FROM legal_hold \
          WHERE id = $1 AND is_deleted = false AND released_at IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let matter = matter.ok_or(AppError::NotFound)?;
    let told = tell_people(&state, &mut tx, id, &matter, &body.user_ids, ctx.user_id).await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(Json(told))
}

/// A hold's custodians
///
/// R4-T1: who was told, when, and who has acknowledged.
#[utoipa::path(
    get,
    path = "/api/v1/admin/legal-holds/{id}/custodians",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The hold"), OnePageQuery),
    responses(
        (status = 200, description = "A page of custodians", body = PaginatedResponse<HoldCustodian>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_custodians(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Query(q): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<HoldCustodian>>, AppError> {
    let window = q.window();
    let rows: Vec<HoldCustodian> = sqlx::query_as(
        "SELECT c.user_ref AS user_id, u.email, c.notified_at, c.acknowledged_at \
           FROM legal_hold_custodian c LEFT JOIN user_account u ON u.id = c.user_ref \
          WHERE c.hold_ref = $1 ORDER BY c.notified_at, c.user_ref LIMIT $2 OFFSET $3",
    )
    .bind(id)
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 =
        sqlx::query_scalar("SELECT count(*) FROM legal_hold_custodian WHERE hold_ref = $1")
            .bind(id)
            .fetch_one(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    Ok(Json(PaginatedResponse::new(
        rows,
        total,
        window.page,
        window.page_size,
    )))
}

/// A legal hold notice, as the person it was sent to reads it.
#[derive(Serialize, sqlx::FromRow, ToSchema)]
struct LegalHoldNotice {
    matter_reference: String,
    notified_at: DateTime<Utc>,
    acknowledged_at: Option<DateTime<Utc>>,
    released_at: Option<DateTime<Utc>>,
}

/// Read a legal hold notice
///
/// What the signed-in custodian must keep, when they were told and whether they acknowledged it. Only
/// a custodian of the hold reads it.
#[utoipa::path(
    get,
    path = "/api/v1/legal-holds/{id}",
    tag = "compliance",
    params(("id" = Uuid, Path, description = "The hold")),
    responses(
        (status = 200, description = "The notice", body = LegalHoldNotice),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 404, description = "The caller is not a custodian of this hold", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn read_notice(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<Json<LegalHoldNotice>, AppError> {
    let notice: Option<LegalHoldNotice> = sqlx::query_as(
        "SELECT h.matter_reference, c.notified_at, c.acknowledged_at, h.released_at \
           FROM legal_hold_custodian c JOIN legal_hold h ON h.id = c.hold_ref \
          WHERE c.hold_ref = $1 AND c.user_ref = $2 AND h.is_deleted = false",
    )
    .bind(id)
    .bind(ctx.user_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    notice.map(Json).ok_or(AppError::NotFound)
}

/// Acknowledge a legal hold notice
///
/// R4-T1: the signed-in custodian confirms they received the notice. Only a
/// custodian of the hold may; acknowledging again changes nothing.
#[utoipa::path(
    post,
    path = "/api/v1/legal-holds/{id}/acknowledge",
    tag = "compliance",
    params(("id" = Uuid, Path, description = "The hold")),
    responses(
        (status = 204, description = "Acknowledged"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 404, description = "The caller is not a custodian of this hold", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Update)])))),
)]
async fn acknowledge_hold(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let custodian: Option<Option<DateTime<Utc>>> = sqlx::query_scalar(
        "UPDATE legal_hold_custodian SET acknowledged_at = COALESCE(acknowledged_at, now()) \
          WHERE hold_ref = $1 AND user_ref = $2 RETURNING acknowledged_at",
    )
    .bind(id)
    .bind(ctx.user_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    require_custodian(custodian.is_some())?;
    attome_audit::security::write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::security::SecurityEvent::new(
            attome_audit::security::MandatoryCategory::Security,
            attome_audit::AuditOperation::Update,
            ctx.user_id,
            "legal_hold",
            Some(id),
        )
        .named("legal_hold.acknowledge"),
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(StatusCode::NO_CONTENT)
}

/// R4-T1: only a custodian of the hold acknowledges it; anyone else gets the
/// same 404 as a hold that does not exist.
fn require_custodian(is_custodian: bool) -> Result<(), AppError> {
    if is_custodian {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/legal-holds",
            get(list_holds).post(place_hold),
        )
        .route("/api/v1/admin/legal-holds/{id}/release", post(release_hold))
        .route(
            "/api/v1/admin/legal-holds/{id}/custodians",
            get(list_custodians).post(add_custodians),
        )
        .route("/api/v1/legal-holds/{id}", get(read_notice))
        .route(
            "/api/v1/legal-holds/{id}/acknowledge",
            post(acknowledge_hold),
        )
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI document. Separate per file
/// because `#[utoipa::path]` generates a `__path_*` type with the handler's
/// own visibility, and these handlers are module-private — the crate's
/// `openapi()` merges every fragment back into one document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(
    list_holds,
    place_hold,
    release_hold,
    add_custodians,
    list_custodians,
    read_notice,
    acknowledge_hold
))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hold_scope_record_entity_and_linked_mail() {
        let account = Uuid::from_u128(1);
        let other = Uuid::from_u128(2);
        let mail = Uuid::from_u128(9);
        // A hold on one account keeps that account, not another.
        assert!(hold_scope_covers(
            "account",
            Some(account),
            "account",
            account,
            &[]
        ));
        assert!(!hold_scope_covers(
            "account",
            Some(account),
            "account",
            other,
            &[]
        ));
        // A whole-entity hold keeps every record of it.
        assert!(hold_scope_covers("account", None, "account", other, &[]));
        // Captured mail linked to the held account is kept too.
        assert!(hold_scope_covers(
            "account",
            Some(account),
            "communication",
            mail,
            &[("contact", other), ("account", account)]
        ));
        assert!(!hold_scope_covers(
            "account",
            Some(account),
            "communication",
            mail,
            &[("account", other)]
        ));
        // Links only extend holds to communications.
        assert!(!hold_scope_covers(
            "account",
            Some(account),
            "task",
            mail,
            &[("account", account)]
        ));
    }

    #[test]
    fn hold_scope_notice_is_bilingual_and_carries_the_link() {
        let (subject, body) =
            custodian_notice("Case 42", "https://crm.example.sa/xrm/legal-holds/1");
        assert!(subject.contains("Case 42") && subject.contains("حجز قانوني"));
        assert_eq!(
            body.matches("https://crm.example.sa/xrm/legal-holds/1")
                .count(),
            2
        );
        // Its end is told in both languages too, and asks for nothing.
        let (subject, body) = release_notice("Case 42");
        assert!(subject.contains("released: Case 42") && subject.contains("انتهاء"));
        assert_eq!(body.matches("Case 42").count(), 2);
        assert!(!body.contains("http"));
        assert!(require_custodian(true).is_ok());
        assert!(matches!(require_custodian(false), Err(AppError::NotFound)));
    }
}
