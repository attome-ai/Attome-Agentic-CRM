//! Web Crawling admin API (D-365) — extends D-363's Knowledge Base with a
//! website source. An administrator of the Integrations area manages the
//! sources, or whoever may change knowledge sources
//! (`attome_webcrawl::admin::authorize`; no license module bit gates this, see
//! `attome_webcrawl`'s crate doc for why). Crawl-triggering routes
//! additionally require `config.webcrawl.enabled` (default off) and answer
//! `503 feature_unavailable` without it; read routes always work.
//!
//! Creating the Data Source/Data Item rows an import produces goes through
//! `attome_records::entity_crud::create_record_for` — the same shared primitive the
//! generic `/api/v1/{entity}` route uses — rather than a hand-rolled INSERT,
//! so record-level security (the implicit `record_share` grant),
//! field validation, and audit all stay exactly as the platform guarantees
//! them for every other entity write (guidelines §9).

use attome_core::EngineState;
use attome_server::authz::{AdminArea, Authorized, SelfService};
use attome_types::{AppError, ErrorResponse, OnePageQuery, PaginatedResponse};
use attome_webcrawl::admin::{
    self, Access, ChangeItem, CrawlStatus, PageText, RunItem, UpdateTargetBody, authorize,
};
use attome_webcrawl::model::{
    CreateTargetBody, ImportBody, ImportResult, PageListItem, TargetListItem,
};
use attome_webcrawl::safety;
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header::IF_MATCH},
    routing::{get, post},
};
use uuid::Uuid;

fn require_enabled(state: &EngineState) -> Result<(), AppError> {
    if state.base.config.webcrawl.enabled {
        Ok(())
    } else {
        Err(AppError::FeatureUnavailable)
    }
}

/// Whether sites can be crawled
///
/// Whether this installation crawls at all, and how far one crawl goes.
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/status",
    operation_id = "get_webcrawl_status",
    tag = "admin-webcrawl",
    responses(
        (status = 200, description = "Success", body = CrawlStatus),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read sources", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn crawl_status(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
) -> Result<Json<CrawlStatus>, AppError> {
    admin::status(&state, &ctx).map(Json)
}

// ── Targets ─────────────────────────────────────────────────────────────────

/// List crawl targets
///
/// The websites that are crawled, the newest first, each with how many of
/// its knowledge items wait for a decision.
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/targets",
    tag = "admin-webcrawl",
    params(OnePageQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<TargetListItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_targets(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(q): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<TargetListItem>>, AppError> {
    admin::targets(&state, &ctx, &q).await.map(Json)
}

/// One crawl target
///
/// A website that is crawled, as the list shows it.
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/targets/{id}",
    operation_id = "get_webcrawl_target",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The target")),
    responses(
        (status = 200, description = "Success", body = TargetListItem),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read sources", body = ErrorResponse),
        (status = 404, description = "Target not found", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_target(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<Json<TargetListItem>, AppError> {
    admin::target(&state, &ctx, id).await.map(Json)
}

/// Add a crawl target
///
/// Adds a website and starts its first crawl; an address that is there
/// already takes the settings given and is crawled again, unless a crawl of
/// it is on its way. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/webcrawl/targets",
    tag = "admin-webcrawl",
    request_body = CreateTargetBody,
    responses(
        (status = 201, description = "Success", body = TargetListItem),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not manage sources, or set an administrator's setting", body = ErrorResponse),
        (status = 422, description = "Not a website's address, one on a private network, or a setting outside its values", body = ErrorResponse),
        (status = 503, description = "feature_unavailable: crawling is off (webcrawl.enabled)", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Create),
    ])))),
)]
async fn create_target(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Json(body): Json<CreateTargetBody>,
) -> Result<(StatusCode, Json<TargetListItem>), AppError> {
    authorize(&ctx, Access::Manage)?;
    // K6-T10: an intranet host or a credential is an administrator's call.
    if !AdminArea::Integrations.held_by(&ctx)
        && (body.allow_host.is_some() || body.credential_ref.is_some())
    {
        return Err(AppError::Forbidden);
    }
    require_enabled(&state)?;

    body.validate_settings().map_err(AppError::Validation)?;
    let url_str = body.url.trim();
    // A bare domain ("techbay.io") has no scheme, which `Url::parse` rejects
    // outright rather than guessing one — default to https, same as a
    // browser's address bar, rather than surfacing that as a validation
    // error for the common case of a user typing a domain with no scheme.
    let url_str = if url_str.contains("://") {
        url_str.to_string()
    } else {
        format!("https://{url_str}")
    };
    let url = reqwest::Url::parse(&url_str).map_err(|_| safety::FetchError::NoHost.refusal())?;
    // Fast feedback on an obviously-unsafe URL. The crawl job re-validates
    // regardless (DNS can change between submission and crawl) — this is
    // convenience, not the enforcement point. The intranet host an
    // administrator names here is let through as the crawl will.
    let access = safety::SourceAccess {
        allow_host: body
            .allow_host
            .clone()
            .filter(|host| !host.trim().is_empty()),
        ..Default::default()
    };
    safety::validate_url_for(&url, &access)
        .await
        .map_err(|e| e.refusal())?;

    let max_depth = body
        .max_depth
        .unwrap_or(state.base.config.webcrawl.max_depth as i32)
        .clamp(
            attome_webcrawl::model::MIN_DEPTH,
            attome_webcrawl::model::MAX_DEPTH,
        );

    let mut tx = attome_db::tx::begin(&state.base.db).await?;

    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, hashtext($2))")
        .bind(attome_webcrawl::ADVISORY_LOCK_NAMESPACE)
        .bind(format!("webcrawl/crawl:{}", url.as_str()))
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    if !locked {
        return Err(AppError::Conflict(
            "a crawl of this URL is already being started",
        ));
    }

    // Submitting an already-crawled URL again is a recrawl, not a second
    // website — reuse the existing target row (with whatever depth was just
    // requested) instead of accumulating duplicates for the same site.
    let existing: Option<(Uuid, bool)> = sqlx::query_as(
        "SELECT id, status IN ('pending', 'crawling') FROM webcrawl_target \
          WHERE url = $1 AND is_deleted = FALSE FOR UPDATE",
    )
    .bind(url.as_str())
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    // A crawl on its way reads the site once; a second one beside it would
    // only ask the site for everything twice.
    let underway = existing.is_some_and(|(_, underway)| underway);

    let (status_code, event_name, id): (StatusCode, &str, Uuid) =
        if let Some((existing_id, _)) = existing {
            let id = sqlx::query_scalar(
                "UPDATE webcrawl_target \
             SET status = CASE WHEN $13 THEN status ELSE 'pending' END, \
                 last_error = CASE WHEN $13 THEN last_error END, max_depth = $2, \
                 include_patterns = COALESCE($3, include_patterns), \
                 exclude_patterns = COALESCE($4, exclude_patterns), \
                 languages = COALESCE($5, languages), \
                 import_mode = COALESCE($6, import_mode), \
                 schedule = COALESCE($7, schedule), \
                 sitemap_url = COALESCE($8, sitemap_url), \
                 watch_only = COALESCE($9, watch_only), \
                 allow_host = COALESCE($10, allow_host), \
                 credential_ref = COALESCE($11, credential_ref), \
                 acts_as = $12, row_version = row_version + 1, updated_at = NOW() \
             WHERE id = $1 \
             RETURNING id",
            )
            .bind(existing_id)
            .bind(max_depth as i16)
            .bind(body.include_patterns.as_deref())
            .bind(body.exclude_patterns.as_deref())
            .bind(body.languages.clone())
            .bind(body.import_mode.as_deref())
            .bind(body.schedule.as_deref())
            .bind(body.sitemap_url.as_deref())
            .bind(body.watch_only)
            .bind(body.allow_host.as_deref())
            .bind(body.credential_ref.as_deref())
            .bind(ctx.user_id)
            .bind(underway)
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (StatusCode::OK, "webcrawl_target_recrawled", id)
        } else {
            let id = sqlx::query_scalar(
                "INSERT INTO webcrawl_target \
                 (url, created_by, max_depth, include_patterns, exclude_patterns, languages, \
                  import_mode, schedule, sitemap_url, watch_only, allow_host, credential_ref) \
             VALUES ($1, $2, $3, COALESCE($4, ''), COALESCE($5, ''), \
                     COALESCE($6, '{}'::text[]), COALESCE($7, 'review'), \
                     COALESCE($8, 'manual'), $9, COALESCE($10, false), COALESCE($11, ''), $12) \
             RETURNING id",
            )
            .bind(url.as_str())
            .bind(ctx.user_id)
            .bind(max_depth as i16)
            .bind(body.include_patterns.as_deref())
            .bind(body.exclude_patterns.as_deref())
            .bind(body.languages.clone())
            .bind(body.import_mode.as_deref())
            .bind(body.schedule.as_deref())
            .bind(body.sitemap_url.as_deref())
            .bind(body.watch_only)
            .bind(body.allow_host.as_deref())
            .bind(body.credential_ref.as_deref())
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (StatusCode::CREATED, "webcrawl_target_created", id)
        };

    if !underway {
        attome_jobs::enqueue_in_tx(
            &mut tx,
            attome_core::jobs::EngineJob::CrawlWebsite { target_id: id },
        )
        .await
        .map_err(AppError::internal)?;
    }

    // K6-T8: letting a source reach an intranet host, or sign in, is a
    // security choice: audited in the same transaction (the routes are
    // administrator-only).
    let non_empty = |v: &Option<String>| v.as_deref().is_some_and(|s| !s.trim().is_empty());
    if non_empty(&body.allow_host) || non_empty(&body.credential_ref) {
        attome_audit::security::write_security_event(
            &mut tx,
            &attome_audit::audit_service(&state),
            attome_audit::security::SecurityEvent::new(
                attome_audit::security::MandatoryCategory::Configuration,
                attome_audit::AuditOperation::Update,
                ctx.user_id,
                "webcrawl_target",
                Some(id),
            )
            .named("webcrawl_target.network_access")
            .comment(format!(
                "allow_host={} credential_ref={}",
                body.allow_host.as_deref().unwrap_or(""),
                body.credential_ref.as_deref().unwrap_or("")
            )),
        )
        .await?;
    }

    tx.commit().await.map_err(AppError::internal)?;

    write_business_event(
        &state,
        &ctx,
        attome_audit::AuditOperation::Create,
        event_name,
        Some(id),
        &format!("started a web crawl of {}", url.as_str()),
    )
    .await;

    Ok((status_code, Json(admin::target(&state, &ctx, id).await?)))
}

/// Recrawl a target
///
/// Reads a website again. One whose crawl is on its way is left to it.
/// Audited.
#[utoipa::path(
    post,
    path = "/api/v1/webcrawl/targets/{id}/recrawl",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The target")),
    responses(
        (status = 200, description = "Success", body = TargetListItem),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not manage sources", body = ErrorResponse),
        (status = 404, description = "Target not found", body = ErrorResponse),
        (status = 503, description = "feature_unavailable: crawling is off (webcrawl.enabled)", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update),
    ])))),
)]
async fn recrawl_target(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<Json<TargetListItem>, AppError> {
    authorize(&ctx, Access::Manage)?;
    require_enabled(&state)?;

    let mut tx = attome_db::tx::begin(&state.base.db).await?;

    let queued: Option<Uuid> = sqlx::query_scalar(
        "UPDATE webcrawl_target \
         SET status = 'pending', last_error = NULL, updated_at = NOW() \
         WHERE id = $1 AND is_deleted = FALSE AND status NOT IN ('pending', 'crawling') \
         RETURNING id",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if queued.is_none() {
        return admin::target(&state, &ctx, id).await.map(Json);
    }

    attome_jobs::enqueue_in_tx(
        &mut tx,
        attome_core::jobs::EngineJob::CrawlWebsite { target_id: id },
    )
    .await
    .map_err(AppError::internal)?;

    tx.commit().await.map_err(AppError::internal)?;

    write_business_event(
        &state,
        &ctx,
        attome_audit::AuditOperation::Update,
        "webcrawl_target_recrawled",
        Some(id),
        "recrawl requested",
    )
    .await;

    admin::target(&state, &ctx, id).await.map(Json)
}

/// Delete a crawl target
///
/// Stops crawling a website. The knowledge items its pages became stay, and
/// are no longer kept up to date. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/webcrawl/targets/{id}",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The target")),
    responses(
        (status = 204, description = "Success"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Target not found", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::SoftDelete),
    ])))),
)]
async fn delete_target(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    authorize(&ctx, Access::Manage)?;
    let result = sqlx::query(
        "UPDATE webcrawl_target SET is_deleted = TRUE, row_version = row_version + 1, updated_at = NOW() \
         WHERE id = $1 AND is_deleted = FALSE",
    )
    .bind(id)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    write_business_event(
        &state,
        &ctx,
        attome_audit::AuditOperation::SoftDelete,
        "webcrawl_target_deleted",
        Some(id),
        "target soft-deleted",
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

// ── Pages ───────────────────────────────────────────────────────────────────

/// A target's pages
///
/// Every page the crawls of a website found, by their addresses: what it
/// calls itself, whether it could be read and why not, and the knowledge
/// item it became.
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/targets/{id}/pages",
    operation_id = "list_webcrawl_target_pages",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The target")),
    responses(
        (status = 200, description = "Success", body = Vec<PageListItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read sources", body = ErrorResponse),
        (status = 404, description = "Target not found", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_target_pages(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<PageListItem>>, AppError> {
    admin::pages(&state.base.db, &ctx, id).await.map(Json)
}

/// A page's text
///
/// What the crawler kept of one page, which is what goes into the knowledge
/// base, and how the knowledge item it became differs from it.
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/targets/{id}/pages/{page_id}",
    operation_id = "get_webcrawl_page_text",
    tag = "admin-webcrawl",
    params(
        ("id" = Uuid, Path, description = "The target"),
        ("page_id" = Uuid, Path, description = "The page"),
    ),
    responses(
        (status = 200, description = "Success", body = PageText),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read sources", body = ErrorResponse),
        (status = 404, description = "No such page, or it has no text", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_page_text(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path((id, page_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<PageText>, AppError> {
    admin::page_text(&state, &ctx, id, page_id).await.map(Json)
}

// ── Import ──────────────────────────────────────────────────────────────────

/// Import crawled pages
///
/// Import crawled pages. A page imported before whose text changed on a
/// recrawl replaces its item's text as the next version (K6-T4). Audited.
#[utoipa::path(
    post,
    path = "/api/v1/webcrawl/targets/{id}/import",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The target")),
    request_body = ImportBody,
    responses(
        (status = 200, description = "New pages imported, and changed imported pages updated as new versions", body = ImportResult),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Target not found", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::Entity, attome_audit::AuditOperation::Create),
    ])))),
)]
async fn import_pages(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Json(body): Json<ImportBody>,
) -> Result<Json<ImportResult>, AppError> {
    authorize(&ctx, Access::Manage)?;
    attome_webcrawl::import::import_pages(&state, &ctx, id, &body.page_ids, body.publish)
        .await
        .map(Json)
}

// ── K6-T10: settings, run history and changes to review ────────────────────

/// `If-Match: "<row_version>"`, required.
fn if_match(headers: &HeaderMap) -> Result<i64, AppError> {
    let raw = headers.get(IF_MATCH).ok_or_else(|| {
        AppError::Validation("If-Match: \"<row_version>\" is required to change a source".into())
    })?;
    let value = raw
        .to_str()
        .map_err(|_| AppError::Validation("If-Match header must be ASCII".into()))?
        .trim()
        .trim_matches('"');
    value.parse::<i64>().map_err(|_| {
        AppError::Validation(format!(
            "If-Match must be a row_version integer, got: {value}"
        ))
    })
}

/// Change a crawl source's settings
///
/// Changes a source's settings; each one left out keeps its value. Send the
/// source's `row_version` as `If-Match`. A knowledge manager may change
/// everything but the intranet host and the credential, which stay with
/// administrators. From then on the source works for the caller: its pages
/// become knowledge items with their rights. Audited.
#[utoipa::path(
    patch,
    path = "/api/v1/webcrawl/targets/{id}",
    operation_id = "patch_webcrawl_target",
    tag = "admin-webcrawl",
    params(
        ("id" = Uuid, Path, description = "The source"),
        ("If-Match" = String, Header, description = "The source's row_version, quoted"),
    ),
    request_body = UpdateTargetBody,
    responses(
        (status = 200, description = "The source as it now stands", body = TargetListItem),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not manage sources, or changed an administrator's setting", body = ErrorResponse),
        (status = 404, description = "No such source", body = ErrorResponse),
        (status = 409, description = "version_conflict: the source changed since it was read", body = ErrorResponse),
        (status = 422, description = "A missing or malformed If-Match, or a setting outside its values", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update),
    ])))),
)]
async fn patch_target(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    Json(body): Json<UpdateTargetBody>,
) -> Result<Json<TargetListItem>, AppError> {
    let expected = if_match(&headers)?;
    let row = admin::update_target(&state, &ctx, id, expected, &body).await?;
    write_business_event(
        &state,
        &ctx,
        attome_audit::AuditOperation::Update,
        "webcrawl_target_settings_changed",
        Some(id),
        &format!("settings of {} changed", row.url),
    )
    .await;
    Ok(Json(row))
}

/// A crawl source's runs
///
/// Each crawl of the source, newest first: when it ran, how it ended, the
/// pages it found and what it did to the source's knowledge items.
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/targets/{id}/runs",
    operation_id = "get_webcrawl_target_runs",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The source"), OnePageQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<RunItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read sources", body = ErrorResponse),
        (status = 404, description = "No such source", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_runs(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Query(q): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<RunItem>>, AppError> {
    admin::runs(&state.base.db, &ctx, id, &q).await.map(Json)
}

/// A crawl source's changes to review
///
/// The source's knowledge items a recrawl changed after an editor published
/// them: their text is kept and they wait for review (importing the page
/// again takes the site's version).
#[utoipa::path(
    get,
    path = "/api/v1/webcrawl/targets/{id}/changes",
    operation_id = "get_webcrawl_target_changes",
    tag = "admin-webcrawl",
    params(("id" = Uuid, Path, description = "The source"), OnePageQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<ChangeItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read sources", body = ErrorResponse),
        (status = 404, description = "No such source", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_changes(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Query(q): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<ChangeItem>>, AppError> {
    admin::changes(&state.base.db, &ctx, id, &q).await.map(Json)
}

/// Keep an item as it is
///
/// Decides a change to review for the item: its text stays, and it waits
/// again only when the site changes the page once more. Importing the page
/// again takes the site's text instead. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/webcrawl/targets/{id}/changes/{page_id}/keep",
    operation_id = "keep_webcrawl_change",
    tag = "admin-webcrawl",
    params(
        ("id" = Uuid, Path, description = "The source"),
        ("page_id" = Uuid, Path, description = "The page whose item stays as it is"),
    ),
    responses(
        (status = 204, description = "The item keeps its text"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not manage sources or change the item", body = ErrorResponse),
        (status = 404, description = "No such page, or it became no item", body = ErrorResponse),
        (status = 409, description = "version_conflict: the item was being changed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::Entity, attome_audit::AuditOperation::Update),
    ])))),
)]
async fn keep_change(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path((id, page_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, AppError> {
    authorize(&ctx, Access::Manage)?;
    attome_webcrawl::import::keep_item(&state, &ctx, id, page_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A crawl target being created is a business event, not entity CRUD (D-363's
/// entities are the only registered ones this feature touches, and their own
/// `create_record_for` writes already audit themselves — see `import_pages`).
async fn write_business_event(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    operation: attome_audit::AuditOperation,
    event_name: &str,
    record_id: Option<Uuid>,
    comment: &str,
) {
    let (user_ctx, org_ref) =
        attome_records::entity_crud::fetch_audit_ctx(state, ctx.user_id).await;
    let event = attome_audit::AuditEvent {
        organization_ref: org_ref,
        category: attome_audit::AuditCategory::BusinessEvent,
        entity_name: Some("webcrawl_target".to_string()),
        record_id,
        operation,
        version_before: None,
        version_after: None,
        user_context: user_ctx,
        changed_on: chrono::Utc::now(),
        source: attome_audit::AuditSource::Api,
        request_context: attome_audit::AuditRequestContext::default(),
        correlation_id: None,
        batch_id: None,
        event_name: Some(event_name.to_string()),
        event_comment: Some(comment.to_string()),
        changed_fields: vec![],
        snapshot_json: None,
    };
    let audit_service =
        attome_audit::AuditService::new(&state.base.db, state.audit_signer.as_deref())
            .with_ingest_capture(state.base.config.audit.ingest_capture_enabled)
            .with_chainer_enabled(state.base.config.audit.chainer_enabled)
            .with_erasure_key(state.audit_erasure_key.clone());
    if let Err(e) = audit_service.write(event).await {
        tracing::warn!(error = %e, event_name, "webcrawl: audit write failed");
    }
}

// ── Routes ──────────────────────────────────────────────────────────────────

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/webcrawl/status", get(crawl_status))
        .route(
            "/api/v1/webcrawl/targets",
            get(list_targets).post(create_target),
        )
        .route(
            "/api/v1/webcrawl/targets/{id}",
            get(get_target).delete(delete_target).patch(patch_target),
        )
        .route("/api/v1/webcrawl/targets/{id}/runs", get(list_runs))
        .route("/api/v1/webcrawl/targets/{id}/changes", get(list_changes))
        .route(
            "/api/v1/webcrawl/targets/{id}/changes/{page_id}/keep",
            post(keep_change),
        )
        .route(
            "/api/v1/webcrawl/targets/{id}/recrawl",
            post(recrawl_target),
        )
        .route(
            "/api/v1/webcrawl/targets/{id}/pages",
            get(list_target_pages),
        )
        .route(
            "/api/v1/webcrawl/targets/{id}/pages/{page_id}",
            get(get_page_text),
        )
        .route("/api/v1/webcrawl/targets/{id}/import", post(import_pages))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(
    crawl_status,
    list_targets,
    get_target,
    create_target,
    recrawl_target,
    delete_target,
    list_target_pages,
    get_page_text,
    import_pages,
    patch_target,
    list_runs,
    list_changes,
    keep_change
))]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}
