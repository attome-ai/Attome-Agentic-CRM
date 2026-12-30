//! M52 Phase 1 (D-465) — outbound compose/reply for `communication`.
//!
//! A draft (`email.draft`, the assistant's) is sent by `compose` when the
//! request names it, in the thread of the message it answers, and `discard`
//! throws one away: `communication` is append-only, so the generic delete
//! does not.
//!
//! Two channels only, per the Phase 1 scope decision: `email` (rides M51's
//! `SendEmail` job path, `attome_email`/`attome_jobs`) and `internal` (in-platform
//! messaging between users — `recipient_user_ids`, an in-app notification via
//! `attome_notification::dispatch`, never customer-visible). Explicitly **not**
//! in scope: the inbound mailbox connector (M59, a separate connector kind),
//! attachments (M55), and response-time metrics (M27) — see
//! `document/module-master-plans/M52-communication.md`.
//!
//! Both routes write the `communication` row and its `communication_event`
//! "queued" child row(s) in the SAME transaction as the `SendEmail` job
//! enqueue (email channel only) — see `communication_event_seed.rs`'s doc
//! comment for why that atomicity matters. The one thing the generic
//! `entity_mutation::create_one` primitive genuinely cannot express is
//! `thread_id`'s self-reference on a fresh compose (the row's own id isn't
//! known until after the insert): handled with a single scoped
//! parameterized `UPDATE ... WHERE id = $1`, same transaction, immediately
//! after the insert — see `write_communication`'s doc comment.
//!
//! Authorization mirrors `entity_crud/related.rs` and `files.rs`: the route
//! carries a real `{entity}` path segment so `Authorized<RecordScoped<Update>>`
//! self-enforces the entity-level privilege, and the handler additionally
//! calls `require_record_access` for the specific record — composing (or
//! replying to) a communication about a record is authorized as an `update`
//! on that record, the same posture `files.rs` takes for attaching a file.

use attome_core::EngineState;
use attome_notification::communication::{
    CommunicationResponse, SendOptions, discard_draft, notify_internal_recipients,
    validate_recipients, write_communication_with,
};
use attome_security::RecordAction;
use attome_security::record_action::Update;
use attome_server::authz::{Authorized, RecordScoped};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, post},
};
use chrono::{DateTime, Utc};
use object_store::ObjectStoreExt;
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

use attome_records::entity_crud::{require_record_access, resolve_entity};

#[derive(Deserialize, ToSchema)]
pub struct ComposeRequest {
    /// `email` or `internal` — Phase 1 accepts no other value (see this
    /// module's doc comment).
    pub channel: String,
    /// Recipient email addresses. Required, non-empty, for `channel=email`;
    /// ignored otherwise.
    #[serde(default)]
    pub to: Vec<String>,
    /// Recipient `user_account` ids. Required, non-empty, for
    /// `channel=internal`; ignored otherwise.
    #[serde(default)]
    pub recipient_user_ids: Vec<Uuid>,
    pub subject: String,
    pub body: String,
    /// J1-T1: send no earlier than this (email only, up to 90 days ahead).
    /// The author's signature is appended to an email either way.
    #[serde(default)]
    pub send_at: Option<DateTime<Utc>>,
    /// J1-T2: the record's own files to send with an email, by file key (at
    /// most 10, 10 MiB together).
    #[serde(default)]
    pub attachments: Vec<String>,
    /// The draft on this record the email was written from. It is taken
    /// away when the email goes out, which joins the thread of the message
    /// the draft answers; one that is no longer there is refused, so a
    /// draft goes out once.
    #[serde(default)]
    pub draft: Option<Uuid>,
}

impl std::fmt::Debug for ComposeRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ComposeRequest").finish_non_exhaustive()
    }
}

#[derive(Deserialize, ToSchema)]
pub struct ReplyRequest {
    pub body: String,
    /// Who gets the answer to an email. Left out: whoever wrote a received
    /// one, or everybody a sent one went to.
    #[serde(default)]
    pub to: Vec<String>,
    /// Left out: "Re: " and the subject of the message.
    #[serde(default)]
    pub subject: Option<String>,
    /// J1-T1: send no earlier than this (email only, up to 90 days ahead).
    #[serde(default)]
    pub send_at: Option<DateTime<Utc>>,
    /// J1-T2: the record's own files to send with the reply, by file key.
    #[serde(default)]
    pub attachments: Vec<String>,
}

impl std::fmt::Debug for ReplyRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ReplyRequest").finish_non_exhaustive()
    }
}

#[derive(sqlx::FromRow)]
struct ParentRow {
    id: Uuid,
    channel: String,
    direction: Option<String>,
    thread_id: Option<Uuid>,
    from_address: Option<String>,
    author_id: Option<Uuid>,
    to_addresses: Option<String>,
    recipient_user_ids: Option<String>,
    subject: Option<String>,
    message_id: Option<String>,
    references_header: Option<String>,
    entity_name: String,
    record_id: String,
}

struct ParentCommunication {
    id: Uuid,
    channel: String,
    /// It came in from outside.
    received: bool,
    thread_id: Uuid,
    from_address: Option<String>,
    author_id: Option<Uuid>,
    to_addresses: Vec<String>,
    recipient_user_ids: Vec<Uuid>,
    subject: String,
    message_id: Option<String>,
    references_header: Option<String>,
}

/// Loads the message being replied to and confirms it really belongs to the
/// `{entity}/{id}` the reply route's own path names — a defense-in-depth
/// check, not the authorization decision itself (that is
/// `require_record_access` on `entity_name`/`record_id`, called by both
/// handlers before this runs).
async fn fetch_parent(
    state: &EngineState,
    comm_id: Uuid,
    entity_name: &str,
    record_id: Uuid,
) -> Result<ParentCommunication, AppError> {
    let row: Option<ParentRow> = sqlx::query_as(
        r#"SELECT id, channel, direction, thread_id, from_address, author_id,
                  to_addresses, recipient_user_ids, subject,
                  message_id, references_header, entity_name, record_id
             FROM "communication"
            WHERE id = $1 AND is_active IS NOT FALSE"#,
    )
    .bind(comm_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let row = row.ok_or(AppError::NotFound)?;

    let parent_record_id = Uuid::parse_str(&row.record_id)
        .map_err(|_| AppError::internal("communication.record_id was not a UUID"))?;
    if row.entity_name != entity_name || parent_record_id != record_id {
        return Err(AppError::Validation(
            "communication does not belong to this record".into(),
        ));
    }

    Ok(ParentCommunication {
        id: row.id,
        channel: row.channel,
        received: row.direction.as_deref() == Some("inbound"),
        thread_id: row.thread_id.unwrap_or(row.id),
        from_address: row.from_address.filter(|a| !a.trim().is_empty()),
        author_id: row.author_id,
        to_addresses: row
            .to_addresses
            .map(|s| {
                s.split(',')
                    .map(|a| a.trim().to_string())
                    .filter(|a| !a.is_empty())
                    .collect()
            })
            .unwrap_or_default(),
        recipient_user_ids: row
            .recipient_user_ids
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .map(|ids| ids.iter().filter_map(|s| Uuid::parse_str(s).ok()).collect())
            .unwrap_or_default(),
        subject: row.subject.unwrap_or_default(),
        message_id: row.message_id,
        references_header: row.references_header,
    })
}

/// What an email carries of the message it answers.
#[derive(Default, sqlx::FromRow)]
struct Answered {
    id: Option<Uuid>,
    thread_id: Option<Uuid>,
    message_id: Option<String>,
    references_header: Option<String>,
}

/// The message the draft on a record answers; nothing when it is a new email.
/// Whether the draft is still there is settled when it is taken away.
async fn answered_by_draft(
    state: &EngineState,
    draft: Uuid,
    entity_name: &str,
    record_id: Uuid,
) -> Result<Answered, AppError> {
    Ok(sqlx::query_as(
        r#"SELECT m.id, COALESCE(m.thread_id, m.id) AS thread_id, m.message_id, m.references_header
             FROM "communication" d
             JOIN "communication" m ON m.id = d.in_reply_to AND m.is_active IS NOT FALSE
            WHERE d.id = $1 AND d.entity_name = $2 AND d.record_id = $3"#,
    )
    .bind(draft)
    .bind(entity_name)
    .bind(record_id.to_string())
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .unwrap_or_default())
}

/// Who an answer to `parent` goes to: the addresses, or the colleagues. An
/// email goes to `asked`, else to whoever wrote a received one, else to
/// everybody a sent one went to; a message between colleagues to everybody in
/// it but `me`. Any other channel is answered in its own conversation, which
/// is what really sends there. Pure.
fn receivers(
    parent: &ParentCommunication,
    asked: &[String],
    me: Uuid,
) -> Result<(Vec<String>, Vec<Uuid>), AppError> {
    match parent.channel.as_str() {
        "email" => {
            let known: &[String] = match (&parent.from_address, parent.received) {
                (Some(from), true) => std::slice::from_ref(from),
                (None, true) => &[],
                (_, false) => &parent.to_addresses,
            };
            let to = if asked.is_empty() { known } else { asked };
            if to.is_empty() {
                return Err(AppError::in_words(
                    "Say who gets the answer: who wrote this email is not known.",
                    "حدد من يستلم الرد: مرسل هذه الرسالة غير معروف.",
                ));
            }
            validate_recipients("email", to, &[])
        }
        "internal" => {
            let mut others: Vec<Uuid> = Vec::new();
            for id in parent.author_id.iter().chain(&parent.recipient_user_ids) {
                if *id != me && !others.contains(id) {
                    others.push(*id);
                }
            }
            let to = if others.is_empty() {
                &parent.recipient_user_ids
            } else {
                &others
            };
            validate_recipients("internal", &[], to)
        }
        _ => Err(AppError::in_words(
            "Only an email or a message between colleagues is answered here. Answer this one in its own conversation.",
            "يُرد هنا على البريد الإلكتروني والرسائل بين الزملاء فقط. رد على هذه الرسالة في محادثتها.",
        )),
    }
}

/// Send a message on a record
///
/// Send a message on a record. Needs update access to the entity's records. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/{entity}/{id}/communications",
    tag = "entity",
    params(("entity" = String, Path, description = "The entity's logical name"), ("id" = Uuid, Path, description = "The record")),
    request_body = ComposeRequest,
    responses(
        (status = 201, description = "Success", body = CommunicationResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Record not found", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Entity, attome_audit::AuditOperation::Create)])))),
)]
async fn compose(
    State(state): State<EngineState>,
    ctx: Authorized<RecordScoped<Update>>,
    Path((entity_input, record_id)): Path<(String, Uuid)>,
    Json(body): Json<ComposeRequest>,
) -> Result<(StatusCode, Json<CommunicationResponse>), AppError> {
    let (entity_id, entity_name, _, _) = resolve_entity(&state, &entity_input).await?;
    require_record_access(
        &state,
        &ctx,
        entity_id,
        &entity_name,
        record_id,
        RecordAction::Update,
    )
    .await?;

    let (to, recipient_user_ids) =
        validate_recipients(&body.channel, &body.to, &body.recipient_user_ids)?;
    let subject = body.subject.trim();
    if subject.is_empty() {
        return Err(AppError::Validation("subject is required".into()));
    }
    let text = body.body.trim();
    if text.is_empty() {
        return Err(AppError::Validation("body is required".into()));
    }

    let attachments =
        record_attachments(&state, &entity_name, record_id, &body.attachments).await?;
    let answered = match body.draft {
        Some(draft) => answered_by_draft(&state, draft, &entity_name, record_id).await?,
        None => Answered::default(),
    };
    let outcome = write_communication_with(
        &state,
        &ctx,
        ctx.user_id,
        &entity_name,
        record_id,
        &body.channel,
        "outbound",
        &to,
        &recipient_user_ids,
        subject,
        text,
        answered.id,
        answered.thread_id,
        answered.message_id.as_deref(),
        answered.references_header.as_deref(),
        SendOptions {
            send_at: body.send_at,
            signature: true,
            attachments,
            draft: body.draft,
        },
    )
    .await?;

    if body.channel == "internal" {
        notify_internal_recipients(
            &state,
            &recipient_user_ids,
            &entity_name,
            record_id,
            subject,
        )
        .await;
    }

    Ok((StatusCode::CREATED, Json(outcome)))
}

/// Reply to a message on a record
///
/// Answers an email, or a message between colleagues, in its thread. Needs update access to the entity's records. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/{entity}/{id}/communications/{comm_id}/reply",
    tag = "entity",
    params(
        ("entity" = String, Path, description = "The entity's logical name"),
        ("id" = Uuid, Path, description = "The record"),
        ("comm_id" = Uuid, Path, description = "The message"),
    ),
    request_body = ReplyRequest,
    responses(
        (status = 201, description = "Success", body = CommunicationResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Record or communication not found", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Entity, attome_audit::AuditOperation::Create)])))),
)]
async fn reply(
    State(state): State<EngineState>,
    ctx: Authorized<RecordScoped<Update>>,
    Path((entity_input, record_id, comm_id)): Path<(String, Uuid, Uuid)>,
    Json(body): Json<ReplyRequest>,
) -> Result<(StatusCode, Json<CommunicationResponse>), AppError> {
    let (entity_id, entity_name, _, _) = resolve_entity(&state, &entity_input).await?;
    require_record_access(
        &state,
        &ctx,
        entity_id,
        &entity_name,
        record_id,
        RecordAction::Update,
    )
    .await?;

    let parent = fetch_parent(&state, comm_id, &entity_name, record_id).await?;
    let (to, colleagues) = receivers(&parent, &body.to, ctx.user_id)?;

    let text = body.body.trim();
    if text.is_empty() {
        return Err(AppError::Validation("body is required".into()));
    }
    let written = body.subject.as_deref().map(str::trim);
    let subject = if let Some(subject) = written.filter(|s| !s.is_empty()) {
        subject.to_owned()
    } else if parent
        .subject
        .trim_start()
        .to_lowercase()
        .starts_with("re:")
    {
        parent.subject.clone()
    } else {
        format!("Re: {}", parent.subject)
    };

    let attachments =
        record_attachments(&state, &entity_name, record_id, &body.attachments).await?;
    let outcome = write_communication_with(
        &state,
        &ctx,
        ctx.user_id,
        &entity_name,
        record_id,
        &parent.channel,
        "outbound",
        &to,
        &colleagues,
        &subject,
        text,
        Some(parent.id),
        Some(parent.thread_id),
        parent.message_id.as_deref(),
        parent.references_header.as_deref(),
        SendOptions {
            send_at: body.send_at,
            signature: true,
            attachments,
            draft: None,
        },
    )
    .await?;

    if parent.channel == "internal" {
        notify_internal_recipients(&state, &colleagues, &entity_name, record_id, &subject).await;
    }

    Ok((StatusCode::CREATED, Json(outcome)))
}

/// Discard a draft on a record
///
/// Throws an email away that was only drafted on the record; nothing was sent. A message that went out stays. Needs update access to the entity's records. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/{entity}/{id}/communications/{comm_id}",
    operation_id = "discard_draft",
    tag = "entity",
    params(
        ("entity" = String, Path, description = "The entity's logical name"),
        ("id" = Uuid, Path, description = "The record"),
        ("comm_id" = Uuid, Path, description = "The draft"),
    ),
    responses(
        (status = 204, description = "The draft is gone"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Record not found", body = ErrorResponse),
        (status = 409, description = "The draft is under an active legal hold", body = ErrorResponse),
        (status = 422, description = "It is no draft on this record, or no longer there", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Entity, attome_audit::AuditOperation::SoftDelete)])))),
)]
async fn discard(
    State(state): State<EngineState>,
    ctx: Authorized<RecordScoped<Update>>,
    Path((entity_input, record_id, comm_id)): Path<(String, Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    let (entity_id, entity_name, _, _) = resolve_entity(&state, &entity_input).await?;
    require_record_access(
        &state,
        &ctx,
        entity_id,
        &entity_name,
        record_id,
        RecordAction::Update,
    )
    .await?;
    discard_draft(&state, &ctx, ctx.user_id, &entity_name, record_id, comm_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The most files one email carries.
const MAX_ATTACHMENTS: usize = 10;

/// J1-T2: the record's own files named by `keys` (its live mirrored
/// documents, `attome_document`), read from storage before any transaction
/// and refused together over [`attome_email::MAX_ATTACHMENT_BYTES`]. A key
/// that is not one of the record's files is refused, so an email can never
/// carry another record's file.
async fn record_attachments(
    state: &EngineState,
    entity_name: &str,
    record_id: Uuid,
    keys: &[String],
) -> Result<Vec<attome_email::EmailAttachment>, AppError> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    if keys.len() > MAX_ATTACHMENTS {
        return Err(AppError::Validation(format!(
            "an email carries at most {MAX_ATTACHMENTS} files"
        )));
    }
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT DISTINCT ON (file) file, name FROM attome_document \
         WHERE entity_name = $1 AND record_id = $2 AND file = ANY($3) AND is_active = true",
    )
    .bind(entity_name)
    .bind(record_id.to_string())
    .bind(keys)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if let Some(missing) = keys
        .iter()
        .find(|k| !rows.iter().any(|(file, _)| file == *k))
    {
        return Err(AppError::Validation(format!(
            "attachments: {missing} is not a file of this record"
        )));
    }
    let mut total = 0usize;
    let mut out = Vec::with_capacity(rows.len());
    for (file, name) in rows {
        let path = object_store::path::Path::parse(&file)
            .map_err(|e| AppError::internal(format!("invalid file key: {e}")))?;
        let bytes = state
            .base
            .storage
            .store()
            .get(&path)
            .await
            .map_err(|e| AppError::internal(format!("reading an attachment failed: {e}")))?
            .bytes()
            .await
            .map_err(|e| AppError::internal(format!("reading an attachment failed: {e}")))?;
        total += bytes.len();
        if total > attome_email::MAX_ATTACHMENT_BYTES {
            return Err(AppError::Validation(
                "attachments: the files together are over 10 MiB".into(),
            ));
        }
        out.push(attome_email::EmailAttachment {
            content_type: content_type_of(&name).to_owned(),
            filename: name,
            content_base64: base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                &bytes,
            ),
        });
    }
    Ok(out)
}

/// A MIME type from a file name's extension; `application/octet-stream`
/// when unknown. Pure.
fn content_type_of(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// System-authored append to `communication_event`'s delivery-status
/// timeline — called from `crates/server/src/jobs.rs`'s `SendEmail` arm once
/// a send's real outcome (`sent`/`failed`) is known. A background job has no
/// acting user and no `SecurityContext`/`EngineState`-shaped request context, so
/// this writes the append-only row directly rather than through
/// `entity_mutation::create_one` — `created_by`/`organization_ref`/`owner_ref`
/// stay `NULL`, which `attome-metadata`'s provisioned table shape allows (none of
/// the three carry a `NOT NULL` constraint, see `attome-metadata/src/provision/
/// table.rs`). The row still carries everything a human caller needs: it is
/// read only via the `communication_id` lookup from a `communication` row
/// the caller already had access to (the Communications panel embeds this as
/// a related grid), so it needs no record-level access grant of its own. The
/// one accepted gap: this bypasses the generic engine's outbox write
/// (`write_entity_change_event`), so nothing here fires a workflow trigger or
/// search-reindex hook on a delivery-status change — no such consumer exists
/// yet for this new entity; revisit if one is added.
pub async fn record_delivery_event(
    db: &attome_db::DbPool,
    communication_id: Uuid,
    event_type: &str,
    detail: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"INSERT INTO "communication_event" (communication_id, event_type, detail, occurred_at)
           VALUES ($1, $2, $3, NOW())"#,
    )
    .bind(communication_id)
    .bind(event_type)
    .bind(detail)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/{entity}/{id}/communications", post(compose))
        .route(
            "/api/v1/{entity}/{id}/communications/{comm_id}",
            delete(discard),
        )
        .route(
            "/api/v1/{entity}/{id}/communications/{comm_id}/reply",
            post(reply),
        )
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document. Separate per file because `#[utoipa::path]` generates a
/// `__path_*` type with the handler's own visibility, and these handlers are
/// module-private — the crate's `openapi_document` merges every fragment
/// back into one document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(compose, reply, discard))]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a failed test step should panic")]
mod tests {
    use super::*;

    fn message(channel: &str, received: bool) -> ParentCommunication {
        ParentCommunication {
            id: Uuid::now_v7(),
            channel: channel.into(),
            received,
            thread_id: Uuid::now_v7(),
            from_address: None,
            author_id: None,
            to_addresses: vec!["help@us.sa".into(), "sales@us.sa".into()],
            recipient_user_ids: Vec::new(),
            subject: "Your offer".into(),
            message_id: None,
            references_header: None,
        }
    }

    #[test]
    fn an_answer_to_an_email_goes_to_whoever_is_at_the_other_end() {
        let me = Uuid::now_v7();
        let to = |parent: &ParentCommunication, asked: &[String]| {
            receivers(parent, asked, me).map(|(to, _)| to)
        };
        let sent = message("email", false);
        assert_eq!(to(&sent, &[]).unwrap(), ["help@us.sa", "sales@us.sa"]);

        let mut received = message("email", true);
        assert!(
            matches!(to(&received, &[]), Err(AppError::Translated { .. })),
            "it never goes back to our own mailbox"
        );
        received.from_address = Some("sara@customer.sa".into());
        assert_eq!(to(&received, &[]).unwrap(), ["sara@customer.sa"]);
        assert_eq!(
            to(&received, &["boss@customer.sa".into()]).unwrap(),
            ["boss@customer.sa"]
        );
        assert!(to(&received, &["nobody".into()]).is_err());
    }

    #[test]
    fn an_answer_between_colleagues_goes_to_everybody_but_its_writer() {
        let [me, author, other] = [Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7()];
        let mut parent = message("internal", false);
        parent.author_id = Some(author);
        parent.recipient_user_ids = vec![me, other];
        assert_eq!(receivers(&parent, &[], me).unwrap().1, [author, other]);
        assert_eq!(receivers(&parent, &[], author).unwrap().1, [me, other]);
        // A note to oneself is answered to oneself.
        parent.author_id = Some(me);
        parent.recipient_user_ids = vec![me];
        assert_eq!(receivers(&parent, &[], me).unwrap().1, [me]);
    }

    #[test]
    fn nothing_is_said_to_be_sent_on_a_channel_that_is_not_sent_here() {
        for channel in ["sms", "whatsapp", "web_chat", "call"] {
            let refused = receivers(&message(channel, true), &[], Uuid::now_v7());
            assert!(
                matches!(refused, Err(AppError::Translated { .. })),
                "{channel}"
            );
        }
    }
}
