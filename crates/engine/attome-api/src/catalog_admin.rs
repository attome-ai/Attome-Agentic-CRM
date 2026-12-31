//! L4: the data catalogue's routes over its asset index
//! ([`crate::catalog_index`]), the impact of a draft change (L5-T3), and the
//! two background jobs the catalogue's data depends on:
//!
//! * [`run_dashboard_lineage_sweep`] — `EngineJob::CatalogDashboardLineageSweep`'s
//!   handler. A dashboard's widget, a metric and a report are records the
//!   generic record routes save, with no save handler of their own to record
//!   their links in, so their lineage follows the entity change feed: every
//!   create and update of one is read again and its links written. It also
//!   fills in every one there was before, because the feed's cursor starts at
//!   the beginning of history.
//! * [`run_usage_rollup`] — `EngineJob::CatalogUsageRollup`'s handler: a
//!   nightly snapshot of each entity (records, last write, searches in 30 days,
//!   what uses it) into `catalog_usage_rollup` (migration `0358`), which the
//!   entity's page shows.
//!
//! L4-T3: the catalogue's routes need the `metadata.read` privilege, or the
//! compliance area, which looks after it and sees every asset. Anyone else
//! sees only what they may read: entities they may read, and of those entities
//! the attributes they may read (a sensitive attribute needs its field read
//! grant). A hidden attribute is never named, not in the fields, not in the
//! profile, not in the lineage. With the setting `catalog.show_hidden_existence` on (off by
//! default) an entity's page lists a hidden attribute by its name only, marked
//! `hidden` so the screen can offer to ask for access. The lineage impact route
//! is the compliance area's.

use std::collections::HashMap;

use attome_core::lineage::links;
use attome_core::{EngineState, change_feed};
use attome_db::DbPool;
use attome_server::authz::{Authorized, Privilege, SelfService, area};
use attome_server::security::SecurityContext;
use attome_types::ErrorResponse;
use attome_types::{
    AppError, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, OnePageQuery, PageBase, PageWindow,
    PaginatedResponse,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, header::IF_MATCH},
    routing::{get, patch, post},
};

use crate::catalog_index;
use crate::record_names::LocaleQuery;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

// ── The impact of a draft change ────────────────────────────────────────────

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct ImpactQuery {
    /// Only this entity (its logical name).
    entity: String,
    /// The attribute; without it, the change is to the entity.
    attribute: Option<String>,
    /// `delete`, `retype`, `rename` or `other` (the default).
    change: Option<String>,
    /// Edges walked downstream, 1 to 10 (default 5).
    depth: Option<u8>,
}

/// Impact of a draft change
///
/// The impact of a draft change, for the publish preview.
///
/// L5-T3: every definition downstream of the change in the lineage graph
/// (direct uses at depth 1, then what uses those), and the ones it would
/// break: a deleted or retyped attribute read, derived from or written by a
/// definition no field hook adjusts (dashboards, metrics). Deleting or
/// retyping the field is refused with the same list. A form or a view that
/// shows the attribute is among the affected, and leaves it out by itself.
#[utoipa::path(
    get,
    path = "/api/v1/admin/lineage/impact",
    tag = "admin",
    params(ImpactQuery, LocaleQuery),
    responses(
        (status = 200, description = "The impact report", body = attome_core::lineage::impact::ImpactReport),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Unknown change, or depth out of range", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn lineage_impact(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Query(q): Query<ImpactQuery>,
    Query(reader): Query<LocaleQuery>,
) -> Result<Json<attome_core::lineage::impact::ImpactReport>, AppError> {
    use attome_core::lineage::impact::{ChangeKind, DEFAULT_DEPTH, MAX_DEPTH, MetadataChange};
    let kind = match q.change.as_deref().unwrap_or("other") {
        "delete" => ChangeKind::DeleteAttribute,
        "retype" => ChangeKind::ChangeAttributeType,
        "rename" => ChangeKind::RenameAttribute,
        "other" => ChangeKind::Other,
        _ => {
            return Err(AppError::Validation(
                "change is delete, retype, rename or other".into(),
            ));
        }
    };
    let depth = q.depth.unwrap_or(DEFAULT_DEPTH);
    if !(1..=MAX_DEPTH).contains(&depth) {
        return Err(AppError::Validation(format!("depth is 1 to {MAX_DEPTH}")));
    }
    let change = MetadataChange {
        entity: q.entity,
        attribute: q.attribute.filter(|a| !a.is_empty()),
        kind,
    };
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    // The area sees every definition.
    let mut report =
        attome_core::lineage::impact::impact(&mut conn, &[change], depth, |_, _| true).await?;
    let (labels, deployment) = (state.labels.load(), state.deployment_locale());
    report.read_by(&attome_core::ReaderNames::new(
        &labels,
        reader.locale.as_deref(),
        &deployment,
    ));
    Ok(Json(report))
}

// ── L4-T4: the asset catalogue ──────────────────────────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct AssetSearchQuery {
    /// Words, or how they begin, in names, references and descriptions in
    /// English and Arabic.
    q: Option<String>,
    /// One asset kind (`entity`, `attribute`, `view`, …).
    kind: Option<String>,
    /// One data domain.
    domain: Option<Uuid>,
    /// One label.
    label: Option<String>,
    /// The asset with exactly this reference: a logical name,
    /// `entity.field` or an id.
    #[serde(rename = "ref")]
    #[param(rename = "ref")]
    reference: Option<String>,
    /// The reader's language, such as `ar-SA`: the names assets are listed by.
    locale: Option<String>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// Rows per page.
    page_size: Option<i64>,
}

/// A page of assets with the facet counts.
#[derive(Serialize, ToSchema)]
struct CatalogAssetSearch {
    #[serde(flatten)]
    page: PaginatedResponse<catalog_index::CatalogAssetSummary>,
    facets: catalog_index::CatalogFacets,
}

fn speaks_arabic(locale: Option<&str>) -> bool {
    locale.map(attome_core::label_store::language_of) == Some("ar")
}

/// `If-Match`'s row version, required.
fn if_match(headers: &HeaderMap) -> Result<i64, AppError> {
    let raw = headers
        .get(IF_MATCH)
        .ok_or_else(|| AppError::Validation("If-Match is required".into()))?;
    raw.to_str()
        .ok()
        .map(|s| s.trim().trim_matches('"'))
        .and_then(|s| s.parse::<i64>().ok())
        .ok_or_else(|| AppError::Validation("If-Match must be the asset's row_version".into()))
}

/// Search the catalogue
///
/// The assets the caller may see (entities and attributes they may read,
/// and every other kind), best match first, with counts by kind, domain and
/// label. Needs `metadata.read` or the compliance area.
#[utoipa::path(
    get,
    path = "/api/v1/catalog/assets",
    operation_id = "catalog_search_assets",
    tag = "catalog",
    params(AssetSearchQuery),
    responses(
        (status = 200, description = "A page of assets and the facet counts", body = CatalogAssetSearch),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks metadata.read", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn search_assets(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(query): Query<AssetSearchQuery>,
) -> Result<Json<CatalogAssetSearch>, AppError> {
    catalog_index::may_browse(&ctx)?;
    let window = PageWindow::resolve(
        query.page,
        query.page_size,
        PageBase::One,
        DEFAULT_PAGE_SIZE,
    );
    let scope = catalog_index::asset_scope(&state, &ctx);
    let filter = catalog_index::AssetFilter {
        q: query.q,
        kind: query.kind,
        domain: query.domain,
        label: query.label,
        reference: query.reference,
        in_arabic: speaks_arabic(query.locale.as_deref()),
    };
    let (items, total, facets) =
        catalog_index::search_assets(&state, &scope, &filter, window.page_size, window.offset)
            .await?;
    Ok(Json(CatalogAssetSearch {
        page: PaginatedResponse::new(items, total, window.page, window.page_size),
        facets,
    }))
}

/// One asset's page
///
/// The asset with its domain, attributes, glossary terms, quality, profile,
/// usage, certification, history and what uses it, named in the reader's
/// language. A fact that does not go with its kind, or whose feature this
/// deployment lacks, is null. Needs `metadata.read` or the
/// compliance area, and sight of the asset.
#[utoipa::path(
    get,
    path = "/api/v1/catalog/assets/{id}",
    operation_id = "catalog_get_asset",
    tag = "catalog",
    params(("id" = Uuid, Path, description = "The asset"), LocaleQuery),
    responses(
        (status = 200, description = "The asset page", body = catalog_index::CatalogAssetPage),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks metadata.read", body = ErrorResponse),
        (status = 404, description = "No such asset the caller may see", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_asset(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Query(reader): Query<LocaleQuery>,
) -> Result<Json<catalog_index::CatalogAssetPage>, AppError> {
    catalog_index::may_browse(&ctx)?;
    Ok(Json(
        catalog_index::asset_page(&state, &ctx, id, reader.locale.as_deref()).await?,
    ))
}

/// Propose an asset's description
///
/// Sets the English and/or Arabic description of an asset the caller may
/// see; it is a draft until it is approved. Send the asset's
/// `row_version` in `If-Match`. Needs `metadata.read` or the compliance area.
#[utoipa::path(
    patch,
    path = "/api/v1/catalog/assets/{id}/description",
    operation_id = "catalog_set_description",
    tag = "catalog",
    params(
        ("id" = Uuid, Path, description = "The asset"),
        ("If-Match" = String, Header, description = "The asset's row_version"),
    ),
    request_body = catalog_index::CatalogDescriptionBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The drafted description", body = catalog_index::CatalogAssetSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks metadata.read", body = ErrorResponse),
        (status = 404, description = "No such asset the caller may see", body = ErrorResponse),
        (status = 409, description = "The asset changed since it was read", body = ErrorResponse),
        (status = 422, description = "A missing If-Match, no description, or one too long", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn patch_description(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    Json(body): Json<catalog_index::CatalogDescriptionBody>,
) -> Result<Json<catalog_index::CatalogAssetSummary>, AppError> {
    catalog_index::may_browse(&ctx)?;
    let expected = if_match(&headers)?;
    let scope = catalog_index::asset_scope(&state, &ctx);
    Ok(Json(
        catalog_index::set_description(&state, &ctx, &scope, id, expected, &body).await?,
    ))
}

/// Approve an asset's description
///
/// Marks a drafted description reviewed. For administrators of the compliance
/// area. Send the asset's `row_version` in `If-Match`.
#[utoipa::path(
    post,
    path = "/api/v1/catalog/assets/{id}/description/approve",
    operation_id = "catalog_approve_description",
    tag = "catalog",
    params(
        ("id" = Uuid, Path, description = "The asset"),
        ("If-Match" = String, Header, description = "The asset's row_version"),
    ),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The approved description", body = catalog_index::CatalogAssetSummary),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 404, description = "No such asset", body = ErrorResponse),
        (status = 409, description = "The asset changed, or its description is not a draft", body = ErrorResponse),
        (status = 422, description = "A missing or malformed If-Match", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn approve_description(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Compliance>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<catalog_index::CatalogAssetSummary>, AppError> {
    let expected = if_match(&headers)?;
    Ok(Json(
        catalog_index::approve_description(&state, &ctx, id, expected).await?,
    ))
}

/// Ask for access to an asset
///
/// Records why the caller needs access (and the role, when they know it) and
/// tells the people who look after the asset: the stewards of its data
/// domain, else its owners, else the compliance administrators. One pending
/// request per person and asset. Needs `metadata.read` or the compliance area.
#[utoipa::path(
    post,
    path = "/api/v1/catalog/assets/{id}/access-requests",
    operation_id = "catalog_request_access",
    tag = "catalog",
    params(("id" = Uuid, Path, description = "The asset")),
    request_body = catalog_index::CatalogAccessRequestBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Submitted)])))),
    responses(
        (status = 200, description = "The request", body = catalog_index::CatalogAccessRequest),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks metadata.read", body = ErrorResponse),
        (status = 404, description = "No such asset, or none the catalogue shows the caller", body = ErrorResponse),
        (status = 409, description = "The caller already has a pending request for it", body = ErrorResponse),
        (status = 422, description = "No reason, or one too long", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn post_access_request(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Json(body): Json<catalog_index::CatalogAccessRequestBody>,
) -> Result<Json<catalog_index::CatalogAccessRequest>, AppError> {
    catalog_index::may_browse(&ctx)?;
    Ok(Json(
        catalog_index::request_access(&state, &ctx, id, &body).await?,
    ))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct AccessRequestsQuery {
    /// Only these: `pending`, `granted`, `refused` or `withdrawn`.
    status: Option<String>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// Rows per page.
    page_size: Option<i64>,
}

/// Requests for access
///
/// The requests for access the caller may decide, the ones that wait first:
/// all of them for an administrator of the compliance area, else those for
/// the assets of the data domains the caller owns, stewards or deputises.
#[utoipa::path(
    get,
    path = "/api/v1/catalog/access-requests",
    operation_id = "catalog_list_access_requests",
    tag = "catalog",
    params(AccessRequestsQuery),
    responses(
        (status = 200, description = "A page of requests with the asset of each", body = PaginatedResponse<catalog_index::CatalogAccessRequestItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 422, description = "Unknown status", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_access_requests(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(query): Query<AccessRequestsQuery>,
) -> Result<Json<PaginatedResponse<catalog_index::CatalogAccessRequestItem>>, AppError> {
    if query
        .status
        .as_deref()
        .is_some_and(|s| !["pending", "granted", "refused", "withdrawn"].contains(&s))
    {
        return Err(AppError::Validation(
            "status is pending, granted, refused or withdrawn".into(),
        ));
    }
    let window = PageWindow::resolve(
        query.page,
        query.page_size,
        PageBase::One,
        DEFAULT_PAGE_SIZE,
    );
    let (items, total) = catalog_index::access_requests(
        &state,
        &ctx,
        query.status.as_deref(),
        window.page_size,
        window.offset,
    )
    .await?;
    Ok(Json(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    )))
}

/// Roles for an access request
///
/// The roles the caller can answer a request with, the smallest first: each
/// gives the access asked for, carries nothing beyond the caller's own
/// privileges, and is one the person who asked does not hold yet. The whole
/// list, at most 200.
#[utoipa::path(
    get,
    path = "/api/v1/catalog/access-requests/{id}/roles",
    operation_id = "catalog_list_access_roles",
    tag = "catalog",
    params(("id" = Uuid, Path, description = "The access request")),
    responses(
        (status = 200, description = "The roles that give the access", body = PaginatedResponse<catalog_index::CatalogAccessRole>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 404, description = "No such request the caller decides", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_access_roles(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<Json<PaginatedResponse<catalog_index::CatalogAccessRole>>, AppError> {
    let roles = catalog_index::roles_for(&state, &ctx, id).await?;
    let total = roles.len() as i64;
    Ok(Json(PaginatedResponse::new(roles, total, 1, MAX_PAGE_SIZE)))
}

/// Decide an access request
///
/// An administrator of the compliance area, or an owner, steward or deputy of
/// the asset's data domain, grants a role or refuses; the person who asked is
/// told. Only a full administrator grants a request of their own. A grant
/// takes the same path as the admin role assignment: step-up, the grant
/// ceiling and the approval gate, so a gated grant waits for a second
/// administrator.
#[utoipa::path(
    post,
    path = "/api/v1/catalog/access-requests/{id}/decide",
    operation_id = "catalog_decide_access",
    tag = "catalog",
    params(("id" = Uuid, Path, description = "The access request")),
    request_body = catalog_index::CatalogAccessDecisionBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::Access, attome_audit::AuditOperation::Grant),
        (attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Rejected),
    ])))),
    responses(
        (status = 200, description = "The decided request", body = catalog_index::CatalogAccessRequest),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The role carries privileges the owner lacks, or step-up is needed", body = ErrorResponse),
        (status = 404, description = "No such request the caller owns", body = ErrorResponse),
        (status = 409, description = "The request is already decided", body = ErrorResponse),
        (status = 422, description = "A grant without a role, or of the caller's own request", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn decide_access_request(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    attome_server::step_up::StepUpCaller(caller): attome_server::step_up::StepUpCaller,
    Path(id): Path<Uuid>,
    Json(body): Json<catalog_index::CatalogAccessDecisionBody>,
) -> Result<Json<catalog_index::CatalogAccessRequest>, AppError> {
    Ok(Json(
        catalog_index::decide_access(&state, caller, &ctx, id, &body).await?,
    ))
}

/// Export the catalogue
///
/// Every asset's metadata (names, descriptions, domain, label,
/// certification; never record values) for a harvester such as Purview or
/// Collibra. For administrators of the compliance area, and only while
/// `catalog.export_enabled` is on (404 otherwise).
#[utoipa::path(
    get,
    path = "/api/v1/catalog/export",
    operation_id = "catalog_export",
    tag = "catalog",
    params(OnePageQuery),
    responses(
        (status = 200, description = "A page of the catalogue", body = PaginatedResponse<catalog_index::CatalogExportAsset>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 404, description = "The export is turned off", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn export_catalog(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Compliance>>,
    Query(query): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<catalog_index::CatalogExportAsset>>, AppError> {
    let window = query.window();
    let (items, total) =
        catalog_index::export_assets(&state, window.page_size, window.offset).await?;
    Ok(Json(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    )))
}

/// The personal data map
///
/// Every attribute about people that the caller may see (labelled personal,
/// financial or health, or classified so before there were labels), with
/// what uses it: queries, views, forms, flows, dashboards. Metadata only.
/// Needs `metadata.read` or the compliance area.
#[utoipa::path(
    get,
    path = "/api/v1/catalog/personal-data-map",
    operation_id = "catalog_personal_data_map",
    tag = "catalog",
    params(OnePageQuery, LocaleQuery),
    responses(
        (status = 200, description = "A page of attributes and what uses each", body = PaginatedResponse<catalog_index::PersonalDataItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks metadata.read", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn personal_data_map(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(query): Query<OnePageQuery>,
    Query(reader): Query<LocaleQuery>,
) -> Result<Json<PaginatedResponse<catalog_index::PersonalDataItem>>, AppError> {
    catalog_index::may_browse(&ctx)?;
    let window = query.window();
    let scope = catalog_index::asset_scope(&state, &ctx);
    let (items, total) = catalog_index::personal_data_map(
        &state,
        &scope,
        reader.locale.as_deref(),
        window.page_size,
        window.offset,
    )
    .await?;
    Ok(Json(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    )))
}

/// L4-T7: the catalogue for its agent tools, behind
/// `attome_core::catalog_tools::CatalogTools`. Each call checks that the
/// caller may browse the catalogue and applies their visibility, as the routes
/// above do.
#[derive(Debug, Clone, Copy, Default)]
pub struct ApiCatalogTools;

impl attome_core::catalog_tools::CatalogTools for ApiCatalogTools {
    fn search<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a SecurityContext,
        q: Option<&'a str>,
        kind: Option<&'a str>,
        limit: i64,
    ) -> attome_core::catalog_tools::CatalogFuture<'a> {
        Box::pin(async move {
            catalog_index::may_browse(ctx)?;
            let scope = catalog_index::asset_scope(state, ctx);
            let filter = catalog_index::AssetFilter {
                q: q.map(str::to_owned),
                kind: kind.map(str::to_owned),
                ..catalog_index::AssetFilter::default()
            };
            let (items, total, facets) =
                catalog_index::search_assets(state, &scope, &filter, limit.clamp(1, 50), 0).await?;
            Ok(serde_json::json!({ "items": items, "total": total, "facets": facets }))
        })
    }

    fn describe<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a SecurityContext,
        asset: Uuid,
    ) -> attome_core::catalog_tools::CatalogFuture<'a> {
        Box::pin(async move {
            catalog_index::may_browse(ctx)?;
            let page = catalog_index::asset_page(state, ctx, asset, None).await?;
            serde_json::to_value(page).map_err(AppError::internal)
        })
    }

    fn draft_description<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a SecurityContext,
        asset: Uuid,
        row_version: i64,
        description_en: Option<&'a str>,
        description_ar: Option<&'a str>,
    ) -> attome_core::catalog_tools::CatalogFuture<'a> {
        Box::pin(async move {
            catalog_index::may_browse(ctx)?;
            let scope = catalog_index::asset_scope(state, ctx);
            let body = catalog_index::CatalogDescriptionBody {
                description_en: description_en.map(str::to_owned),
                description_ar: description_ar.map(str::to_owned),
            };
            let drafted =
                catalog_index::set_description(state, ctx, &scope, asset, row_version, &body)
                    .await?;
            serde_json::to_value(drafted).map_err(AppError::internal)
        })
    }
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/lineage/impact", get(lineage_impact))
        // L4-T4: the asset catalogue.
        .route("/api/v1/catalog/assets", get(search_assets))
        .route("/api/v1/catalog/assets/{id}", get(get_asset))
        .route(
            "/api/v1/catalog/assets/{id}/description",
            patch(patch_description),
        )
        .route(
            "/api/v1/catalog/assets/{id}/description/approve",
            post(approve_description),
        )
        .route(
            "/api/v1/catalog/assets/{id}/access-requests",
            post(post_access_request),
        )
        .route("/api/v1/catalog/access-requests", get(list_access_requests))
        .route(
            "/api/v1/catalog/access-requests/{id}/roles",
            get(list_access_roles),
        )
        .route(
            "/api/v1/catalog/access-requests/{id}/decide",
            post(decide_access_request),
        )
        .route("/api/v1/catalog/export", get(export_catalog))
        .route("/api/v1/catalog/personal-data-map", get(personal_data_map))
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document (see `schema.rs`'s identical fragment for why this is split per
/// file).
#[derive(utoipa::OpenApi)]
#[openapi(paths(
    lineage_impact,
    search_assets,
    get_asset,
    patch_description,
    approve_description,
    post_access_request,
    list_access_requests,
    list_access_roles,
    decide_access_request,
    export_catalog,
    personal_data_map
))]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

// ── The lineage of records (EngineJob::CatalogDashboardLineageSweep) ──────────

/// `change_consumer_cursor.consumer` key — see `attome_core::
/// change_feed`'s module doc for the non-destructive per-consumer cursor
/// model every consumer added from D-358 onward uses.
const DASHBOARD_LINEAGE_CONSUMER: &str = "catalog/dashboard-lineage";
const DASHBOARD_LINEAGE_BATCH: i64 = 500;

#[derive(Default, Debug)]
pub struct DashboardLineageStats {
    pub events_processed: usize,
    /// Widgets, metrics and reports whose links were written.
    pub synced: usize,
}

/// `EngineJob::CatalogDashboardLineageSweep`'s handler. Because the
/// outbox cursor for this brand-new consumer starts at the very beginning
/// of `entity_change_event` (never time-windowed —
/// `change_feed::read_batch`'s own doc), the very first ticks after this
/// ships walk every `dashboard_widget` create/update event ever
/// recorded, which is exactly a historical backfill with no separate job
/// needed — see migration `0356`'s header for why dashboards, alone among
/// the four `from_kind`s, don't need an entry in the
/// `metadata_reference_backfill_progress` table.
pub async fn run_dashboard_lineage_sweep(
    state: &EngineState,
) -> Result<DashboardLineageStats, AppError> {
    let mut stats = DashboardLineageStats::default();
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    let events = change_feed::read_batch(
        &mut conn,
        DASHBOARD_LINEAGE_CONSUMER,
        DASHBOARD_LINEAGE_BATCH,
    )
    .await?;
    if events.is_empty() {
        return Ok(stats);
    }

    let mut seen = std::collections::HashSet::new();
    for event in &events {
        stats.events_processed += 1;
        if !seen.insert((event.entity_logicalname.as_str(), event.record_id)) {
            continue;
        }
        let written = match event.entity_logicalname.as_str() {
            "dashboard_widget" => sync_widget_lineage(state, event.record_id).await,
            // P10-T1: what a metric reads follows its definition.
            "dashboard_metric_definition" => {
                attome_metric::lineage_graph::sync_metric_lineage(&state.base.db, event.record_id)
                    .await
            }
            "attome_report" => sync_report_lineage(state, event.record_id).await,
            _ => continue,
        };
        // One record's failure (a transient database error, a widget deleted
        // meanwhile) must not stall the whole sweep, as in
        // `duplicates_match::run_match_sweep`.
        match written {
            Ok(_) => stats.synced += 1,
            Err(error) => tracing::warn!(
                entity = %event.entity_logicalname,
                record = %event.record_id,
                %error,
                "catalog lineage sweep: one record's links could not be written, continuing"
            ),
        }
    }

    if let Some(last) = events.last() {
        change_feed::advance(&mut conn, DASHBOARD_LINEAGE_CONSUMER, last).await?;
    }
    Ok(stats)
}

/// What a stored query stands for in the links of the thing that shows it: the
/// query itself, and everything the query uses (its own writer,
/// `query_admin::write_catalog_lineage`, already worked that out).
async fn through_query(
    state: &EngineState,
    query: Option<&str>,
) -> Result<Vec<attome_core::MetadataReferenceInput>, AppError> {
    let Some(query) = query.and_then(|id| Uuid::parse_str(id).ok()) else {
        return Ok(Vec::new());
    };
    let mut refs = attome_core::references_from(&state.base.db, "query", query).await?;
    refs.push(attome_core::MetadataReferenceInput::definition(
        "query", query,
    ));
    Ok(refs)
}

/// Writes the links of one dashboard widget from its current row: the query
/// it shows with what that uses, and the metrics a KPI widget shows. A widget
/// that is gone, or shows neither, has none.
async fn sync_widget_lineage(state: &EngineState, widget_id: Uuid) -> Result<(), AppError> {
    let row: Option<(Option<String>, Option<String>, serde_json::Value)> = sqlx::query_as(
        "SELECT name, query_id, to_jsonb(w) FROM dashboard_widget w \
         WHERE id = $1 AND is_active = true",
    )
    .bind(widget_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    let (label, refs) = match row {
        None => (String::new(), Vec::new()),
        Some((name, query_id, widget)) => {
            let mut refs = through_query(state, query_id.as_deref()).await?;
            // P10-T1: a KPI widget references the metrics it shows.
            refs.extend(
                attome_dashboard::execution::kpi_metric_refs(&widget)
                    .into_iter()
                    .map(attome_core::MetadataReferenceInput::metric),
            );
            (name.unwrap_or_default(), refs)
        }
    };

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_core::replace_references(&mut tx, "dashboard", widget_id, &label, &refs).await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(())
}

/// Writes the links of one saved report: its query with what that uses.
async fn sync_report_lineage(state: &EngineState, report_id: Uuid) -> Result<(), AppError> {
    let row: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT name, query_ref FROM attome_report WHERE id = $1 AND is_active = true",
    )
    .bind(report_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let (label, query) = row.unwrap_or_default();
    let refs = through_query(state, query.as_deref()).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_core::replace_references(
        &mut tx,
        "report",
        report_id,
        &label.unwrap_or_default(),
        &refs,
    )
    .await?;
    tx.commit().await.map_err(AppError::internal)?;
    Ok(())
}

/// P10-T1: one bounded batch of the backfill that records which metrics
/// existing dashboard widgets show (widgets saved before widget lineage
/// carried metrics), kind `dashboard-metrics`, keyset-paginated by id; 0 once
/// complete. Each widget's whole lineage is rewritten, as the sweep does.
pub async fn backfill_widget_metric_lineage(
    state: &EngineState,
    batch_limit: i64,
) -> Result<usize, AppError> {
    const KIND: &str = "dashboard-metrics";
    let db = &state.base.db;
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let progress = attome_core::backfill_progress(&mut conn, KIND).await?;
    if progress.completed {
        return Ok(0);
    }
    let cursor = progress.last_ref.unwrap_or(Uuid::nil());
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM dashboard_widget WHERE id > $1 AND is_active = true ORDER BY id LIMIT $2",
    )
    .bind(cursor)
    .bind(batch_limit)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    drop(conn);
    let mut last = cursor;
    for id in &ids {
        sync_widget_lineage(state, *id).await?;
        last = *id;
    }
    let completed = (ids.len() as i64) < batch_limit;
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    attome_core::advance_backfill_progress(&mut conn, KIND, last, ids.len() as i64, completed)
        .await?;
    Ok(ids.len())
}

// ── Usage rollup (EngineJob::CatalogUsageRollup) ──────────────────────────

/// L4-T5: days without a write after which an entity nobody reads is unused.
pub const UNUSED_AFTER_DAYS: i64 = 90;

/// Whether an entity is unused: no write in [`UNUSED_AFTER_DAYS`] days (or
/// ever), no search showed it in 30 days, and nothing reads it. Pure.
pub fn is_unused(
    last_write_at: Option<DateTime<Utc>>,
    search_impressions_30d: i64,
    readers: i64,
    now: DateTime<Utc>,
) -> bool {
    let stale = last_write_at.is_none_or(|at| now - at > chrono::Duration::days(UNUSED_AFTER_DAYS));
    stale && search_impressions_30d == 0 && readers == 0
}

#[derive(Default, Debug)]
pub struct UsageRollupStats {
    pub entities_computed: usize,
}

/// `EngineJob::CatalogUsageRollup`'s handler — nightly per-entity snapshot
/// into `catalog_usage_rollup` (migration `0358`). A plain UPSERT
/// per entity, same shape 0358's header compares it to
/// (`api_usage`'s rollup) — never on the request path.
pub async fn run_usage_rollup(db: &DbPool) -> Result<UsageRollupStats, AppError> {
    let mut stats = UsageRollupStats::default();
    // A log table (`s2s_access_log`) has no `is_active`: every row counts.
    let entities: Vec<(String, bool)> = sqlx::query_as(
        "SELECT e.logicalname, EXISTS (SELECT 1 FROM information_schema.columns c \
                 WHERE c.table_schema = current_schema() \
                   AND c.table_name = e.logicalname AND c.column_name = 'is_active') \
           FROM entity_info e WHERE e.is_active IS NULL OR e.is_active = true",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    // L4-T5: how many definitions of each kind use an entity.
    let links: Vec<(String, String, i64)> = sqlx::query_as(&format!(
        "SELECT l.to_entity, l.from_kind, count(DISTINCT l.from_ref) FROM {} l \
          WHERE l.replaced_at IS NULL AND l.to_entity IS NOT NULL \
          GROUP BY l.to_entity, l.from_kind",
        links::LINKS
    ))
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let mut readers_of: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    for (entity, kind, n) in links {
        readers_of.entry(entity).or_default().push((kind, n));
    }

    for (entity, has_is_active) in &entities {
        // Metadata-sourced identifier (just read from entity_info
        // above), quoted through the established helper before reaching
        // dynamic SQL — guidelines §4.
        let table = attome_core::quote_ident(entity);
        let live = if *has_is_active {
            "WHERE is_active = true"
        } else {
            ""
        };
        let usage_row: Result<(i64, Option<DateTime<Utc>>), sqlx::Error> = sqlx::query_as(
            &format!("SELECT COUNT(*), MAX(modified_at) FROM {table} {live}"),
        )
        .fetch_one(db)
        .await;
        // A logicalname registered in entity_info but whose
        // physical table provisioning is somehow incomplete/missing must
        // not abort the whole nightly rollup for every other entity — skip
        // and continue, same posture the dashboard sweep takes per-widget.
        let (record_count, last_write_at) = match usage_row {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(
                    entity = %entity,
                    error = %e,
                    "catalog usage rollup: counting one entity failed, continuing"
                );
                continue;
            }
        };

        let impressions_30d: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM search_impression_row r \
             JOIN search_impression i ON i.id = r.impression_ref \
             WHERE r.entity_logicalname = $1 AND i.created_at > NOW() - INTERVAL '30 days'",
        )
        .bind(entity)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;

        let reader_rows = readers_of.remove(entity).unwrap_or_default();
        let readers: serde_json::Map<String, serde_json::Value> = reader_rows
            .iter()
            .map(|(kind, n)| (kind.clone(), serde_json::json!(n)))
            .collect();
        let unused = is_unused(
            last_write_at,
            impressions_30d,
            reader_rows.iter().map(|(_, n)| n).sum(),
            Utc::now(),
        );

        sqlx::query(
            "INSERT INTO catalog_usage_rollup \
                (entity_logicalname, record_count, last_write_at, search_impressions_30d, \
                 readers, unused, computed_at) \
             VALUES ($1, $2, $3, $4, $5, $6, NOW()) \
             ON CONFLICT (entity_logicalname) DO UPDATE SET \
                record_count = EXCLUDED.record_count, \
                last_write_at = EXCLUDED.last_write_at, \
                search_impressions_30d = EXCLUDED.search_impressions_30d, \
                readers = EXCLUDED.readers, \
                unused = EXCLUDED.unused, \
                computed_at = EXCLUDED.computed_at",
        )
        .bind(entity)
        .bind(record_count)
        .bind(last_write_at)
        .bind(impressions_30d)
        .bind(serde_json::Value::Object(readers))
        .bind(unused)
        .execute(db)
        .await
        .map_err(AppError::internal)?;

        stats.entities_computed += 1;
    }

    Ok(stats)
}
