//! The steward inbox (roadmap L3-T3): one read view over the work waiting
//! on a data steward in the domains they look after: open duplicates, open
//! quality issues and requests for access that wait for an answer, the first
//! due first, then the active legal holds on those domains' entities, which
//! ask for nothing but are good to know.
//! Nothing is edited here; each item carries the deep link of the screen
//! that owns it.
//!
//! A steward's domains are those where they hold the `owner`, `steward` or
//! `deputy` role (`governance_role`). Each source is an [`InboxProvider`]
//! contributing one `SELECT` over the same columns; the route runs them as
//! one `UNION ALL` ordered by due date and cut to the page, so a page never
//! loads more than one page. Held contributions (L1), access reviews (Q11)
//! and DSR scopes (R1) have no entity-scoped rows yet and contribute
//! nothing until they do.
//!
//! **Due.** A duplicate is due two days after it was found, a request for
//! access two days after it was made, a quality issue on its own due date; a
//! legal hold never is. What is past its date counts as overdue, here and in
//! the coverage report.
//!
//! **Cover (L3-T4).** A deputy sees a domain's items only while each of its
//! stewards is out of office (an active `out_of_office` delegation, the
//! approvals' absence record) or the domain has no steward. Once a day
//! ([`escalate_overdue`]) the overdue items go to the domain's owners, once
//! each.
//!
//! Record-level access is applied per entity, before the query: an entity
//! is listed only when the steward may read every record of it (the `read`
//! privilege at the global level, or an administrator), so no item names a
//! record they cannot read and the total never counts one (the rule L2-T10
//! set for quality issues). A steward who reads only part of an entity sees
//! none of its items here; its owning screen lists the ones they may read.

use attome_core::EngineState;
use attome_security::SecurityContextExt;
use attome_server::authz::{Authorized, SelfService};
use attome_server::security::{AccessLevel, SecurityContext};
use attome_types::{
    AppError, DEFAULT_PAGE_SIZE, ErrorResponse, PageBase, PageWindow, PaginatedResponse,
};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// One source of inbox items.
pub trait InboxProvider: Sync {
    /// The item kind it contributes (`duplicate`, `quality_issue`, ...).
    fn source(&self) -> &'static str;
    /// A `SELECT` of `source, id, entity, record_id, related_id, detail,
    /// field, since, due_at` over rows whose entity is in `$1` (a `text[]`),
    /// or `None` while the feature has no such rows. `due_at` is null for
    /// what asks for nothing.
    fn select(&self) -> Option<&'static str>;
    /// The screen that owns the items of `entity`.
    fn link(&self, entity: &str) -> String;
}

struct Duplicates;
struct QualityIssues;
struct AccessRequests;
struct LegalHolds;
/// L1, Q11 and R1: nothing entity-scoped to list yet.
struct Pending(&'static str);

impl InboxProvider for Duplicates {
    fn source(&self) -> &'static str {
        "duplicate"
    }
    fn select(&self) -> Option<&'static str> {
        Some(
            "SELECT 'duplicate'::text AS source, id, entity_logicalname AS entity, \
                    record_a AS record_id, record_b AS related_id, \
                    round(score::numeric, 2)::text AS detail, NULL::text AS field, \
                    detected_at AS since, detected_at + interval '2 days' AS due_at \
               FROM duplicate_candidate \
              WHERE status = 'open' AND entity_logicalname = ANY($1)",
        )
    }
    fn link(&self, entity: &str) -> String {
        format!("/xrm/admin/duplicates?type={entity}")
    }
}

impl InboxProvider for QualityIssues {
    fn source(&self) -> &'static str {
        "quality_issue"
    }
    /// A `uniqueness` issue is left out: its duplicate pair is listed.
    fn select(&self) -> Option<&'static str> {
        Some(
            "SELECT 'quality_issue'::text, id, entity_logicalname, record_id, \
                    related_record_id, dimension, NULLIF(field_logicalname, ''), \
                    detected_at, COALESCE(due_at, detected_at + interval '2 days') \
               FROM quality_issue \
              WHERE status IN ('open', 'in_progress') AND dimension <> 'uniqueness' \
                AND entity_logicalname = ANY($1)",
        )
    }
    fn link(&self, entity: &str) -> String {
        format!("/xrm/admin/data/quality?tab=problems&type={entity}")
    }
}

impl InboxProvider for AccessRequests {
    fn source(&self) -> &'static str {
        "access_request"
    }
    fn select(&self) -> Option<&'static str> {
        Some(
            "SELECT 'access_request'::text, r.id, COALESCE(a.parent_ref, a.ref), NULL::uuid, \
                    NULL::uuid, r.reason, \
                    CASE WHEN a.kind IN ('attribute', 'option_set') \
                         THEN split_part(a.ref, '.', 2) END, \
                    r.created_at, r.created_at + interval '2 days' \
               FROM catalog_access_request r JOIN catalog_asset a ON a.id = r.asset_id \
              WHERE r.status = 'pending' AND COALESCE(a.parent_ref, a.ref) = ANY($1)",
        )
    }
    fn link(&self, _entity: &str) -> String {
        "/xrm/admin/data/catalog?tab=requests".to_owned()
    }
}

impl InboxProvider for LegalHolds {
    fn source(&self) -> &'static str {
        "legal_hold"
    }
    fn select(&self) -> Option<&'static str> {
        Some(
            "SELECT 'legal_hold'::text, id, entity_logicalname, record_id, NULL::uuid, \
                    matter_reference, NULL::text, placed_at, NULL::timestamptz \
               FROM legal_hold \
              WHERE is_deleted = false AND released_at IS NULL \
                AND entity_logicalname = ANY($1)",
        )
    }
    fn link(&self, entity: &str) -> String {
        format!("/xrm/admin/data-protection/legal-holds?type={entity}")
    }
}

impl InboxProvider for Pending {
    fn source(&self) -> &'static str {
        self.0
    }
    fn select(&self) -> Option<&'static str> {
        None
    }
    fn link(&self, _entity: &str) -> String {
        String::new()
    }
}

/// Every provider, in a fixed order.
pub fn providers() -> [&'static dyn InboxProvider; 7] {
    [
        &Duplicates,
        &QualityIssues,
        &AccessRequests,
        &LegalHolds,
        &Pending("held_contribution"),
        &Pending("access_review"),
        &Pending("dsr_scope"),
    ]
}

/// The rows of every provider that has any, over the entities in `$1`; `None`
/// when no provider has. Pure.
pub fn items_sql(providers: &[&dyn InboxProvider]) -> Option<String> {
    let selects: Vec<&str> = providers.iter().filter_map(|p| p.select()).collect();
    (!selects.is_empty()).then(|| selects.join(" UNION ALL "))
}

/// The one query over every provider with rows, what is due first at the top
/// and what asks for nothing at the end, cut to `$2`/`$3`; `None` when no
/// provider has any. The columns are named here, as only the first provider's
/// own query names them and any kind can be asked for alone. Pure.
pub fn inbox_sql(providers: &[&dyn InboxProvider]) -> Option<String> {
    items_sql(providers).map(|items| {
        format!(
            "SELECT source, id, entity, record_id, related_id, detail, field, since, due_at, \
                    count(*) OVER () AS total \
               FROM ({items}) AS items (source, id, entity, record_id, related_id, detail, \
                                        field, since, due_at) \
              ORDER BY due_at NULLS LAST, since, id LIMIT $2 OFFSET $3"
        )
    })
}

/// One item in the inbox.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct InboxItem {
    /// `duplicate`, `quality_issue`, `access_request` or `legal_hold`.
    pub source: String,
    /// The item's id in its own feature.
    pub id: Uuid,
    pub entity: String,
    /// The record it is about; none for a request for access, or a hold on a
    /// whole entity.
    pub record_id: Option<Uuid>,
    /// The other record of a duplicate pair, if any.
    pub related_id: Option<Uuid>,
    /// The duplicate's score (0 to 1), the issue's dimension, why access is
    /// asked for, or the hold's matter reference.
    pub detail: String,
    /// The attribute a quality issue or a request for access is about.
    pub field: Option<String>,
    /// When it was found or asked for, or the hold placed.
    pub since: DateTime<Utc>,
    /// When it should be dealt with; none for a hold.
    pub due_at: Option<DateTime<Utc>>,
    /// The screen that owns it.
    pub link: String,
}

#[derive(sqlx::FromRow)]
struct Row {
    source: String,
    id: Uuid,
    entity: String,
    record_id: Option<Uuid>,
    related_id: Option<Uuid>,
    detail: String,
    field: Option<String>,
    since: DateTime<Utc>,
    due_at: Option<DateTime<Utc>>,
    total: i64,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct InboxQuery {
    /// Only this kind: `duplicate`, `quality_issue`, `access_request` or
    /// `legal_hold`.
    source: Option<String>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// Rows per page.
    page_size: Option<i64>,
}

/// Whether `user` looks after `entity`'s data ([`steward_entities`]).
pub async fn looks_after(db: &sqlx::PgPool, user: Uuid, entity: &str) -> Result<bool, AppError> {
    Ok(steward_entities(db, user)
        .await?
        .iter()
        .any(|one| one == entity))
}

/// The entities of the domains `user` looks after: those they own or
/// steward, and (L3-T4) those they deputise while no steward of the domain
/// is at work (each has an active `out_of_office` delegation, or there is
/// none).
async fn steward_entities(db: &sqlx::PgPool, user: Uuid) -> Result<Vec<String>, AppError> {
    sqlx::query_scalar(
        "SELECT e.logicalname FROM entity_info e \
           JOIN data_domain d ON d.id = e.domain_ref AND d.is_deleted = false \
          WHERE (e.is_active IS NULL OR e.is_active = true) \
            AND EXISTS ( \
                SELECT 1 FROM governance_role g \
                 WHERE g.domain_ref = d.id AND g.user_id = $1 \
                   AND (g.role IN ('owner', 'steward') \
                        OR (g.role = 'deputy' AND NOT EXISTS ( \
                            SELECT 1 FROM governance_role s \
                             WHERE s.domain_ref = d.id AND s.role = 'steward' \
                               AND NOT EXISTS ( \
                                   SELECT 1 FROM approval_delegation a \
                                    WHERE a.from_user = s.user_id AND a.source = 'out_of_office' \
                                      AND a.is_deleted = false \
                                      AND now() >= a.valid_from AND now() < a.valid_to))))) \
          ORDER BY e.logicalname",
    )
    .bind(user)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

/// The steward inbox
///
/// The work waiting on the caller as a data steward (L3-T3): open duplicates, open quality issues and
/// requests for access that wait for an answer, on the entities of the domains they own or steward, or
/// deputise while no steward is at work, the first due first, then the active legal holds on them. Read
/// only; each item links to the screen that owns it. Only entities whose every record the caller may
/// read are listed, so no item names a record they cannot read. A caller who looks after no domain sees
/// none.
#[utoipa::path(
    get,
    path = "/api/v1/governance/inbox",
    operation_id = "get_steward_inbox",
    tag = "governance",
    params(InboxQuery),
    responses(
        (status = 200, description = "Success", body = PaginatedResponse<InboxItem>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 422, description = "Unknown source", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn inbox(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(q): Query<InboxQuery>,
) -> Result<Json<PaginatedResponse<InboxItem>>, AppError> {
    let all = providers();
    let chosen: Vec<&dyn InboxProvider> = all
        .iter()
        .copied()
        .filter(|p| {
            q.source
                .as_deref()
                .is_none_or(|wanted| wanted == p.source())
        })
        .collect();
    if chosen.is_empty() {
        return Err(AppError::Validation(
            "source must be one of: duplicate, quality_issue, access_request, legal_hold".into(),
        ));
    }
    let PageWindow {
        page,
        page_size,
        offset,
    } = PageWindow::resolve(q.page, q.page_size, PageBase::One, DEFAULT_PAGE_SIZE);
    let entities = readable_in_full(
        &state,
        &ctx,
        steward_entities(&state.base.db, ctx.user_id).await?,
    )
    .await?;
    let (Some(sql), false) = (inbox_sql(&chosen), entities.is_empty()) else {
        return Ok(Json(PaginatedResponse::new(Vec::new(), 0, page, page_size)));
    };
    let rows: Vec<Row> = sqlx::query_as(&sql)
        .bind(&entities)
        .bind(page_size)
        .bind(offset)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let total = rows.first().map_or(0, |r| r.total);
    let items = rows
        .into_iter()
        .map(|r| InboxItem {
            link: chosen
                .iter()
                .find(|p| p.source() == r.source)
                .map(|p| p.link(&r.entity))
                .unwrap_or_default(),
            source: r.source,
            id: r.id,
            entity: r.entity,
            record_id: r.record_id,
            related_id: r.related_id,
            detail: r.detail,
            field: r.field,
            since: r.since,
            due_at: r.due_at,
        })
        .collect();
    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

/// The `entities` whose every record `ctx` may read: the `read` privilege,
/// at the global level (or an administrator).
async fn readable_in_full(
    state: &EngineState,
    ctx: &SecurityContext,
    entities: Vec<String>,
) -> Result<Vec<String>, AppError> {
    let mut out = Vec::new();
    for entity in entities {
        if ctx.require(&entity, "read").is_err() {
            continue;
        }
        let Some(entity_id) = state.entities.load().get(&entity).map(|m| m.entity_id) else {
            continue;
        };
        let level = attome_security::resolve_entity_access_level(
            &state.base.db,
            ctx.user_id,
            entity_id,
            &entity,
            attome_security::RecordAction::Read,
        )
        .await?;
        if ctx.is_admin || level == AccessLevel::Global {
            out.push(entity);
        }
    }
    Ok(out)
}

/// One notice an escalation run owes a domain owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverdueNotice {
    pub owner: Uuid,
    pub domain: String,
    /// The items newly overdue in the domain.
    pub items: usize,
}

/// L3-T4, the daily job: every overdue inbox item that was not escalated
/// before is recorded in `steward_escalation`, and each domain with new ones
/// owes each of its owners (L3-T2's `owner` role) one notice naming how many;
/// the job sends them. An item is escalated once.
pub async fn escalate_overdue(state: &EngineState) -> Result<Vec<OverdueNotice>, AppError> {
    let Some(items) = items_sql(&providers()) else {
        return Ok(Vec::new());
    };
    let domains: Vec<(Uuid, String, Vec<String>)> = sqlx::query_as(
        "SELECT d.id, d.name, array_agg(e.logicalname ORDER BY e.logicalname) \
           FROM data_domain d JOIN entity_info e ON e.domain_ref = d.id \
          WHERE d.is_deleted = false AND (e.is_active IS NULL OR e.is_active = true) \
          GROUP BY d.id, d.name",
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut notices = Vec::new();
    for (domain, name, entities) in domains {
        let fresh: Vec<Uuid> = sqlx::query_scalar(&format!(
            "INSERT INTO steward_escalation (source, item_id, domain_ref) \
             SELECT source, id, $2 FROM ({items}) items WHERE due_at < now() \
             ON CONFLICT (source, item_id) DO NOTHING RETURNING item_id"
        ))
        .bind(&entities)
        .bind(domain)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        if fresh.is_empty() {
            continue;
        }
        let owners: Vec<Uuid> = sqlx::query_scalar(
            "SELECT user_id FROM governance_role WHERE domain_ref = $1 AND role = 'owner'",
        )
        .bind(domain)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        notices.extend(owners.into_iter().map(|owner| OverdueNotice {
            owner,
            domain: name.clone(),
            items: fresh.len(),
        }));
    }
    Ok(notices)
}

pub fn routes() -> Router<EngineState> {
    Router::new().route("/api/v1/governance/inbox", get(inbox))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(inbox))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn providers_merge_into_one_query_and_stubs_add_nothing() {
        let all = providers();
        let sql = inbox_sql(&all).expect("four providers have rows");
        assert_eq!(sql.matches("UNION ALL").count(), 3);
        assert!(sql.ends_with("ORDER BY due_at NULLS LAST, since, id LIMIT $2 OFFSET $3"));
        // regression: one kind alone had no column names, unless it was the first.
        let alone: [&dyn InboxProvider; 1] = [&QualityIssues];
        assert!(inbox_sql(&alone).is_some_and(|sql| sql.contains(") AS items (source, id, ")));
        let none: [&dyn InboxProvider; 1] = [&Pending("dsr_scope")];
        assert!(inbox_sql(&none).is_none());
        assert_eq!(
            all.iter().map(|p| p.source()).collect::<Vec<_>>(),
            [
                "duplicate",
                "quality_issue",
                "access_request",
                "legal_hold",
                "held_contribution",
                "access_review",
                "dsr_scope"
            ]
        );
    }
}
