//! G12-T1: the pages a web portal shows (the `page` model kind, T2-T1, with
//! `audience` `portal` or `public`, T2-T4). The portal app renders them with
//! the page runtime; every component reads its data through this portal's
//! record routes under the portal user's own plan, so a page names what to
//! show and never widens what the user may see.
//!
//! A child of [`super`], so it shares the session, budget and consent path of
//! the record routes. A page the deployment publishes for staff only
//! (`internal`, or no audience) is the same 404 as a missing one. A guest
//! opens the pages published for everybody (`public`), such as a store's, and
//! is asked to sign in for any other, whether there is one or not.
//!
//! The list also names the portal's two places that are no pages of their
//! own, the members' shop and the community, for who may use them.

use std::collections::{BTreeMap, BTreeSet};

use attome_core::EngineState;
use attome_types::{AppError, ErrorResponse, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use super::{Caller, data_caller, plan_of, portal_browse_budget, portal_for};

/// The most pages one index lists.
const MAX_PAGES: i64 = 100;

/// The members' shop in the list, and its `page_type`.
const SHOP: &str = "shop";
/// The community in the list, and its `page_type`.
const COMMUNITY: &str = "community";
/// What the community opens with: whoever reads it may enter.
const COMMUNITY_ENTITY: &str = "forum_category";

/// One page a portal may show, for its navigation.
#[derive(Debug, Serialize, ToSchema)]
pub struct PortalPageSummary {
    pub name: String,
    /// The page's own type; `shop` for the members' shop and `community` for the forum, which are no
    /// page documents and have no titles.
    pub page_type: String,
    pub title_en: Option<String>,
    pub title_ar: Option<String>,
}

/// One page as the portal app renders it.
#[derive(Debug, Serialize, ToSchema)]
pub struct PortalPage {
    pub id: Uuid,
    pub name: String,
    /// A record page's entity, by logical name.
    pub entity_name: Option<String>,
    /// The page document (the page kind's shape), with its `id` and `name`.
    #[schema(value_type = Object)]
    pub doc: Value,
}

/// The newest published portal or public pages, the customer's own first;
/// `name` narrows it to one.
async fn published(
    state: &EngineState,
    name: Option<&str>,
) -> Result<Vec<(Uuid, String, Value)>, AppError> {
    sqlx::query_as(
        "SELECT o.id, o.name, v.doc FROM metadata_object o \
           JOIN LATERAL ( \
               SELECT doc FROM metadata_object_version \
                WHERE object_id = o.id AND state = 'published' \
                ORDER BY version_no DESC LIMIT 1 \
           ) v ON true \
          WHERE o.kind = 'page' AND o.is_active \
            AND v.doc->>'audience' IN ('portal', 'public') \
            AND ($1::text IS NULL OR o.name = $1) \
          ORDER BY (o.app = 'customer') DESC, o.app, o.name \
          LIMIT $2",
    )
    .bind(name)
    .bind(MAX_PAGES)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)
}

fn text(doc: &Value, key: &str) -> Option<String> {
    doc.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn is_public(doc: &Value) -> bool {
    doc.get("audience").and_then(Value::as_str) == Some("public")
}

/// Something a page shows that not everybody may use.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Source<'a> {
    /// The records of an entity.
    Read(&'a str),
    /// A form that makes a record of an entity.
    Create(&'a str),
    /// The store's blocks.
    Store,
}

/// What `doc` shows that not everybody may use. Pure.
fn sources(doc: &Value) -> BTreeSet<Source<'_>> {
    fn walk<'a>(node: &'a Value, found: &mut BTreeSet<Source<'a>>) {
        let named = |pointer: &str| node.pointer(pointer).and_then(Value::as_str);
        found.extend(named("/binding/entity").map(Source::Read));
        if named("/component").is_some_and(|component| component.starts_with("store.")) {
            found.insert(Source::Store);
        }
        let children = node.get("children").and_then(Value::as_array);
        for child in children.into_iter().flatten() {
            walk(child, found);
        }
    }
    let mut found = BTreeSet::new();
    if let Some(root) = doc.get("root") {
        walk(root, &mut found);
        found.extend(
            root.pointer("/props/create/entity")
                .and_then(Value::as_str)
                .map(Source::Create),
        );
    }
    found
}

/// Whether `caller` (a guest when `None`) may use `source`.
async fn usable(
    state: &EngineState,
    caller: Option<&Caller>,
    source: Source<'_>,
) -> Result<bool, AppError> {
    let (entity, write) = match source {
        Source::Store => {
            return Ok(crate::customer_tasks::shop_on(state).is_ok()
                && attome_sales::guest_checkout::enabled(state));
        }
        Source::Read(entity) => (entity, false),
        Source::Create(entity) => (entity, true),
    };
    let Some(caller) = caller else {
        return Ok(false);
    };
    let plan = plan_of(state, caller, entity, write).await?;
    Ok(plan.is_some_and(|plan| {
        if write {
            plan.can_create
        } else {
            plan.can_read
        }
    }))
}

/// The signed-in portal user who has accepted the portal's current terms, or
/// `None` for a guest, whose looks count against the portal's browse budget.
async fn visitor(
    state: &EngineState,
    keyword: &str,
    headers: &HeaderMap,
) -> Result<Option<Caller>, AppError> {
    match data_caller(state, keyword, headers, false).await {
        Ok(caller) => Ok(Some(caller)),
        Err(AppError::Unauthorized) => {
            let portal = portal_for(state, keyword).await?;
            portal_browse_budget(state, &portal).await?;
            Ok(None)
        }
        Err(refused) => Err(refused),
    }
}

/// The places of the portal that are no page documents, for who may use them.
async fn places(state: &EngineState, caller: &Caller) -> Result<Vec<PortalPageSummary>, AppError> {
    let mut open = Vec::new();
    if crate::customer_tasks::shop_on(state).is_ok()
        && crate::customer_tasks::account_of(state, caller.principal.user_id)
            .await?
            .is_some()
    {
        open.push(SHOP);
    }
    if usable(state, Some(caller), Source::Read(COMMUNITY_ENTITY)).await? {
        open.push(COMMUNITY);
    }
    Ok(open
        .into_iter()
        .map(|place| PortalPageSummary {
            name: place.to_owned(),
            page_type: place.to_owned(),
            title_en: None,
            title_ar: None,
        })
        .collect())
}

/// List a portal's pages
///
/// The published pages for portal users (audience `portal` or `public`), at most 100, the
/// deployment's own first, for the portal app's navigation. A page is left out when the person's role
/// may use nothing of what it shows. After them, `shop` for a member whose company may buy and
/// `community` for whoever may read the forum. A guest gets the `public` pages; a portal user needs
/// the portal's current consent.
#[utoipa::path(
    get,
    operation_id = "portal_pages",
    path = "/{keyword}/api/v1/pages",
    tag = "entity",
    params(("keyword" = String, Path, description = "Web portal keyword")),
    responses(
        (status = 200, description = "The portal's pages", body = PaginatedResponse<PortalPageSummary>),
        (status = 403, description = "Consent to the portal's current terms is missing", body = ErrorResponse),
        (status = 404, description = "No such portal", body = ErrorResponse),
    ),
)]
async fn pages_index(
    State(state): State<EngineState>,
    Path(keyword): Path<String>,
    headers: HeaderMap,
) -> Result<Json<PaginatedResponse<PortalPageSummary>>, AppError> {
    let caller = visitor(&state, &keyword, &headers).await?;
    let mut seen = BTreeSet::new();
    let mut pages = published(&state, None).await?;
    // The customer's own page of a name hides an app's of the same name.
    pages
        .retain(|(_, name, doc)| seen.insert(name.clone()) && (caller.is_some() || is_public(doc)));
    let shown: Vec<BTreeSet<Source<'_>>> = pages.iter().map(|(_, _, doc)| sources(doc)).collect();
    let mut open = BTreeMap::new();
    for source in shown.iter().flatten().copied().collect::<BTreeSet<_>>() {
        open.insert(source, usable(&state, caller.as_ref(), source).await?);
    }
    let mut items: Vec<PortalPageSummary> = pages
        .iter()
        .zip(&shown)
        .filter(|(_, shows)| shows.is_empty() || shows.iter().any(|source| open[source]))
        .map(|((_, name, doc), _)| PortalPageSummary {
            name: name.clone(),
            page_type: text(doc, "page_type").unwrap_or_default(),
            title_en: text(doc, "title_en"),
            title_ar: text(doc, "title_ar"),
        })
        .collect();
    if let Some(caller) = &caller {
        items.extend(places(&state, caller).await?);
    }
    let total = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(Json(PaginatedResponse {
        items,
        total,
        page: 1,
        page_size: MAX_PAGES,
        warnings: Vec::new(),
    }))
}

/// Get a portal page
///
/// A published page for portal users, by name, with a record page's entity by logical name. A guest
/// opens a page with the audience `public`; every other name is 401 to them, whether there is such a
/// page or not. A portal user needs the portal's current consent. A page for staff only is 404.
#[utoipa::path(
    get,
    operation_id = "portal_page",
    path = "/{keyword}/api/v1/pages/{name}",
    tag = "entity",
    params(
        ("keyword" = String, Path, description = "Web portal keyword"),
        ("name" = String, Path, description = "The page's name"),
    ),
    responses(
        (status = 200, description = "The page", body = PortalPage),
        (status = 401, description = "The page is not public and there is no valid portal session", body = ErrorResponse),
        (status = 403, description = "Consent to the portal's current terms is missing", body = ErrorResponse),
        (status = 404, description = "No such portal, or no such portal page", body = ErrorResponse),
    ),
)]
async fn page(
    State(state): State<EngineState>,
    Path((keyword, name)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<PortalPage>, AppError> {
    let guest = visitor(&state, &keyword, &headers).await?.is_none();
    let found = published(&state, Some(&name)).await?.into_iter().next();
    let (id, name, mut doc) = if guest {
        found
            .filter(|(_, _, doc)| is_public(doc))
            .ok_or(AppError::Unauthorized)?
    } else {
        found.ok_or(AppError::NotFound)?
    };
    let entity_name = match doc
        .get("entity")
        .and_then(Value::as_str)
        .and_then(|e| Uuid::parse_str(e).ok())
    {
        Some(entity_id) => state
            .entities
            .load()
            .get_by_id(entity_id)
            .map(|meta| meta.logicalname.clone()),
        None => None,
    };
    if let Some(object) = doc.as_object_mut() {
        object.insert("id".into(), Value::String(id.to_string()));
        object.insert("name".into(), Value::String(name.clone()));
    }
    Ok(Json(PortalPage {
        id,
        name,
        entity_name,
        doc,
    }))
}

pub(super) fn routes() -> Router<EngineState> {
    Router::new()
        .route("/{keyword}/api/v1/pages", get(pages_index))
        .route("/{keyword}/api/v1/pages/{name}", get(page))
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(pages_index, page),
    components(schemas(PortalPageSummary, PortalPage))
)]
pub(super) struct PagesApiDoc;

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_page_says_what_not_everybody_may_use() {
        let page = json!({
            "audience": "portal",
            "root": {
                "type": "container",
                "props": { "create": { "entity": "partner_deal", "fields": ["name"] } },
                "children": [
                    { "type": "text", "props": { "text_en": "Welcome" } },
                    { "type": "tabs", "children": [
                        { "type": "list", "binding": { "entity": "service_ticket" } },
                        { "type": "metric", "binding": { "entity": "service_ticket" } },
                        { "type": "custom", "component": "store.cart" },
                    ] },
                ],
            },
        });
        assert_eq!(
            sources(&page),
            BTreeSet::from([
                Source::Read("service_ticket"),
                Source::Create("partner_deal"),
                Source::Store,
            ])
        );
        assert!(!is_public(&page));
    }

    #[test]
    fn a_page_of_words_is_for_everybody() {
        let page = json!({
            "audience": "public",
            "root": { "type": "container", "children": [
                { "type": "text", "props": { "text_en": "About us" } },
                { "type": "custom", "component": "own.banner" },
            ] },
        });
        assert!(sources(&page).is_empty());
        assert!(is_public(&page));
    }
}
