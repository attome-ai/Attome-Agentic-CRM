//! M15 (Data Governance, D-413) — the accountability-register admin surface:
//! CRUD for `data_domain` (migration `0171_data_domain.sql`),
//! entity <-> domain assignment (`entity_info.domain_ref`), and the
//! plan's §3/§4 accountability report endpoint. A dedicated route (guidelines
//! §9: this isn't CRUD on a registered entity), gated on the compliance
//! area privilege (`area::Compliance`) and mounted with the `strict_authz` re-resolve layer at `system.rs`'s
//! composition point, matching `retention_admin.rs`/`dsr_admin.rs`/
//! `legal_hold_admin.rs`'s established pattern in this crate.
//!
//! Governance roles, policies, exceptions and certifications are in
//! [`crate::governance_policy`] (L3-T2), the steward inbox in
//! [`crate::steward_inbox`] (L3-T3), and coverage, scorecards and evidence
//! in [`crate::governance_coverage`] (L3-T6); `docs/data-governance.md`
//! describes them together.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_core::EngineState;
use attome_core::changeset::{Layer, Op, RecordedOp, Recording, RecordingCtx};
use attome_metadata::provision::changeset::{
    ObjectKind, entity_target, snapshot as entity_snapshot,
};
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::ErrorResponse;
use attome_types::{AppError, PaginatedResponse};
use attome_types::{OnePageQuery, PageWindow};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use utoipa::ToSchema;
use uuid::Uuid;

// ── Domain CRUD ──────────────────────────────────────────────────────────

#[derive(Serialize, sqlx::FromRow, ToSchema)]
struct DataDomainSummary {
    id: Uuid,
    name: String,
    description: Option<String>,
    /// L3-T1: the domain this one is a sub-domain of, if any.
    parent_ref: Option<Uuid>,
    /// Changes to its entities wait for its owners' or stewards' approval.
    governed_change: bool,
    /// Who answers for it (the `owner` role).
    owners: Vec<Uuid>,
    /// Who does the work in it (the `steward` role).
    stewards: Vec<Uuid>,
    /// How many live entities are in it.
    entities: i64,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    row_version: i64,
    /// Solution 7 (D-785): the layer that owns this domain —
    /// `platform | product | project | customer`.
    owner_layer: String,
}

/// The enumerated columns of a [`DataDomainSummary`], read from `data_domain`
/// or returned by a write to it.
const DOMAIN_COLUMNS: &str = "id, name, description, parent_ref, governed_change, \
     ARRAY(SELECT g.user_id FROM governance_role g WHERE g.domain_ref = data_domain.id \
            AND g.role = 'owner' ORDER BY g.user_id) AS owners, \
     ARRAY(SELECT g.user_id FROM governance_role g WHERE g.domain_ref = data_domain.id \
            AND g.role = 'steward' ORDER BY g.user_id) AS stewards, \
     (SELECT count(*) FROM entity_info e WHERE e.domain_ref = data_domain.id \
            AND (e.is_active IS NULL OR e.is_active = true)) AS entities, \
     created_by, created_at, updated_at, row_version, owner_layer";

fn parse_layer(value: &str) -> Result<Layer, AppError> {
    Layer::parse(value).ok_or_else(|| {
        AppError::internal(format!("unknown owner_layer {value:?} on a governance row"))
    })
}

/// Appends `upsert_data_domain` for the domain row `id` (post-write
/// snapshot). MUST be the last statement before commit.
async fn record_domain(
    tx: &mut attome_db::Tx<'_>,
    recording: &Recording,
    id: Uuid,
    name: &str,
    changed: Vec<&'static str>,
) -> Result<(), AppError> {
    if !matches!(recording, Recording::Request(_)) {
        return Ok(());
    }
    let snapshot: serde_json::Value = sqlx::query_scalar(
        "SELECT jsonb_build_object( \
             'id', id, 'name', name, 'description', description, \
             'parent', (SELECT p.name FROM data_domain p WHERE p.id = data_domain.parent_ref), \
             'row_version', row_version, 'owner_layer', owner_layer) \
         FROM data_domain WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    recording
        .record(
            tx,
            RecordedOp {
                op: Op::UpsertDataDomain,
                object_kind: "data_domain",
                object_ref: Some(id),
                target: serde_json::json!({ "domain": name }),
                snapshot,
                changed,
            },
        )
        .await
}

async fn fetch_domain(
    db: &attome_db::DbPool,
    id: Uuid,
) -> Result<Option<DataDomainSummary>, AppError> {
    sqlx::query_as(&format!(
        "SELECT {DOMAIN_COLUMNS} FROM data_domain WHERE id = $1 AND is_deleted = false"
    ))
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)
}

/// List data domains
///
/// The data domains of the accountability register, with each one's owners, stewards and number of
/// entities, one-based pages. Compliance administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/governance/domains",
    tag = "admin",
    params(OnePageQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<DataDomainSummary>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_domains(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Query(query): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<DataDomainSummary>>, AppError> {
    let PageWindow {
        page,
        page_size,
        offset,
    } = query.window();

    let items: Vec<DataDomainSummary> = sqlx::query_as(&format!(
        "SELECT {DOMAIN_COLUMNS} FROM data_domain \
          WHERE is_deleted = false \
          ORDER BY name \
          LIMIT $1 OFFSET $2"
    ))
    .bind(page_size)
    .bind(offset)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM data_domain WHERE is_deleted = false")
            .fetch_one(&state.base.db)
            .await
            .map_err(AppError::internal)?;

    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

#[derive(Deserialize, ToSchema)]
struct CreateDomainBody {
    name: String,
    description: Option<String>,
    /// The domain this one is a sub-domain of.
    parent_ref: Option<Uuid>,
}

/// A field a PATCH can empty: absent leaves it as it is, `null` empties it.
fn given<'de, D: serde::Deserializer<'de>>(body: D) -> Result<Option<Option<Uuid>>, D::Error> {
    Option::<Uuid>::deserialize(body).map(Some)
}

/// Refuses a name another live domain has: a changeset names a domain by it.
/// Under the metadata write lock, so two writes cannot both pass.
async fn check_name(
    tx: &mut attome_db::Tx<'_>,
    id: Option<Uuid>,
    name: &str,
) -> Result<(), AppError> {
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM data_domain \
                         WHERE name = $1 AND is_deleted = false AND id IS DISTINCT FROM $2)",
    )
    .bind(name)
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    if used {
        return Err(AppError::Conflict(
            "name_taken: another domain has this name",
        ));
    }
    Ok(())
}

/// Refuses a parent that is gone, or that is the domain `id` itself or one
/// below it. Under the metadata write lock, so two moves cannot close a loop.
async fn check_parent(
    tx: &mut attome_db::Tx<'_>,
    id: Option<Uuid>,
    parent: Uuid,
) -> Result<(), AppError> {
    let above: Vec<Uuid> = sqlx::query_scalar(
        "WITH RECURSIVE above AS ( \
             SELECT id, parent_ref FROM data_domain WHERE id = $1 AND is_deleted = false \
             UNION \
             SELECT d.id, d.parent_ref FROM data_domain d JOIN above ON d.id = above.parent_ref) \
         SELECT id FROM above",
    )
    .bind(parent)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    if above.is_empty() {
        return Err(AppError::Validation(
            "the parent domain does not exist".into(),
        ));
    }
    if id.is_some_and(|id| above.contains(&id)) {
        return Err(AppError::Validation(
            "a domain cannot be placed under itself or one of its own sub-domains".into(),
        ));
    }
    Ok(())
}

/// Create a data domain
///
/// A named data domain with an optional description and the domain it is a sub-domain of; a name
/// another domain has is refused with 409. Its people are its governance roles. Compliance
/// administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/governance/domains",
    tag = "admin",
    request_body = CreateDomainBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Create)])))),
    responses(
        (status = 201, description = "Success", body = DataDomainSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "Another domain has this name", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn create_domain(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    recording: RecordingCtx,
    Json(body): Json<CreateDomainBody>,
) -> Result<(StatusCode, Json<DataDomainSummary>), AppError> {
    let name = body.name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("name is required".into()));
    }
    let description = body
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    // Solution 7 (D-785): `upsert_data_domain`, stamped with the recording's
    // layer and recorded as the last statement before commit (after the
    // mandatory security event).
    recording.preflight(&state.base.db).await?;
    let layer = recording.stamp()?;
    let new_id = Uuid::now_v7();
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    check_name(&mut tx, None, name).await?;
    if let Some(parent) = body.parent_ref {
        check_parent(&mut tx, None, parent).await?;
    }
    let row: DataDomainSummary = sqlx::query_as(&format!(
        "INSERT INTO data_domain (id, name, description, parent_ref, created_by, owner_layer) \
         VALUES ($1, $2, $3, $4, $5, $6) \
         RETURNING {DOMAIN_COLUMNS}"
    ))
    .bind(new_id)
    .bind(name)
    .bind(description)
    .bind(body.parent_ref)
    .bind(ctx.user_id)
    .bind(layer.as_str())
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
            "data_domain",
            Some(new_id),
        )
        .named("governance_domain.create"),
    )
    .await?;
    record_domain(&mut tx, &recording, row.id, &row.name, Vec::new()).await?;
    attome_db::tx::commit(tx).await?;

    Ok((StatusCode::CREATED, Json(row)))
}

/// Get a data domain
///
/// One domain: its name, description, parent, owners, stewards and `row_version`. Compliance
/// administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/governance/domains/{id}",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The domain")),
    responses(
        (status = 200, description = "Success", body = DataDomainSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Domain not found", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_domain(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
) -> Result<Json<DataDomainSummary>, AppError> {
    let domain = fetch_domain(&state.base.db, id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(domain))
}

#[derive(Deserialize, ToSchema)]
struct UpdateDomainBody {
    /// Absent = leave unchanged (same convention as
    /// `admin::entity::update_entity`'s `UpdateEntityBody`).
    name: Option<String>,
    /// Absent = leave unchanged; empty string clears the description back to
    /// `NULL` (same convention as that handler's `category` field).
    description: Option<String>,
    /// The domain this one is a sub-domain of. Absent = leave unchanged;
    /// `null` = none.
    #[serde(default, deserialize_with = "given")]
    #[schema(value_type = Option<Uuid>)]
    parent_ref: Option<Option<Uuid>>,
    /// Optimistic-concurrency guard (guidelines §2).
    row_version: i64,
}

/// Change a data domain
///
/// Changes the fields given (name, description, parent) when `row_version` is the stored one (else
/// 409 `version_conflict`); an empty description clears it, and a `null` parent makes it a domain of
/// its own. A domain cannot sit under itself or one of its own sub-domains, nor take the name of
/// another. Compliance administrators only. Audited.
#[utoipa::path(
    patch,
    path = "/api/v1/admin/governance/domains/{id}",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The domain")),
    request_body = UpdateDomainBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
    responses(
        (status = 200, description = "Success", body = DataDomainSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Domain not found", body = ErrorResponse),
        (status = 409, description = "row_version conflict, or another domain has this name", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn update_domain(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    recording: RecordingCtx,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateDomainBody>,
) -> Result<Json<DataDomainSummary>, AppError> {
    let current = fetch_domain(&state.base.db, id)
        .await?
        .ok_or(AppError::NotFound)?;

    let new_name = body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| current.name.clone());
    let new_description = match body.description.as_deref().map(str::trim) {
        Some("") => None,
        Some(s) => Some(s.to_owned()),
        None => current.description.clone(),
    };
    let new_parent = body.parent_ref.unwrap_or(current.parent_ref);
    let mut changed = Vec::new();
    for (name, differs) in [
        ("name", current.name != new_name),
        ("description", current.description != new_description),
        ("parent", current.parent_ref != new_parent),
    ] {
        if differs {
            changed.push(name);
        }
    }

    // Solution 7: only the owning layer may change a domain.
    recording.preflight(&state.base.db).await?;
    recording.check_owner(parse_layer(&current.owner_layer)?)?;

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    if current.name != new_name {
        check_name(&mut tx, Some(id), &new_name).await?;
    }
    if let Some(parent) = new_parent.filter(|_| current.parent_ref != new_parent) {
        check_parent(&mut tx, Some(id), parent).await?;
    }
    let row: Option<DataDomainSummary> = sqlx::query_as(&format!(
        "UPDATE data_domain \
            SET name = $2, description = $3, parent_ref = $4, updated_at = NOW(), \
                row_version = row_version + 1 \
          WHERE id = $1 AND row_version = $5 AND is_deleted = false \
          RETURNING {DOMAIN_COLUMNS}"
    ))
    .bind(id)
    .bind(&new_name)
    .bind(&new_description)
    .bind(new_parent)
    .bind(body.row_version)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;

    let Some(row) = row else {
        return Err(AppError::VersionConflict);
    };
    // The row_version guard above pins the row the owner check read.
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "data_domain",
            Some(id),
        )
        .named("governance_domain.update"),
    )
    .await?;
    // A PATCH that changes nothing records nothing ("one op per change").
    if !changed.is_empty() {
        record_domain(&mut tx, &recording, row.id, &row.name, changed).await?;
    }
    attome_db::tx::commit(tx).await?;
    Ok(Json(row))
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct DeleteDomainQuery {
    /// Optimistic-concurrency guard (guidelines §2).
    row_version: i64,
}

/// Delete a data domain
///
/// Deletes a domain nothing belongs to any more: one that still holds entities, sub-domains or
/// policies is refused with 409. Its role assignments go with it. A changeset carries no deletion, so
/// another environment keeps its own. Compliance administrators only. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/admin/governance/domains/{id}",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The domain"), DeleteDomainQuery),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::SoftDelete)])))),
    responses(
        (status = 204, description = "Success"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Domain not found", body = ErrorResponse),
        (status = 409, description = "row_version conflict, or something still belongs to the domain", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn delete_domain(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    recording: RecordingCtx,
    Path(id): Path<Uuid>,
    Query(query): Query<DeleteDomainQuery>,
) -> Result<StatusCode, AppError> {
    recording.preflight(&state.base.db).await?;
    let current = fetch_domain(&state.base.db, id)
        .await?
        .ok_or(AppError::NotFound)?;
    recording.check_owner(parse_layer(&current.owner_layer)?)?;

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    // Under the lock every assignment takes too, so nothing joins the domain
    // between the check and the commit.
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    let deleted = sqlx::query(
        "UPDATE data_domain \
            SET is_deleted = true, updated_at = NOW(), row_version = row_version + 1 \
          WHERE id = $1 AND row_version = $2 AND is_deleted = false",
    )
    .bind(id)
    .bind(query.row_version)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    if deleted == 0 {
        return Err(AppError::VersionConflict);
    }
    let held: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM entity_info \
                         WHERE domain_ref = $1 AND (is_active IS NULL OR is_active = true)) \
             OR EXISTS (SELECT 1 FROM data_domain WHERE parent_ref = $1 AND is_deleted = false) \
             OR EXISTS (SELECT 1 FROM governance_policy WHERE domain_ref = $1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if held {
        return Err(AppError::Conflict(
            "the domain still holds entities, sub-domains or policies",
        ));
    }
    // An inactive entity keeps its row; it must not point at a deleted domain.
    sqlx::query("UPDATE entity_info SET domain_ref = NULL WHERE domain_ref = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    sqlx::query("DELETE FROM governance_role WHERE domain_ref = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::SoftDelete,
            ctx.user_id,
            "data_domain",
            Some(id),
        )
        .named("governance_domain.delete")
        .comment(format!("data domain {:?} deleted", current.name)),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Creates or updates the data domain `name` for a changeset apply, under
/// the domain `parent` names. Its people belong to this deployment and stay
/// as they are. Answers whether anything changed.
pub async fn upsert_domain(
    state: &EngineState,
    actor: Option<Uuid>,
    layer: Layer,
    name: &str,
    description: Option<&str>,
    parent: Option<&str>,
) -> Result<bool, AppError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Validation("name is required".into()));
    }
    let description = description.map(str::trim).filter(|s| !s.is_empty());
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    // The write lock of every metadata change: a domain's name is not unique
    // in the table, so two applies must not both insert it.
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    let parent: Option<Uuid> = match parent.map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(parent) => Some(
            sqlx::query_scalar(
                "SELECT id FROM data_domain WHERE name = $1 AND is_deleted = false \
                 ORDER BY created_at LIMIT 1",
            )
            .bind(parent)
            .fetch_optional(&mut *tx)
            .await
            .map_err(AppError::internal)?
            .ok_or_else(|| {
                AppError::Validation(format!("the parent domain {parent:?} does not exist"))
            })?,
        ),
    };
    let live: Option<(Uuid, Option<String>, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, description, parent_ref FROM data_domain \
          WHERE name = $1 AND is_deleted = false ORDER BY created_at LIMIT 1 FOR UPDATE",
    )
    .bind(name)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let (id, operation) = match live {
        Some((_, current, above)) if current.as_deref() == description && above == parent => {
            return Ok(false);
        }
        Some((id, _, above)) => {
            if let Some(parent) = parent.filter(|_| above != parent) {
                check_parent(&mut tx, Some(id), parent).await?;
            }
            sqlx::query(
                "UPDATE data_domain SET description = $2, parent_ref = $3, updated_at = NOW(), \
                     row_version = row_version + 1 WHERE id = $1",
            )
            .bind(id)
            .bind(description)
            .bind(parent)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (id, AuditOperation::Update)
        }
        None => {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO data_domain (id, name, description, parent_ref, created_by, owner_layer) \
                 VALUES ($1, $2, $3, $4, $5, $6)",
            )
            .bind(id)
            .bind(name)
            .bind(description)
            .bind(parent)
            .bind(actor)
            .bind(layer.as_str())
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (id, AuditOperation::Create)
        }
    };
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            operation,
            actor.unwrap_or(Uuid::nil()),
            "data_domain",
            Some(id),
        )
        .named("changeset.apply.upsert_data_domain"),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}

// ── Entity <-> domain assignment ────────────────────────────────────────

#[derive(Serialize, sqlx::FromRow, ToSchema)]
struct DomainEntitySummary {
    id: Uuid,
    logicalname: Option<String>,
    name: Option<String>,
    /// How many of its attributes hold personal or special-category data.
    personal_attributes: i64,
    /// Whether its records are built from several systems' versions.
    is_master: bool,
}

async fn domain_entities(
    db: &attome_db::DbPool,
    domain_id: Uuid,
) -> Result<Vec<DomainEntitySummary>, AppError> {
    sqlx::query_as(
        "SELECT e.id, e.logicalname, e.name, \
                (SELECT count(*) FROM attribute_info a \
                  WHERE a.entity_ref = e.id AND (a.is_active IS NULL OR a.is_active = true) \
                    AND a.data_classification IN ('personal', 'sensitive_special_category')) \
                 AS personal_attributes, \
                e.is_master \
           FROM entity_info e \
          WHERE e.domain_ref = $1 AND (e.is_active IS NULL OR e.is_active = true) \
          ORDER BY e.logicalname",
    )
    .bind(domain_id)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

#[derive(Deserialize, ToSchema)]
struct AssignEntitiesBody {
    entity_logicalnames: Vec<String>,
}

/// Assign entities to a data domain
///
/// Moves every named entity into this domain, out of any domain it was in (an entity has at most
/// one). Every name is checked against the live metadata first, and one unknown name refuses the
/// whole call. Compliance administrators only. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/governance/domains/{id}/entities",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The domain")),
    request_body = AssignEntitiesBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Grant)])))),
    responses(
        (status = 200, description = "Success", body = Vec<DomainEntitySummary>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Domain not found", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn assign_entities(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    recording: RecordingCtx,
    Path(id): Path<Uuid>,
    Json(body): Json<AssignEntitiesBody>,
) -> Result<Json<Vec<DomainEntitySummary>>, AppError> {
    if body.entity_logicalnames.is_empty() {
        return Err(AppError::Validation(
            "entity_logicalnames must not be empty".into(),
        ));
    }
    if fetch_domain(&state.base.db, id).await?.is_none() {
        return Err(AppError::NotFound);
    }

    let registry = state.entities.load();
    for logicalname in &body.entity_logicalnames {
        if registry.get(logicalname).is_none() {
            return Err(AppError::Validation(format!(
                "unknown entity: {logicalname}"
            )));
        }
    }

    set_entity_domain(
        &state,
        &recording,
        Some(id),
        &body.entity_logicalnames,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Grant,
            ctx.user_id,
            "data_domain",
            Some(id),
        )
        .named("governance_domain.entities_assign"),
    )
    .await?;

    Ok(Json(domain_entities(&state.base.db, id).await?))
}

/// Remove an entity from a data domain
///
/// Leaves the entity in no domain, but only if it is in this one; against another domain the call is
/// 404 and changes nothing. Compliance administrators only. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/admin/governance/domains/{id}/entities/{entity_logicalname}",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The domain"), ("entity_logicalname" = String, Path, description = "The entity's logical name")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Revoke)])))),
    responses(
        (status = 204, description = "Success"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Domain/entity assignment not found", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn unassign_entity(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    recording: RecordingCtx,
    Path((id, entity_logicalname)): Path<(Uuid, String)>,
) -> Result<StatusCode, AppError> {
    let cleared = clear_entity_domain(
        &state,
        &recording,
        id,
        &entity_logicalname,
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Revoke,
            ctx.user_id,
            "data_domain",
            Some(id),
        )
        .named("governance_domain.entities_unassign"),
    )
    .await?;
    if !cleared {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ── set_entity_domain (Solution 7, design §1.1 / §3) ────────────────────

/// One live entity row as the domain writes read it, locked.
#[derive(sqlx::FromRow)]
struct EntityDomainRow {
    id: Uuid,
    logicalname: String,
    domain_ref: Option<Uuid>,
    owner_layer: String,
}

/// Sets `entity_info.domain_ref` on every named live entity to
/// `domain` (`None` clears it) — the `set_entity_domain` operation's one
/// implementation, shared by assign and the changeset applier.
///
/// `domain_ref` is entity metadata, so this runs like every other entity
/// write (the design finding: it used to skip both): the global metadata-write
/// lock first, the owner check per entity (409 `layer_mismatch`), the UPDATE,
/// one `metadata_change_log` row per entity whose domain actually
/// changed (other nodes' registries catch up), the security event, and one
/// recorded operation per changed entity as the last statements. An entity
/// already in `domain` changes nothing and records nothing.
pub async fn set_entity_domain(
    state: &EngineState,
    recording: &Recording,
    domain: Option<Uuid>,
    entity_logicalnames: &[String],
    event: SecurityEvent,
) -> Result<(), AppError> {
    let db = &state.base.db_migrator;
    recording.preflight(db).await?;
    let mut tx = attome_db::tx::begin(db).await?;
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    let rows: Vec<EntityDomainRow> = sqlx::query_as(
        "SELECT id, logicalname, domain_ref, owner_layer FROM entity_info \
          WHERE logicalname = ANY($1) AND (is_active IS NULL OR is_active = true) \
          ORDER BY logicalname \
          FOR UPDATE",
    )
    .bind(entity_logicalnames)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let changing: Vec<&EntityDomainRow> = rows.iter().filter(|r| r.domain_ref != domain).collect();
    for row in &changing {
        recording.check_owner(parse_layer(&row.owner_layer)?)?;
    }
    write_entity_domains(&mut tx, recording, domain, &changing, event, state).await?;
    attome_db::tx::commit(tx).await?;
    Ok(())
}

/// Clears `entity_logicalname`'s domain when it currently belongs to exactly
/// `domain` (`set_entity_domain` with `domain: null`). `Ok(false)` when it
/// does not (a stale unassign is a 404, not a silent success).
pub async fn clear_entity_domain(
    state: &EngineState,
    recording: &Recording,
    domain: Uuid,
    entity_logicalname: &str,
    event: SecurityEvent,
) -> Result<bool, AppError> {
    let db = &state.base.db_migrator;
    recording.preflight(db).await?;
    let mut tx = attome_db::tx::begin(db).await?;
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    let rows: Vec<EntityDomainRow> = sqlx::query_as(
        "SELECT id, logicalname, domain_ref, owner_layer FROM entity_info \
          WHERE logicalname = $1 AND domain_ref = $2 \
          FOR UPDATE",
    )
    .bind(entity_logicalname)
    .bind(domain)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if rows.is_empty() {
        return Ok(false);
    }
    let changing: Vec<&EntityDomainRow> = rows.iter().collect();
    for row in &changing {
        recording.check_owner(parse_layer(&row.owner_layer)?)?;
    }
    write_entity_domains(&mut tx, recording, None, &changing, event, state).await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}

/// The shared tail of [`set_entity_domain`] / [`clear_entity_domain`]: the
/// UPDATE, one change-log row per entity, the security event, then one
/// recorded `set_entity_domain` per entity. The caller holds the metadata
/// lock and commits.
async fn write_entity_domains(
    tx: &mut attome_db::Tx<'_>,
    recording: &Recording,
    domain: Option<Uuid>,
    rows: &[&EntityDomainRow],
    event: SecurityEvent,
    state: &EngineState,
) -> Result<(), AppError> {
    let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    if !ids.is_empty() {
        sqlx::query("UPDATE entity_info SET domain_ref = $1 WHERE id = ANY($2)")
            .bind(domain)
            .bind(&ids)
            .execute(&mut **tx)
            .await
            .map_err(AppError::internal)?;
        for row in rows {
            attome_core::append_change_log(
                tx,
                row.id,
                &row.logicalname,
                attome_core::ChangeKind::Upsert,
            )
            .await?;
        }
    }
    write_security_event(tx, &attome_audit::audit_service(state), event).await?;
    if matches!(recording, Recording::Request(_)) {
        for row in rows {
            let snapshot = entity_snapshot(tx, ObjectKind::Entity, row.id).await?;
            recording
                .record(
                    tx,
                    RecordedOp {
                        op: Op::SetEntityDomain,
                        object_kind: "entity",
                        object_ref: Some(row.id),
                        target: entity_target(&row.logicalname),
                        snapshot,
                        changed: vec!["domain"],
                    },
                )
                .await?;
        }
    }
    Ok(())
}

// ── set_entity_master_data (roadmap L1-T1) ─────────────────────────────

/// The master-data hub styles (L1).
pub const HUB_STYLES: [&str; 3] = ["registry", "consolidation", "coexistence"];

/// An entity's master-data settings (`entity_info.is_master`, `hub_style`).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct MasterData {
    pub is_master: bool,
    /// `registry`, `consolidation` or `coexistence`; `null` when unset.
    pub hub_style: Option<String>,
}

#[derive(sqlx::FromRow)]
struct EntityMasterRow {
    id: Uuid,
    domain_ref: Option<Uuid>,
    owner_layer: String,
    is_master: bool,
    hub_style: Option<String>,
}

/// Sets `entity_logicalname`'s master-data settings — the
/// `set_entity_master_data` operation's one implementation, shared by the
/// entity PATCH and the changeset applier. Like the domain write: the
/// metadata-write lock, the owner check (409 `layer_mismatch`), the UPDATE,
/// a change-log row (other nodes' registries catch up), the security event
/// and one recorded operation. A master entity needs a data domain (422
/// naming `is_master`), and `hub_style` is one of [`HUB_STYLES`]. Returns
/// whether anything changed; nothing changed records nothing.
pub async fn set_entity_master_data(
    state: &EngineState,
    recording: &Recording,
    entity_logicalname: &str,
    settings: &MasterData,
    event: SecurityEvent,
) -> Result<bool, AppError> {
    if let Some(style) = settings.hub_style.as_deref()
        && !HUB_STYLES.contains(&style)
    {
        return Err(AppError::Validation(
            "hub_style must be registry, consolidation or coexistence".into(),
        ));
    }
    let db = &state.base.db_migrator;
    recording.preflight(db).await?;
    let mut tx = attome_db::tx::begin(db).await?;
    attome_core::acquire_metadata_write_lock(&mut tx).await?;
    let row: Option<EntityMasterRow> = sqlx::query_as(
        "SELECT id, domain_ref, owner_layer, is_master, hub_style FROM entity_info           WHERE logicalname = $1 AND (is_active IS NULL OR is_active = true)           FOR UPDATE",
    )
    .bind(entity_logicalname)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let row = row.ok_or(AppError::NotFound)?;
    if settings.is_master && row.domain_ref.is_none() {
        return Err(AppError::Validation(
            "is_master: a master entity needs a data domain; assign the entity to one first".into(),
        ));
    }
    if row.is_master == settings.is_master && row.hub_style == settings.hub_style {
        attome_db::tx::commit(tx).await?;
        // L1-T2: an entity already master still gets any side table it lacks.
        if settings.is_master {
            attome_metadata::provision::master::ensure_master_tables(db, entity_logicalname)
                .await?;
        }
        return Ok(false);
    }
    recording.check_owner(parse_layer(&row.owner_layer)?)?;
    sqlx::query("UPDATE entity_info SET is_master = $2, hub_style = $3 WHERE id = $1")
        .bind(row.id)
        .bind(settings.is_master)
        .bind(&settings.hub_style)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    attome_core::append_change_log(
        &mut tx,
        row.id,
        entity_logicalname,
        attome_core::ChangeKind::Upsert,
    )
    .await?;
    write_security_event(&mut tx, &attome_audit::audit_service(state), event).await?;
    if matches!(recording, Recording::Request(_)) {
        let snapshot = entity_snapshot(&mut tx, ObjectKind::Entity, row.id).await?;
        recording
            .record(
                &mut tx,
                RecordedOp {
                    op: Op::SetEntityMasterData,
                    object_kind: "entity",
                    object_ref: Some(row.id),
                    target: entity_target(entity_logicalname),
                    snapshot,
                    changed: vec!["is_master", "hub_style"],
                },
            )
            .await?;
    }
    attome_db::tx::commit(tx).await?;
    // L1-T2: a master entity's contribution and provenance tables, after the
    // metadata commit (DDL runs under its own bounded lock timeout).
    if settings.is_master {
        attome_metadata::provision::master::ensure_master_tables(db, entity_logicalname).await?;
    }
    Ok(true)
}

// ── Accountability report (M15 plan §3/§4) ──────────────────────────────

#[derive(Serialize, Default, ToSchema)]
struct ClassificationBreakdown {
    general: i64,
    personal: i64,
    sensitive_special_category: i64,
}

#[derive(Serialize, sqlx::FromRow, ToSchema)]
struct DomainLegalHold {
    id: Uuid,
    entity_logicalname: String,
    record_id: Option<Uuid>,
    matter_reference: String,
    placed_at: DateTime<Utc>,
    released_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, ToSchema)]
struct DomainDsrRequest {
    id: Uuid,
    subject_reference: String,
    request_type: String,
    status: String,
    requested_at: DateTime<Utc>,
    fulfilled_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, ToSchema)]
struct DomainReport {
    domain_id: Uuid,
    domain_name: String,
    entities: Vec<DomainEntitySummary>,
    classification_breakdown: ClassificationBreakdown,
    legal_holds: Vec<DomainLegalHold>,
    /// Best-effort: only a fulfilled/blocked request carries any entity
    /// association at all (via its `evidence_ref`'s scope list, written at
    /// fulfillment time) — `dsr_admin::create_request` is deliberately
    /// entity-agnostic (a bare subject reference), so a still-pending
    /// request cannot yet be attributed to a domain. See this file's header
    /// note.
    dsr_requests: Vec<DomainDsrRequest>,
}

/// Raw row shape for the DSR-candidate scan below — factored into a type
/// alias only to satisfy `clippy::type_complexity`, not because it is reused
/// anywhere else.
type DsrCandidateRow = (
    Uuid,
    String,
    String,
    String,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
    String,
);

/// Read a data domain's accountability report
///
/// The domain's entities and their data classification, the legal holds on them and the data subject
/// requests that touched them. Compliance administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/governance/domains/{id}/report",
    tag = "admin",
    params(("id" = Uuid, Path, description = "The domain")),
    responses(
        (status = 200, description = "Success", body = DomainReport),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Domain not found", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_report(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
) -> Result<Json<DomainReport>, AppError> {
    let domain = fetch_domain(&state.base.db, id)
        .await?
        .ok_or(AppError::NotFound)?;
    let entities = domain_entities(&state.base.db, id).await?;
    let entity_names: HashSet<&str> = entities
        .iter()
        .filter_map(|e| e.logicalname.as_deref())
        .collect();

    // Classification breakdown — reuses the existing 0087_data_classification
    // column on attribute_info verbatim, grouped across every
    // attribute of every entity currently in this domain.
    let class_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT a.data_classification, COUNT(*) \
           FROM attribute_info a \
           JOIN entity_info e ON e.id = a.entity_ref \
          WHERE e.domain_ref = $1 \
            AND (a.is_active IS NULL OR a.is_active = true) \
            AND (e.is_active IS NULL OR e.is_active = true) \
          GROUP BY a.data_classification",
    )
    .bind(id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut classification_breakdown = ClassificationBreakdown::default();
    for (classification, count) in class_rows {
        match classification.as_str() {
            "general" => classification_breakdown.general = count,
            "personal" => classification_breakdown.personal = count,
            "sensitive_special_category" => {
                classification_breakdown.sensitive_special_category = count
            }
            _ => {}
        }
    }

    // Legal holds touching this domain's entities.
    let legal_holds: Vec<DomainLegalHold> = sqlx::query_as(
        "SELECT h.id, h.entity_logicalname, h.record_id, h.matter_reference, \
                h.placed_at, h.released_at \
           FROM legal_hold h \
           JOIN entity_info e ON e.logicalname = h.entity_logicalname \
          WHERE e.domain_ref = $1 AND h.is_deleted = false \
          ORDER BY h.placed_at DESC \
          LIMIT 200",
    )
    .bind(id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    // DSR requests touching this domain — bounded, best-effort scan of the
    // recent fulfilled/blocked requests' evidence_ref (see DomainDsrRequest's
    // own doc comment on why a pending request can never match).
    let mut dsr_requests = Vec::new();
    if !entity_names.is_empty() {
        let candidates: Vec<DsrCandidateRow> = sqlx::query_as(
            "SELECT id, subject_reference, request_type, status, requested_at, \
                    fulfilled_at, evidence_ref \
               FROM dsr_request \
              WHERE is_deleted = false AND evidence_ref IS NOT NULL \
              ORDER BY requested_at DESC \
              LIMIT 500",
        )
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;

        for (
            rid,
            subject_reference,
            request_type,
            status,
            requested_at,
            fulfilled_at,
            evidence_ref,
        ) in candidates
        {
            let Ok(scopes) = serde_json::from_str::<Vec<serde_json::Value>>(&evidence_ref) else {
                continue;
            };
            let touches_domain = scopes.iter().any(|scope| {
                scope
                    .get("entity_logicalname")
                    .and_then(|v| v.as_str())
                    .is_some_and(|name| entity_names.contains(name))
            });
            if touches_domain {
                dsr_requests.push(DomainDsrRequest {
                    id: rid,
                    subject_reference,
                    request_type,
                    status,
                    requested_at,
                    fulfilled_at,
                });
            }
        }
    }

    Ok(Json(DomainReport {
        domain_id: domain.id,
        domain_name: domain.name,
        entities,
        classification_breakdown,
        legal_holds,
        dsr_requests,
    }))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/governance/domains",
            get(list_domains).post(create_domain),
        )
        .route(
            "/api/v1/admin/governance/domains/{id}",
            get(get_domain).patch(update_domain).delete(delete_domain),
        )
        .route(
            "/api/v1/admin/governance/domains/{id}/entities",
            post(assign_entities),
        )
        .route(
            "/api/v1/admin/governance/domains/{id}/entities/{entity_logicalname}",
            axum::routing::delete(unassign_entity),
        )
        .route(
            "/api/v1/admin/governance/domains/{id}/report",
            get(get_report),
        )
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document. Separate per file because `#[utoipa::path]` generates a
/// `__path_*` type with the handler's own visibility, and these handlers are
/// module-private — the crate's `openapi()` merges every fragment back into
/// one document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(
    list_domains,
    create_domain,
    get_domain,
    update_domain,
    delete_domain,
    assign_entities,
    unassign_entity,
    get_report
))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}
