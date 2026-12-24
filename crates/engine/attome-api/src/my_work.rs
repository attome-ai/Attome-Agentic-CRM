//! Dashboard 10/10 Phase 6 ("My Work and Action Center") — the aggregation
//! route over every registered `attome_core::MyWorkProvider`. Composition
//! only: each handler here just fans out to `state.my_work_providers` and
//! shapes the response; the actual eligibility/visibility logic lives in
//! each provider (`crate::my_work_approvals` today).
//!
//! `Authorized<SelfService>`, same posture `sidebar.rs::get_sidebar` already
//! documents for "the caller's own menu, filtered by the caller's own
//! privileges" — here it's "the caller's own actionable work", and every
//! provider is required (by the trait's own doc) to filter to what this
//! specific caller may act on, so the route itself needs no further gate.

use std::collections::HashMap;

use attome_core::{EngineState, MyWorkAction, MyWorkItem, MyWorkPage, MyWorkProvider};
use attome_server::authz::{Authorized, SelfService};
use attome_server::security::SecurityContext;
use attome_types::{AppError, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::get,
};
use chrono::{DateTime, Utc};
use futures_util::future::try_join_all;
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// `?cursor=&limit=` on `GET /api/v1/my-work/{provider}` — mirrors
/// `PaginatedResponse`'s own `page_size` bounds (guidelines §12) even though
/// the envelope here is cursor-shaped, not page-numbered (§12's
/// `query/execute` exception: a large, provider-owned scan, not a bounded
/// structural walk).
#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct MyWorkListQuery {
    /// The `next_cursor` of the previous page.
    cursor: Option<String>,
    /// The most rows to return.
    limit: Option<i64>,
}

/// `?limit=` on `GET /api/v1/my-work`.
#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct MyWorkOverviewQuery {
    /// The most items to return.
    limit: Option<i64>,
}

/// Everything that waits for the caller, in one answer.
#[derive(Debug, Serialize, ToSchema)]
struct MyWorkOverview {
    /// The most pressing items of every provider, the first to deal with first.
    items: Vec<MyWorkItem>,
    /// How many each provider has, by its name; the ones past `limit` included.
    counts: HashMap<String, usize>,
}

/// Everything that waits for me
///
/// The most pressing items of every provider in one list: by the time each is
/// due, or since when it waits when it has no due time; undated ones last. A
/// provider that shows another's items from its own side is left out, so
/// nothing stands in the list twice.
#[utoipa::path(
    get,
    path = "/api/v1/my-work",
    tag = "my-work",
    params(MyWorkOverviewQuery),
    responses(
        (status = 200, description = "Success", body = MyWorkOverview),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn overview(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(query): Query<MyWorkOverviewQuery>,
) -> Result<Json<MyWorkOverview>, AppError> {
    let limit = query
        .limit
        .unwrap_or(DEFAULT_PAGE_SIZE)
        .clamp(1, MAX_PAGE_SIZE) as usize;
    let first_pages = try_join_all(
        state
            .my_work_providers
            .iter()
            .filter(|provider| provider.repeats().is_none())
            .map(|provider| first_page(&state, &ctx, provider.as_ref(), limit)),
    )
    .await?;
    let mut items = Vec::new();
    let mut counts = HashMap::new();
    for (name, count, page) in first_pages {
        counts.insert(name.to_string(), count);
        items.extend(page);
    }
    by_urgency(&mut items);
    items.truncate(limit);
    Ok(Json(MyWorkOverview { items, counts }))
}

/// One provider's first `limit` items and how many it has: counted apart only
/// when there are more than fit.
async fn first_page(
    state: &EngineState,
    ctx: &SecurityContext,
    provider: &dyn MyWorkProvider,
    limit: usize,
) -> Result<(&'static str, usize, Vec<MyWorkItem>), AppError> {
    let MyWorkPage(page) = provider.list(state, ctx, None, limit).await?;
    let count = match page.next_cursor {
        Some(_) => provider.count(state, ctx).await?,
        None => page.items.len(),
    };
    Ok((provider.name(), count, page.items))
}

/// When an item asks for attention: by when it is due, or since when it waits.
fn wanted_at(item: &MyWorkItem) -> Option<DateTime<Utc>> {
    item.due_date.or(item.since)
}

/// The first to deal with first; an item with no time at all comes last.
fn by_urgency(items: &mut [MyWorkItem]) {
    items.sort_by(|a, b| {
        let (a_at, b_at) = (wanted_at(a), wanted_at(b));
        a_at.is_none()
            .cmp(&b_at.is_none())
            .then_with(|| a_at.cmp(&b_at))
            .then_with(|| a.record_id.cmp(&b.record_id))
    });
}

/// My open work counts
///
/// Every open item this caller has, across every registered provider.
/// Cheap: each provider's `count` is documented to skip item bodies.
#[utoipa::path(
    get,
    path = "/api/v1/my-work/counts",
    tag = "my-work",
    responses(
        (status = 200, description = "Success", body = HashMap<String, usize>),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn counts(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
) -> Result<Json<HashMap<String, usize>>, AppError> {
    let mut out = HashMap::new();
    for provider in state.my_work_providers.iter() {
        let count = provider.count(&state, &ctx).await?;
        out.insert(provider.name().to_string(), count);
    }
    Ok(Json(out))
}

/// My open work items
///
/// A page of this caller's open items from one named provider
/// (`MyWorkProvider::name()`, e.g. `"approvals"`).
#[utoipa::path(
    get,
    path = "/api/v1/my-work/{provider}",
    tag = "my-work",
    params(("provider" = String, Path, description = "The provider's key"), MyWorkListQuery),
    responses(
        (status = 200, description = "Success", body = MyWorkPage),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 404, description = "No such provider", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_provider(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(provider_name): Path<String>,
    Query(query): Query<MyWorkListQuery>,
) -> Result<Json<MyWorkPage>, AppError> {
    let provider = find_provider(&state, &provider_name)?;
    let limit = query
        .limit
        .unwrap_or(DEFAULT_PAGE_SIZE)
        .clamp(1, MAX_PAGE_SIZE) as usize;
    let cursor = attome_types::cursor::open_opt(query.cursor.as_deref())?;
    let page = provider
        .list(&state, &ctx, cursor.as_deref(), limit)
        .await?;
    Ok(Json(page))
}

/// Actions on a work item
///
/// The actions this caller may take on one specific item right now,
/// re-resolved fresh (never `list`'s earlier snapshot — the trait's own
/// concurrency posture).
#[utoipa::path(
    get,
    path = "/api/v1/my-work/{provider}/{record_id}/actions",
    tag = "my-work",
    params(("provider" = String, Path, description = "The provider's key"), ("record_id" = Uuid, Path, description = "The record")),
    responses(
        (status = 200, description = "Success", body = Vec<MyWorkAction>),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 404, description = "No such provider", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn item_actions(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path((provider_name, record_id)): Path<(String, Uuid)>,
) -> Result<Json<Vec<MyWorkAction>>, AppError> {
    let provider = find_provider(&state, &provider_name)?;
    let actions = provider.actions(&state, &ctx, record_id).await?;
    Ok(Json(actions))
}

fn find_provider<'a>(
    state: &'a EngineState,
    name: &str,
) -> Result<&'a dyn attome_core::MyWorkProvider, AppError> {
    state
        .my_work_providers
        .iter()
        .map(AsRef::as_ref)
        .find(|p| p.name() == name)
        .ok_or(AppError::NotFound)
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/my-work", get(overview))
        .route("/api/v1/my-work/counts", get(counts))
        .route("/api/v1/my-work/{provider}", get(list_provider))
        .route(
            "/api/v1/my-work/{provider}/{record_id}/actions",
            get(item_actions),
        )
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document, same split `sidebar.rs` documents (private handlers need their
/// own fragment; `openapi.rs` merges every fragment back together).
#[derive(utoipa::OpenApi)]
// `MyWorkItem` is registered by hand: `MyWorkPage`'s generic envelope inlines
// it, and the Angular client names it (BTY-12).
#[openapi(
    paths(overview, counts, list_provider, item_actions),
    components(schemas(attome_core::MyWorkItem, attome_core::MyWorkSubject))
)]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(title: &str, due: Option<i64>, since: Option<i64>) -> MyWorkItem {
        let at = |hours: i64| DateTime::from_timestamp(hours * 3_600, 0).expect("a valid time");
        MyWorkItem {
            provider: "approvals".to_string(),
            source_entity: "approval_request".to_string(),
            record_id: Uuid::now_v7(),
            title: title.to_string(),
            kind: None,
            reference: None,
            about: None,
            asked_by: None,
            since: since.map(at),
            due_date: due.map(at),
            priority: None,
            state: "pending".to_string(),
            actions: Vec::new(),
            row_version: None,
        }
    }

    #[test]
    fn the_first_to_deal_with_comes_first_and_undated_items_last() {
        let mut items = vec![
            item("undated", None, None),
            item("due later", Some(30), Some(1)),
            item("waits since yesterday", None, Some(10)),
            item("due first", Some(5), None),
        ];
        by_urgency(&mut items);
        let titles: Vec<&str> = items.iter().map(|i| i.title.as_str()).collect();
        assert_eq!(
            titles,
            ["due first", "waits since yesterday", "due later", "undated"]
        );
    }
}
