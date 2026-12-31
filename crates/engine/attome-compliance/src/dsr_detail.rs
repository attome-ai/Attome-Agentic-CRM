//! One personal data request in full: where the person's data may be, what
//! answering it did, the copies to hand over, and closing it by hand.
//!
//! `dsr_subject` finds the places. Copies, erasure and restriction have routes
//! that do the work (`dsr_admin`, `dsr_restriction`); `POST …/close` records
//! what was done about a request answered in another way (a correction made
//! through the ordinary record API, an objection, a person nothing is held
//! about), or why it is turned down.

use std::collections::BTreeMap;

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::EngineState;
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use futures_util::StreamExt;
use object_store::{ObjectStoreExt, path::Path as ObjectPath};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::dsr_admin::{ACTION_DSR_FULFILL_ERASURE, DsrRequestSummary, DsrScope, request_by_id};
use crate::dsr_copies::file_of;
use crate::dsr_subject::{Reference, Rows, SubjectPlace, find_places, place_of, refuse_unchanging};

/// The most characters a closing note keeps.
pub const MAX_RESOLUTION_CHARS: usize = 4_000;

/// What answering a request did with one record type.
#[derive(Debug, PartialEq, Eq, Serialize, ToSchema)]
struct DsrOutcome {
    /// The record type; or `memory` (what the assistant remembered), or the
    /// name of another list about the person, such as `webportal_consent`.
    entity_logicalname: String,
    /// Records copied, erased or restricted.
    records: i64,
    /// Left out because a legal hold keeps them.
    withheld: i64,
    /// `…/files/{entity_logicalname}` holds the copy; an erasure of the
    /// person's data takes it away.
    file: bool,
}

/// A request with everything needed to answer it.
#[derive(Serialize, ToSchema)]
struct DsrRequestDetail {
    #[serde(flatten)]
    request: DsrRequestSummary,
    /// While the request is open: where the person's data was found.
    places: Vec<SubjectPlace>,
    /// Once it is answered: what was done.
    outcome: Vec<DsrOutcome>,
    /// When a restriction was lifted again; null while it holds.
    lifted_at: Option<DateTime<Utc>>,
    /// The approval an erasure is waiting for.
    approval_request_id: Option<Uuid>,
    /// Where copies are stored, when that is outside the region this
    /// deployment keeps its data in (`deployment.data_region`).
    copies_leave_region: Option<String>,
}

/// What a request's evidence says was done, by record type. Pure.
fn outcome_of(evidence: Option<&str>) -> Vec<DsrOutcome> {
    let entries: Vec<serde_json::Value> = evidence
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default();
    let mut lines: BTreeMap<String, DsrOutcome> = BTreeMap::new();
    for entry in &entries {
        let text = |key: &str| entry.get(key).and_then(serde_json::Value::as_str);
        let number = |key: &str| entry.get(key).and_then(serde_json::Value::as_i64);
        let Some(entity) = text("entity_logicalname") else {
            continue;
        };
        let line = lines
            .entry(entity.to_owned())
            .or_insert_with(|| DsrOutcome {
                entity_logicalname: entity.to_owned(),
                records: 0,
                withheld: 0,
                file: false,
            });
        // A copy counts its rows; an erasure names each record it erased.
        line.records += number("exported_rows")
            .or_else(|| number("records"))
            .unwrap_or(1);
        line.withheld += number("withheld_for_legal_hold").unwrap_or(0);
        line.file |= file_of(entry).is_some();
    }
    lines.into_values().collect()
}

/// The stored copy named `name` in a request's evidence. Pure.
fn file_key(evidence: &str, name: &str) -> Option<String> {
    let entries: Vec<serde_json::Value> = serde_json::from_str(evidence).ok()?;
    entries
        .iter()
        .filter(|entry| {
            entry
                .get("entity_logicalname")
                .and_then(serde_json::Value::as_str)
                == Some(name)
        })
        .find_map(file_of)
        .map(str::to_owned)
}

/// Read a personal data request
///
/// The request; while it is open, every field that holds the person's reference with the records
/// found there; once it is answered, what was done. Compliance administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/dsr/requests/{id}",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The request")),
    responses(
        (status = 200, description = "Success", body = DsrRequestDetail),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such request", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_request(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
) -> Result<Json<DsrRequestDetail>, AppError> {
    let db = &state.base.db;
    let request = request_by_id(db, id).await?.ok_or(AppError::NotFound)?;
    let open = request.is_open();
    let places = if open {
        let reference = Reference::new(&state, &request.subject_reference);
        find_places(&state, &reference, Rows::of(&request.request_type)).await?
    } else {
        Vec::new()
    };

    let mut lifted_at = None;
    let outcome = if request.request_type == "restriction" {
        let rows: Vec<(String, i64, Option<DateTime<Utc>>)> = sqlx::query_as(
            "SELECT entity_logicalname, count(*), max(lifted_at) FROM processing_restriction \
              WHERE dsr_request_id = $1 GROUP BY entity_logicalname ORDER BY entity_logicalname",
        )
        .bind(id)
        .fetch_all(db)
        .await
        .map_err(AppError::internal)?;
        lifted_at = rows.iter().filter_map(|(_, _, lifted)| *lifted).max();
        rows.into_iter()
            .map(|(entity_logicalname, records, _)| DsrOutcome {
                entity_logicalname,
                records,
                withheld: 0,
                file: false,
            })
            .collect()
    } else {
        let evidence: Option<String> =
            sqlx::query_scalar("SELECT evidence_ref FROM dsr_request WHERE id = $1")
                .bind(id)
                .fetch_one(db)
                .await
                .map_err(AppError::internal)?;
        outcome_of(evidence.as_deref())
    };
    let approval_request_id: Option<Uuid> = if open && request.request_type == "erasure" {
        sqlx::query_scalar(
            "SELECT id FROM approval_request \
              WHERE action_type = $1 AND status = 'pending' AND payload->>'request_id' = $2 \
              ORDER BY id DESC LIMIT 1",
        )
        .bind(ACTION_DSR_FULFILL_ERASURE)
        .bind(id.to_string())
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
    } else {
        None
    };
    let stored_in = &state.base.config.storage.s3_region;
    let copies_leave_region = state
        .base
        .config
        .deployment
        .data_region
        .as_deref()
        .filter(|region| !region.eq_ignore_ascii_case(stored_in))
        .map(|_| stored_in.clone());

    Ok(Json(DsrRequestDetail {
        request,
        places,
        outcome,
        lifted_at,
        approval_request_id,
        copies_leave_region,
    }))
}

/// Look for a person's data in one more place
///
/// What a record type holds about the person of an open request, known by a field the request did
/// not find by itself: how many records, how many of them a legal hold keeps, and the newest five.
/// For an erasure the recycle bin counts too, and a type whose records never change once they are
/// saved is refused. Compliance administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/dsr/requests/{id}/places",
    tag = "admin",
    operation_id = "count_dsr_place",
    params(("id" = Uuid, Path, description = "The request"), DsrScope),
    responses(
        (status = 200, description = "Success", body = SubjectPlace),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such request", body = ErrorResponse),
        (status = 409, description = "The request is answered already", body = ErrorResponse),
        (status = 422, description = "No such record type or field, or one that cannot be searched or erased", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn count_place(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Query(scope): Query<DsrScope>,
) -> Result<Json<SubjectPlace>, AppError> {
    let request = request_by_id(&state.base.db, id)
        .await?
        .ok_or(AppError::NotFound)?;
    if !request.is_open() {
        return Err(AppError::Conflict("the request is answered already"));
    }
    if request.request_type == "erasure" {
        refuse_unchanging(&state, std::slice::from_ref(&scope))?;
    }
    let reference = Reference::new(&state, &request.subject_reference);
    let rows = Rows::of(&request.request_type);
    Ok(Json(place_of(&state, &scope, &reference, rows).await?))
}

/// Download one file of a person's data
///
/// A copy an answered access or portability request made: one record on each line, as JSON. The
/// download is on record. Compliance administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/dsr/requests/{id}/files/{name}",
    tag = "admin",
    operation_id = "download_dsr_file",
    params(
        ("id" = Uuid, Path, description = "The request"),
        ("name" = String, Path, description = "The record type, as the request's outcome names it"),
    ),
    responses(
        (status = 200, description = "The copy", content_type = "application/x-ndjson", body = String),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "The request made no such file, or it is gone", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn download_file(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path((id, name)): Path<(Uuid, String)>,
) -> Result<Response, AppError> {
    let evidence: Option<Option<String>> = sqlx::query_scalar(
        "SELECT evidence_ref FROM dsr_request \
          WHERE id = $1 AND is_deleted = false AND request_type IN ('access', 'portability')",
    )
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let key = evidence
        .flatten()
        .and_then(|evidence| file_key(&evidence, &name))
        .ok_or(AppError::NotFound)?;
    let path = ObjectPath::parse(&key).map_err(AppError::internal)?;
    let object = match state.base.storage.store().get(&path).await {
        Ok(object) => object,
        Err(object_store::Error::NotFound { .. }) => return Err(AppError::NotFound),
        Err(e) => return Err(AppError::internal(e)),
    };
    // Who took a copy of a person's data is on record before it leaves.
    SecurityTx::begin(
        &state,
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Export,
            ctx.user_id,
            "dsr_request",
            Some(id),
        )
        .named("dsr_file_downloaded")
        .comment(name.clone()),
    )
    .await?
    .commit()
    .await?;

    let body = Body::from_stream(
        object
            .into_stream()
            .map(|chunk| chunk.map_err(axum::Error::new)),
    );
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-ndjson".to_owned()),
            // `name` is one of the evidence's own: letters, digits and `_`.
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}.ndjson\""),
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
        body,
    )
        .into_response())
}

/// `POST …/close`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct CloseBody {
    /// `fulfilled` (it was answered) or `rejected` (it is turned down).
    pub outcome: String,
    /// What was done, or why the request is turned down.
    pub resolution: String,
}

/// The outcome and the note of a closing, checked. Pure.
pub fn check_closing(body: &CloseBody) -> Result<(&'static str, String), AppError> {
    let outcome = match body.outcome.trim() {
        "fulfilled" => "fulfilled",
        "rejected" => "rejected",
        _ => {
            return Err(AppError::Validation(
                "outcome is fulfilled or rejected".into(),
            ));
        }
    };
    let resolution = body.resolution.trim();
    if resolution.is_empty() || resolution.chars().count() > MAX_RESOLUTION_CHARS {
        return Err(AppError::Validation(format!(
            "resolution is 1 to {MAX_RESOLUTION_CHARS} characters"
        )));
    }
    Ok((outcome, resolution.to_owned()))
}

/// Close a personal data request
///
/// For a request that no route of its own answers: a correction made through the ordinary record
/// routes, an objection, a person nothing is held about. Records what was done, or turns the
/// request down with the reason. Compliance administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/dsr/requests/{id}/close",
    tag = "admin",
    operation_id = "close_dsr_request",
    params(("id" = Uuid, Path, description = "The request")),
    request_body = CloseBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Security, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The request is closed", body = DsrRequestSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "No open request with this id", body = ErrorResponse),
        (status = 422, description = "A bad outcome, or an empty or too long resolution", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn close_request(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    Json(body): Json<CloseBody>,
) -> Result<Json<DsrRequestSummary>, AppError> {
    let (outcome, resolution) = check_closing(&body)?;
    let mut tx = SecurityTx::begin(
        &state,
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Update,
            ctx.user_id,
            "dsr_request",
            Some(id),
        )
        .named("dsr_request_closed"),
    )
    .await?;
    let kind: Option<String> = sqlx::query_scalar(
        "UPDATE dsr_request SET status = $2, resolution = $3, \
                fulfilled_at = CASE WHEN $2 = 'fulfilled' THEN NOW() END, \
                row_version = row_version + 1, updated_at = NOW() \
          WHERE id = $1 AND status IN ('pending', 'blocked') AND is_deleted = false \
          RETURNING request_type",
    )
    .bind(id)
    .bind(outcome)
    .bind(&resolution)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let kind = kind.ok_or(AppError::Conflict("no open request with this id"))?;
    let request = request_by_id(&mut *tx, id)
        .await?
        .ok_or(AppError::NotFound)?;
    tx.event_mut().set_comment(format!("{kind} {outcome}"));
    tx.commit().await?;
    Ok(Json(request))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/dsr/requests/{id}", get(get_request))
        .route("/api/v1/admin/dsr/requests/{id}/places", get(count_place))
        .route(
            "/api/v1/admin/dsr/requests/{id}/files/{name}",
            get(download_file),
        )
        .route("/api/v1/admin/dsr/requests/{id}/close", post(close_request))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(get_request, count_place, download_file, close_request))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evidence_reads_as_one_line_for_each_record_type() {
        let copies = r#"[
            {"entity_logicalname":"contact","object_key":"dsr-exports/access/1/contact.ndjson","checksum":"ab","exported_rows":2,"withheld_for_legal_hold":1},
            {"entity_logicalname":"memory","object_key":"dsr-exports/access/1/memory.ndjson","checksum":"","exported_rows":0,"withheld_for_legal_hold":0}]"#;
        let lines = outcome_of(Some(copies));
        assert_eq!(lines.len(), 2);
        assert_eq!(
            (lines[0].records, lines[0].withheld, lines[0].file),
            (2, 1, true)
        );
        assert!(!lines[1].file);
        // Only a file that holds something is handed over.
        assert_eq!(
            file_key(copies, "contact").as_deref(),
            Some("dsr-exports/access/1/contact.ndjson")
        );
        assert_eq!(file_key(copies, "memory"), None);
        assert_eq!(file_key(copies, "lead"), None);
        // Nor one an erasure has taken away since.
        let taken = r#"[{"entity_logicalname":"contact","checksum":"ab","exported_rows":2}]"#;
        assert_eq!(file_key(taken, "contact"), None);
        let lines = outcome_of(Some(taken));
        assert_eq!((lines[0].records, lines[0].file), (2, false));

        let erased = r#"[{"entity_logicalname":"contact","record_id":"a","key_destroyed":true},
            {"entity_logicalname":"contact","record_id":"b","key_destroyed":false},
            {"entity_logicalname":"audit_consent","records":3}]"#;
        let lines = outcome_of(Some(erased));
        let counted: Vec<_> = lines
            .iter()
            .map(|line| (line.entity_logicalname.as_str(), line.records))
            .collect();
        assert_eq!(counted, [("audit_consent", 3), ("contact", 2)]);
        assert!(outcome_of(None).is_empty() && outcome_of(Some("no json")).is_empty());
    }

    #[test]
    fn closing_needs_an_outcome_and_a_note() {
        let body = |outcome: &str, resolution: &str| CloseBody {
            outcome: outcome.into(),
            resolution: resolution.into(),
        };
        assert_eq!(
            check_closing(&body("fulfilled", " Phone corrected ")).ok(),
            Some(("fulfilled", "Phone corrected".to_owned()))
        );
        assert!(check_closing(&body("rejected", "Data was accurate")).is_ok());
        assert!(check_closing(&body("done", "x")).is_err());
        assert!(check_closing(&body("fulfilled", "  ")).is_err());
        let long = "x".repeat(MAX_RESOLUTION_CHARS + 1);
        assert!(check_closing(&body("fulfilled", &long)).is_err());
    }
}
