/// Single execute endpoint mirroring attome-root's POST /api/query/execute.
///
/// Returns both column definitions (from sql_query.table_definition)
/// and row data in one response — no separate schema call needed.
use attome_server::authz::{Authorized, RecordScoped};
use axum::{Json, Router, extract::State, routing::post};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Column, Executor};
use utoipa::ToSchema;
use uuid::Uuid;

use attome_core::filter::{FieldCastError, FilterSchema};
use attome_core::{EngineState, FieldType, Filter, parameter_cast, quote_ident};
use attome_db::DbPool;
use attome_security::SecurityContextExt;
use attome_server::security::{AccessLevel, SecurityContext};
use attome_types::AppError;

// ── Request ───────────────────────────────────────────────────────────────────

#[derive(Deserialize, Serialize, ToSchema)]
pub struct ExecuteQueryRequest {
    /// Direct: specific query UUID
    query_id: Option<Uuid>,
    /// Direct list/view selection. The view resolves to its referenced SQL query.
    view_id: Option<Uuid>,
    /// Entity UUID (from entity_info) — backend looks up default view
    entity_logical_name: Option<Uuid>,
    /// Fallback: entity name string — backend derives UUID via entity_info
    entity: Option<String>,

    /// One-based — the first page is `page=1` (D-347). Unlike the platform's
    /// `GET` list endpoints, which clamp an out-of-range page, this one rejects
    /// `page < 1` with 422; `page > 10000` is likewise rejected rather than
    /// clamped, to push large scans onto `after_id` (D-031).
    #[serde(default = "one")]
    #[schema(minimum = 1, maximum = 10000, default = 1)]
    page: i64,
    #[serde(default = "fifty")]
    #[schema(minimum = 1, maximum = 200, default = 50)]
    page_size: i64,
    #[serde(default)]
    search: String,
    #[serde(default)]
    order_by: String,
    /// `"asc"` or `"desc"` — see `Filter::op`'s doc comment for why this
    /// isn't expressed as a JSON-schema `enum` constraint (P-api-contract
    /// Phase 0 disclosure: same reason applies here).
    #[serde(default = "asc")]
    #[schema(default = "asc", example = "asc")]
    order_dir: String,
    /// A2-T3: `"lat,lng"`: sort by distance from this point, nearest first
    /// (`order_dir: desc` for farthest first). `order_by` must name a
    /// geolocation field; rows without a point come last (first for
    /// `desc`). One page only:
    /// not with `after_id` or `seek` (422), and no `next_cursor`.
    #[serde(default)]
    #[schema(example = "24.7136,46.6753")]
    order_near: Option<String>,
    #[serde(default)]
    filters: Vec<Filter>,
    /// P-stored-query-containment phase 2 / D-126: `true` is the only way to
    /// get an exact `COUNT(*) OVER()` total — the full-set window scan is
    /// expensive enough (audit finding #25) that it is opt-in, not the
    /// default, now that cursor mode (below) is the default execution mode.
    /// Defaulting this to `false` (was `true` pre-phase-2) is the one
    /// behavioral flip this plan makes to the wire contract.
    #[serde(default)]
    #[schema(default = false)]
    include_total: bool,
    /// P1.11(g)/P-stored-query-containment phase 2: the id of the last row
    /// the caller already has. `Some` continues an existing keyset/cursor
    /// page; `None` with `include_total: false` (the default) still runs in
    /// cursor mode, starting from the beginning of the set — see
    /// `config.query.cursor_default`. `page`/`page_size` (offset math) are
    /// ignored whenever cursor mode is in effect.
    #[serde(default)]
    after_id: Option<Uuid>,
    /// AA4-T4: start a keyset page at this sort value ("jump to M", "jump
    /// to March"): the first page holds the rows whose `order_by` value is
    /// at or after it (at or before it for `desc`), with a `next_cursor` as
    /// usual. Coerced and bound like a filter value on the sort column, so a
    /// value of the wrong type is a 422; no rows are counted to find the
    /// place. Not with `after_id` (422).
    #[serde(default)]
    seek: Option<Value>,
    /// M01 Core P3 gap (D-455) — narrows a single-entity query to rows
    /// linked, through a named M:M relationship, to one anchor record on
    /// the relationship's other side. `AppError::Validation` (422) for a
    /// multi-entity/custom-SQL query (`entity_logical_name.is_some()` is
    /// false — there is no single attribute set / entity for a relationship
    /// to resolve against, the same D-057 boundary record-level RLS
    /// scoping already draws in this file) or for a relationship that
    /// exists but does not connect this query's entity.
    #[serde(default)]
    related_to: Option<RelatedToFilter>,
    /// D-521 — pinned execution: run this exact immutable
    /// `sql_query_version` instead of the query's current SQL. The
    /// version must belong to the resolved query and the query must still be
    /// active. Only the SQL text, relation inventory and cost estimate come
    /// from the pinned version; `required_privilege`, record-level scope and
    /// the cost ceiling are evaluated at run time exactly as for an unpinned
    /// call (pinned SQL, live security). A published dashboard records the
    /// version each widget was published with and executes it through this.
    #[serde(default)]
    query_version_id: Option<Uuid>,
    /// S1-T1: the attributes to return, in this order; `id` is always
    /// included. Absent returns the query's full column list. A name the
    /// query does not return, or one the caller may not read, is the same
    /// 422 `unknown attribute`. A13-T1: a name may follow one or two lookups
    /// (`account_ref.industry`) to read a related record's field.
    #[serde(default)]
    select: Option<Vec<String>>,
    /// L7-T4: a delta token from an earlier answer, or `latest` for a first
    /// one: answer the changes since it among the rows this query selects
    /// (`EntityDelta`: created, updated, deleted, next_token) instead of a
    /// page. A query over one entity only. `410 resync_needed` once the token
    /// is older than the change feed keeps.
    #[serde(default)]
    delta_token: Option<String>,
    /// S1-T2: page by keyset whatever `query.cursor_default` says (the
    /// generic list route's contract is a cursor page). Never sent by a
    /// client.
    #[serde(skip)]
    force_cursor: bool,
    /// AA4-T8: return every column the view's query returns, not only the
    /// ones the view shows (a widget being drafted may chart any of them, as
    /// its published snapshot does). Never sent by a client.
    #[serde(skip)]
    whole_row: bool,
}

impl std::fmt::Debug for ExecuteQueryRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExecuteQueryRequest")
            .finish_non_exhaustive()
    }
}

impl ExecuteQueryRequest {
    /// D-543 — a server-side caller (a published dashboard widget) building a
    /// request for one stored query at one pinned version. Deliberately narrow:
    /// no `view_id` (a published widget resolves its query at publish time),
    /// and the definition travels separately as a [`PublishedDefinition`].
    pub fn for_published_widget(
        query_id: Uuid,
        query_version_id: Option<Uuid>,
        page_size: i64,
        filters: Vec<Filter>,
    ) -> Self {
        Self {
            query_id: Some(query_id),
            view_id: None,
            entity_logical_name: None,
            entity: None,
            page: 1,
            page_size,
            search: String::new(),
            order_by: String::new(),
            order_dir: "asc".to_string(),
            order_near: None,
            filters,
            include_total: false,
            after_id: None,
            seek: None,
            related_to: None,
            query_version_id,
            select: None,
            delta_token: None,
            force_cursor: false,
            whole_row: false,
        }
    }

    /// S1-T2: the request `GET /api/v1/{entity}` runs: the entity's default
    /// view, a keyset page from `after_id`, no total.
    #[allow(clippy::too_many_arguments)]
    pub fn for_entity_list(
        entity: String,
        filters: Vec<Filter>,
        order_by: String,
        order_dir: String,
        page_size: i64,
        after_id: Option<Uuid>,
        select: Option<Vec<String>>,
    ) -> Self {
        let mut request = Self::for_published_widget(Uuid::nil(), None, page_size, filters);
        request.query_id = None;
        request.delta_token = None;
        request.entity = Some(entity);
        request.order_by = order_by;
        request.order_dir = order_dir;
        request.after_id = after_id;
        request.select = select;
        request.force_cursor = true;
        request
    }

    /// B18-T5: the request an offline pull runs, through the same execution
    /// path as any list (privilege gate, record scope, field security,
    /// read-only pool): one stored query, or the entity's default view when
    /// `query_id` is `None`; a keyset page from `after_id`; no total.
    /// `changed_since` keeps the rows changed at or after it (the query must
    /// return `modified_at`); `by_modified` pages by `(modified_at, id)`
    /// instead of `id`. `ids_only` returns just the `id` column.
    #[allow(clippy::too_many_arguments)]
    pub fn for_offline_pull(
        entity: String,
        query_id: Option<Uuid>,
        changed_since: Option<chrono::DateTime<chrono::Utc>>,
        by_modified: bool,
        page_size: i64,
        after_id: Option<Uuid>,
        ids_only: bool,
    ) -> Self {
        let filters = changed_since
            .map(|since| {
                vec![Filter {
                    field: "modified_at".to_owned(),
                    op: "gte".to_owned(),
                    value: Some(Value::String(since.to_rfc3339())),
                }]
            })
            .unwrap_or_default();
        let mut request = Self::for_published_widget(
            query_id.unwrap_or_else(Uuid::nil),
            None,
            page_size,
            filters,
        );
        if query_id.is_none() {
            request.query_id = None;
            request.entity = Some(entity);
        }
        if by_modified {
            request.order_by = "modified_at".to_owned();
        }
        request.after_id = after_id;
        request.select = ids_only.then(|| vec!["id".to_owned()]);
        request.force_cursor = true;
        request
    }

    /// P7-T1: this request as a dashboard drill's page of rows: a keyset page
    /// from `after_id` (D-522: the same query, filters and security as the
    /// widget's value, so the rows cannot drift from it).
    pub fn drill_page(mut self, after_id: Option<Uuid>) -> Self {
        self.after_id = after_id;
        self.include_total = false;
        self.force_cursor = true;
        self
    }

    /// P7-T1: this request as a dashboard drill's count: one offset row with
    /// the exact total (only offset mode counts; see `include_total`).
    pub fn drill_count(mut self) -> Self {
        self.page = 1;
        self.page_size = 1;
        self.after_id = None;
        self.include_total = true;
        self.force_cursor = false;
        self
    }

    /// Dashboard 10/10 Phase 2.3 — an editor's draft preview of a widget: its
    /// live view (preferred, as the viewer always rendered it) or query, never
    /// pinned. `None` when the widget names neither.
    pub fn for_draft_widget(
        view_id: Option<Uuid>,
        query_id: Option<Uuid>,
        page_size: i64,
        filters: Vec<Filter>,
    ) -> Option<Self> {
        if view_id.is_none() && query_id.is_none() {
            return None;
        }
        let mut request = Self::for_published_widget(Uuid::nil(), None, page_size, filters);
        request.query_id = if view_id.is_some() { None } else { query_id };
        request.view_id = view_id;
        request.whole_row = true;
        Some(request)
    }
}

#[derive(Deserialize, Serialize, ToSchema)]
pub struct RelatedToFilter {
    /// `relationship_info.name`.
    relationship: String,
    /// The anchor record's id, on the relationship's side OTHER than this
    /// query's own entity.
    id: Uuid,
}

impl std::fmt::Debug for RelatedToFilter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelatedToFilter").finish_non_exhaustive()
    }
}

fn one() -> i64 {
    1
}
fn fifty() -> i64 {
    50
}
fn asc() -> String {
    "asc".to_owned()
}

// `Filter` (and its scalar/array value validators below) lives in
// `attome_core::filter` now — promoted once `attome-search`'s aggregation
// endpoint needed the exact same grammar (coding-guidelines.md §1: shared
// XRM primitives belong in attome-core once more than one engine owns
// the concept). Imported above; this file's own WHERE-loop below is
// unchanged, since it stays entangled with this file's `ColumnDef`/
// `table_definition`-derived whitelist.

// ── DB lookup ─────────────────────────────────────────────────────────────────

#[derive(sqlx::FromRow)]
struct SqlQueryRow {
    id: Uuid,
    view_id: Option<Uuid>,
    sql_query: String,
    table_definition: Option<String>, // varchar in DB — parse as JSON manually
    record_no: Option<String>,
    /// P1.1e: if set, `execute` requires this exact privilege key instead of
    /// the coarse admin-only default — checked via `SecurityContext`.
    required_privilege: Option<String>,
    /// P1.1e: raises the read-only transaction's `statement_timeout` from
    /// the 500ms fast-read default to 5s.
    is_report: bool,
    /// P1.11(h): which entity (if any) this query is over — lets the
    /// unindexed-sort/filter warning below look up `attribute_info`
    /// flags via the cached registry. `None` for a custom multi-entity/
    /// join query, which has no single attribute set to check against.
    entity_logical_name: Option<Uuid>,
    /// D-429's view `kind`/`view_metadata` (chart follow-up, migration 0447)
    /// — `None` when this execution has no bound view (the bare `query_id`
    /// branch below). Threaded into `ExecMeta` so a non-admin dashboard
    /// widget viewer can render a `kind = chart` view's settings without a
    /// second, admin-gated `GET /api/v1/admin/views/{id}` call — same "no new
    /// endpoint, reuse the feed already trusted" posture D-429 established
    /// for kanban/calendar.
    view_kind: Option<String>,
    view_metadata: Option<Value>,
}

/// A1-T6: the filter operators that bound a high-volume entity's window.
const WINDOW_OPS: &[&str] = &["eq", "gt", "gte", "lt", "lte", "in"];

/// A1-T6: whether `filters`, or the WHERE clause of the query's own SQL,
/// name a window on the partition column. Pure.
pub fn names_date_window(filters: &[Filter], sql: &str) -> bool {
    let column = attome_metadata::provision::storage::PARTITION_COLUMN;
    let in_filters = filters
        .iter()
        .any(|f| f.field == column && WINDOW_OPS.contains(&f.op.as_str()));
    let lower = sql.to_ascii_lowercase();
    let in_sql = lower
        .find(" where ")
        .is_some_and(|at| lower[at..].contains(column));
    in_filters || in_sql
}

/// A1-T6: the window a high-volume entity's view shows when it names none:
/// the last 30 days. Pure.
pub fn default_date_window(now: chrono::DateTime<chrono::Utc>) -> Filter {
    let days = attome_metadata::provision::storage::DEFAULT_WINDOW_DAYS;
    Filter {
        field: attome_metadata::provision::storage::PARTITION_COLUMN.into(),
        op: "gte".into(),
        value: Some(Value::String(
            (now - chrono::Duration::days(days)).to_rfc3339(),
        )),
    }
}

async fn lookup(db: &DbPool, body: &ExecuteQueryRequest) -> Result<SqlQueryRow, AppError> {
    // 1. Direct: caller knows the exact query UUID
    if let Some(qid) = body.query_id {
        return sqlx::query_as(
            attome_db::tagged_sql!("query.execute", "SELECT id, NULL::uuid AS view_id, sql_query, table_definition, record_no, required_privilege, is_report,
                    entity_logical_name, NULL::varchar AS view_kind, NULL::jsonb AS view_metadata
             FROM sql_query WHERE id = $1 AND is_active = true LIMIT 1"),
        )
        .bind(qid)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
        .ok_or(AppError::NotFound);
    }

    // 2. A view is list/presentation metadata and references executable SQL.
    if let Some(view_id) = body.view_id {
        return sqlx::query_as(
            attome_db::tagged_sql!("query.execute", "SELECT q.id, v.id AS view_id, q.sql_query, v.table_definition::text, v.name AS record_no,
                    q.required_privilege, q.is_report, v.entity_logical_name,
                    v.kind AS view_kind, v.view_metadata AS view_metadata
             FROM view v
             JOIN sql_query q ON q.id = v.sql_query_ref
             WHERE v.id = $1 AND v.is_active = true AND q.is_active = true
             LIMIT 1"),
        )
        .bind(view_id)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
        .ok_or(AppError::NotFound);
    }

    // 3. Lists resolve the entity's explicit default view; they never infer a
    // view from an arbitrary SQL query or query insertion order.
    if let Some(eln) = body.entity_logical_name {
        return sqlx::query_as(
            attome_db::tagged_sql!("query.execute", "SELECT q.id, v.id AS view_id, q.sql_query, v.table_definition::text, v.name AS record_no,
                    q.required_privilege, q.is_report, v.entity_logical_name,
                    v.kind AS view_kind, v.view_metadata AS view_metadata
             FROM view v
             JOIN sql_query q ON q.id = v.sql_query_ref
             WHERE v.entity_logical_name = $1
               AND v.is_default = true AND v.is_active = true
               AND q.is_active = true
             LIMIT 1"),
        )
        .bind(eln)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
        .ok_or(AppError::NotFound);
    }

    // 4. Resolve the entity's explicit default view by logical name.
    if let Some(ref entity) = body.entity {
        return sqlx::query_as(
            attome_db::tagged_sql!("query.execute", "SELECT csq.id, v.id AS view_id, csq.sql_query, v.table_definition::text, v.name AS record_no,
                    csq.required_privilege, csq.is_report, v.entity_logical_name,
                    v.kind AS view_kind, v.view_metadata AS view_metadata
             FROM view v
             JOIN sql_query csq ON csq.id = v.sql_query_ref
             JOIN entity_info ei ON ei.id = v.entity_logical_name
             WHERE ei.logicalname = $1
               AND v.is_default = true AND v.is_active = true
               AND csq.is_active = true
             LIMIT 1"),
        )
        .bind(entity)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
        .ok_or(AppError::NotFound);
    }

    Err(AppError::internal(
        "query_id, view_id, entity_logical_name, or entity required",
    ))
}

/// S1-T2: the query `GET /api/v1/{entity}` lists: the system columns and
/// every attribute the caller may read on the interactive surface (D-589),
/// over live rows. `None` when the entity is not in the registry (the
/// default view's own SQL is used then).
fn entity_list_sql(
    state: &EngineState,
    ctx: &SecurityContext,
    entity_id: Option<Uuid>,
) -> Option<String> {
    let registry = state.entities.load();
    let meta = registry.get_by_id(entity_id?)?;
    let primary = meta.primary_name_attribute.as_deref();
    // Q15-T1: masked fields are masked in the query.
    let columns = attome_core::select_columns_access(&meta.attrs, |attr| {
        attome_security::field_gate::projection(
            ctx,
            &meta.logicalname,
            attr,
            primary,
            attome_security::field_gate::Surface::Interactive,
        )
    });
    Some(format!(
        "SELECT {columns} FROM {} WHERE is_active = true",
        quote_ident(&meta.logicalname)
    ))
}

/// The most fields a search over a view with no text column of its own reads.
const MAX_ROW_SEARCH_COLUMNS: usize = 8;

/// The fields of `entity_id` the caller may read in full on this surface, as
/// columns a filter or a search may name although the query does not select
/// them, with the multi-select ones. Sensitive fields are left out: a filter
/// on a value the view does not show would tell the caller about it, and the
/// read-only role cannot read them. Empty with no entity.
fn row_attributes(
    state: &EngineState,
    ctx: &SecurityContext,
    entity_id: Option<Uuid>,
    interactive: bool,
) -> (Vec<ColumnDef>, std::collections::HashSet<String>) {
    let registry = state.entities.load();
    let Some(entity) = entity_id.and_then(|id| registry.get_by_id(id)) else {
        return Default::default();
    };
    let surface = if interactive {
        attome_security::field_gate::Surface::Interactive
    } else {
        attome_security::field_gate::Surface::Bulk
    };
    let primary = entity.primary_name_attribute.as_deref();
    let names: Vec<String> = entity
        .attrs
        .iter()
        .filter(|a| {
            !a.is_sensitive
                // A formula computed when read has no column to compare.
                && a.field_type_int != FieldType::Formula.to_int()
                && matches!(
                    attome_security::field_gate::projection(
                        ctx,
                        &entity.logicalname,
                        a,
                        primary,
                        surface,
                    ),
                    attome_core::field_mask::ColumnAccess::Full
                )
        })
        .map(|a| a.logicalname.clone())
        .collect();
    let mut columns = infer_columns(&names);
    // The name first, so a search always covers it.
    columns.sort_by_key(|c| Some(c.name.as_str()) != primary);
    let multi_choice = enrich_columns_from_entity(&mut columns, entity, |target| {
        registry.get_by_id(target).map(|m| m.logicalname.clone())
    });
    (columns, multi_choice)
}

/// Whether `word` is an identifier `sql` names. Pure.
fn names_identifier(sql: &str, word: &str) -> bool {
    sql.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .any(|token| token.eq_ignore_ascii_case(word))
}

/// Whether a query over `entity` must run on the runtime pool, because the
/// read-only role would refuse it or answer it wrongly: it names a sensitive
/// field, which that role is not granted (the audit list's `user_email`), or
/// it reads archived rows, which that role's row policy hides (every
/// "Inactive" list was empty). The field gate and the record scope decide
/// what the caller sees either way.
///
/// `generated` SQL is the engine's own; a stored text is judged by
/// [`own_list_needs_runtime`]. Pure.
fn needs_runtime_pool(entity: &attome_core::EntityMeta, sql: &str, generated: bool) -> bool {
    let mut sensitive = entity
        .attrs
        .iter()
        .filter(|a| a.is_sensitive)
        .map(|a| a.logicalname.as_str());
    if generated {
        return sensitive.any(|field| names_identifier(sql, field));
    }
    own_list_needs_runtime(&entity.logicalname, sensitive, sql)
}

/// Whether the stored text `sql` is a [`plain_list`] of `table` that the
/// read-only role would refuse (it names one of the `sensitive` fields) or
/// answer wrongly (it reads archived rows). Every other stored text keeps that
/// role as its boundary. Publishing asks the same question
/// (`query_admin::planning_pool`), so what is accepted there also runs. Pure.
pub(crate) fn own_list_needs_runtime<'a>(
    table: &str,
    mut sensitive: impl Iterator<Item = &'a str>,
    sql: &str,
) -> bool {
    let archived = sql
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
        .contains("is_active = false");
    (archived || sensitive.any(|field| names_identifier(sql, field))) && plain_list(table, sql)
}

/// Whether `sql` lists columns of `table` and does nothing else: `SELECT a, b
/// FROM table`, with or without a `WHERE` and an `ORDER BY`. Such a text
/// reaches no further than that table, and every column comes out under the
/// name the field gate knows it by:
///
/// - no parenthesis, so no function and no subquery (`now()` alone is let
///   through: "due in the next 30 days");
/// - no alias and no expression among the columns;
/// - the table is named once, after `FROM`: as a column it would be the whole
///   row, with every field in it;
/// - no credential column anywhere, nor a name spelled in escapes (`U&"…"`).
///
/// Pure.
fn plain_list(table: &str, sql: &str) -> bool {
    let text = sql
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace("now()", "now")
        .replace("NOW()", "now");
    if text.contains(['(', ';', '&']) || text.contains("--") || text.contains("/*") {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    if !lower.starts_with("select ") {
        return false;
    }
    let Some(from) = lower.find(" from ") else {
        return false;
    };
    let columns = text.get("select ".len()..from).unwrap_or_default();
    let source = text.get(from + " from ".len()..).unwrap_or_default();
    let (named, rest) = source.split_once(' ').unwrap_or((source, ""));
    let next = rest.split(' ').next().unwrap_or_default();
    unquoted(named) == Some(table)
        && ["", "where", "order"]
            .iter()
            .any(|word| next.eq_ignore_ascii_case(word))
        && columns
            .split(',')
            .all(|column| unquoted(column.trim()).is_some())
        && !names_identifier(columns, table)
        && ![
            table,
            "select",
            "table",
            "join",
            "union",
            "intersect",
            "except",
        ]
        .iter()
        .any(|word| names_identifier(rest, word))
        && !attome_core::credential_columns::CREDENTIAL_ENTITY_EXCLUDED_COLUMNS
            .iter()
            .flat_map(|(_, columns)| columns.iter())
            .any(|column| names_identifier(sql, column))
}

/// The plain name `name` spells, with or without its pair of quotes; `None`
/// for anything else. Pure.
fn unquoted(name: &str) -> Option<&str> {
    let bare = name
        .strip_prefix('"')
        .and_then(|n| n.strip_suffix('"'))
        .unwrap_or(name);
    (!bare.is_empty() && bare.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
        .then_some(bare)
}

/// V2-D1808: the columns of the filtered row (alias `t`) that `fragments`
/// name, as `t.col` or `t."col"`; the share and parent subqueries use other
/// aliases (`s`, `d`, `rls_parent`), so only the row's own columns are found.
fn row_columns_named(fragments: &[String]) -> std::collections::BTreeSet<String> {
    let mut names = std::collections::BTreeSet::new();
    for sql in fragments {
        let bytes = sql.as_bytes();
        let ident = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        let mut i = 0;
        while i + 2 <= bytes.len() {
            let starts = bytes[i] == b't'
                && bytes[i + 1] == b'.'
                && (i == 0
                    || !(ident(bytes[i - 1]) || bytes[i - 1] == b'.' || bytes[i - 1] == b'"'));
            if !starts {
                i += 1;
                continue;
            }
            let mut j = i + 2;
            let name = if bytes.get(j) == Some(&b'"') {
                j += 1;
                let start = j;
                while j < bytes.len() && bytes[j] != b'"' {
                    j += 1;
                }
                let name = &sql[start..j];
                j += 1;
                name
            } else {
                let start = j;
                while j < bytes.len() && ident(bytes[j]) {
                    j += 1;
                }
                &sql[start..j]
            };
            if !name.is_empty() {
                names.insert(name.to_owned());
            }
            i = j.max(i + 1);
        }
    }
    names
}

/// D-521 — one immutable published version of a stored query.
struct PinnedVersion {
    id: Uuid,
    sql_query: String,
    relations: Vec<String>,
    cost_estimate: f64,
}

/// Loads `version_id`, refusing a version that belongs to a different query.
/// The query itself was already resolved (and required to be active) by
/// [`lookup`], so a deactivated query never reaches this and its pinned SQL
/// never runs.
async fn load_pinned_version(
    db: &DbPool,
    query_id: Uuid,
    version_id: Uuid,
) -> Result<PinnedVersion, AppError> {
    let row: Option<(Uuid, String, Vec<String>, f64)> = sqlx::query_as(attome_db::tagged_sql!(
        "query.execute",
        "SELECT id, sql_query, relations, cost_estimate FROM sql_query_version \
         WHERE id = $1 AND query_id = $2"
    ))
    .bind(version_id)
    .bind(query_id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let (id, sql_query, relations, cost_estimate) = row.ok_or_else(|| {
        AppError::Validation("query_version_id does not belong to this query".into())
    })?;
    Ok(PinnedVersion {
        id,
        sql_query,
        relations,
        cost_estimate,
    })
}

/// P-stored-query-containment Phase 3 (D-146). A single-entity query can have
/// the shared record predicate spliced into its generated outer SQL because
/// the outer wrapper's own output happens to expose that entity's `id`/
/// `organization_ref` columns directly (see the single-entity branch below).
/// Arbitrary admin-authored multi-entity SQL has no such implicit column —
/// parsing it into a real SQL AST to find one for every relation, in every
/// join shape, was considered and rejected as its own XL effort (see D-146).
///
/// Instead, this generalizes the exact same "filter the outer wrapper"
/// mechanism using an **admin-declared** column instead of an implicit one:
/// `sql_query_entity_mapping` records, per relation the admin has opted
/// to row-filter, which output column carries that relation's row id. For a
/// relation with a declared mapping, this splices one
/// `attome_security::rls_predicate_by_column` fragment per mapping (more than
/// one for a self-join) into `conds`/`params` — the exact same convention the
/// single-entity branch below already uses. For a relation with **no**
/// mapping, the original all-or-nothing gate still applies: a non-admin must
/// hold read privilege on every relation *and* every unmapped relation must
/// resolve to Global scope, or the whole query is rejected. This is strictly
/// additive over the prior behavior — an unmapped relation is exactly as
/// restrictive as before this plan; a mapped one gets real per-record
/// filtering instead of an outright block.
async fn apply_multi_entity_record_scope(
    state: &EngineState,
    ctx: &SecurityContext,
    query_id: Uuid,
    pinned: Option<(Uuid, &[String])>,
    conds: &mut Vec<String>,
    params: &mut Vec<String>,
) -> Result<(), AppError> {
    if ctx.is_admin {
        return Ok(());
    }

    // D-521: a pinned execution is scoped by the relation inventory of the
    // version whose SQL actually runs, never the latest one.
    let version: Option<(Uuid, Vec<String>)> = match pinned {
        Some((version_id, relations)) => Some((version_id, relations.to_vec())),
        None => sqlx::query_as(attome_db::tagged_sql!(
            "query.execute",
            "SELECT id, relations FROM sql_query_version \
             WHERE query_id = $1 ORDER BY id DESC LIMIT 1"
        ))
        .bind(query_id)
        .fetch_optional(&state.base.db)
        .await
        .map_err(AppError::internal)?,
    };
    // Queries created before the publish/version containment path have no
    // authoritative relation inventory. They must be re-published by an
    // administrator before a non-admin can execute them.
    let Some((version_id, relations)) = version else {
        return Err(AppError::Forbidden);
    };

    if relations.is_empty() {
        // A published literal/constant-only query reads no entity rows, so
        // record-level scope cannot be bypassed.
        return Ok(());
    }

    let entities: Vec<(Uuid, String)> = sqlx::query_as(attome_db::tagged_sql!(
        "query.execute",
        "SELECT id, logicalname FROM entity_info \
         WHERE (is_active IS NULL OR is_active = true) AND logicalname = ANY($1)"
    ))
    .bind(&relations)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if entities.len() != relations.len() {
        // The relation list is emitted by the readonly publish-time lint;
        // a missing/deactivated entity is never a reason to fall back to
        // executing unscoped SQL.
        return Err(AppError::Forbidden);
    }

    let mappings: Vec<(Uuid, String)> = sqlx::query_as(attome_db::tagged_sql!(
        "query.execute",
        "SELECT entity_ref, id_column FROM sql_query_entity_mapping \
         WHERE query_version_id = $1"
    ))
    .bind(version_id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    // C-13: one query for every relation's read-access depth instead of one
    // per relation — `resolve_all_entity_access_levels` already exists for
    // exactly this (D-140's polymorphic-audit follow-up uses it the same
    // way below), it just wasn't reused here yet. An entity absent from the
    // map means no matching grant (direct or role) was found for it — same
    // fail-safe default `resolve_entity_access_level` itself returns in that
    // case (`AccessLevel::None`), not an error; `ctx.require` above already
    // rejects a caller with no privilege at all, so this only ever narrows
    // an already-permitted caller's depth, never widens it.
    let access_by_entity = attome_security::resolve_all_entity_access_levels(
        &state.base.db,
        ctx.user_id,
        attome_security::RecordAction::Read,
    )
    .await?;

    for (entity_id, logicalname) in entities {
        ctx.require(&logicalname, "read")?;
        let access_level = access_by_entity
            .get(&logicalname)
            .map(|(_, level)| *level)
            .unwrap_or(AccessLevel::None);
        // D-369: a grant condition on `{entity}.read` narrows at every
        // level, Global included: each mapped id column must name a record
        // the condition admits.
        let condition_key = format!("{logicalname}.read");
        let condition_attrs = ctx.condition_grants.contains_key(&condition_key).then(|| {
            state
                .entities
                .load()
                .get_by_id(entity_id)
                .map(|meta| meta.attrs.clone())
                .unwrap_or_default()
        });
        if access_level == AccessLevel::Global && condition_attrs.is_none() {
            continue;
        }

        // Audit-family carve-out — still fail-closed here, unlike the
        // single-entity branch below (which now applies a real per-row
        // predicate, `attome_security::polymorphic_audit_predicate`, D-140's
        // follow-up). That fix leans on the row's own `entity_name`/
        // `record_id` columns (or, for `audit_detail`, a correlated
        // subquery to `audit_header` via `audit_ref`) being reachable
        // by a fixed expression relative to table alias `t` — true for a
        // bare `FROM {table} t` single-entity list, not true here: this
        // branch scopes an *admin-authored* custom/multi-entity query
        // wrapped as `FROM ({base_sql}) AS t`, whose output columns are
        // whatever the admin's SQL happens to select, named however the
        // admin named them. `sql_query_entity_mapping` (this
        // function's `mappings`) only declares an `id_column` per relation
        // today — extending it to also declare which output column(s)
        // carry a mapped entity's polymorphic `entity_name`/`record_id`
        // (when the relation is one of the three audit entities) is real,
        // separate follow-up work, not a copy-paste of the single-entity
        // fix.
        // U1 (basic-units plan B-R1): a polymorphic child (note, communication,
        // tag, follow) needs the same referenced-record predicate, and for the
        // same reason cannot get it here — refused like the audit family.
        if crate::entity_crud::POLYMORPHIC_AUDIT_ENTITIES.contains(&logicalname.as_str())
            || crate::entity_crud::POLYMORPHIC_CHILD_ENTITIES.contains(&logicalname.as_str())
        {
            return Err(AppError::Forbidden);
        }

        let id_columns: Vec<&str> = mappings
            .iter()
            .filter(|(entity_ref, _)| *entity_ref == entity_id)
            .map(|(_, id_column)| id_column.as_str())
            .collect();
        if id_columns.is_empty() {
            // No admin-declared mapping for this relation — the original
            // fail-closed gate, now scoped to just this relation instead of
            // the whole query.
            return Err(AppError::Forbidden);
        }
        for id_column in id_columns {
            if let Some(pred) = attome_security::rls_predicate_by_column(
                ctx,
                entity_id,
                "t",
                id_column,
                access_level,
                attome_security::RecordAction::Read.share_capability(),
                params.len() + 1,
            ) {
                conds.push(pred.sql.trim_start_matches("AND ").to_owned());
                params.extend(pred.binds.to_text_params());
            }
            if let Some(attrs) = &condition_attrs
                && let Some(condition) = attome_security::conditions::condition_predicate(
                    ctx,
                    &condition_key,
                    attrs,
                    "c",
                    params.len() + 1,
                )
            {
                conds.push(format!(
                    "t.{id_column} IN (SELECT c.id FROM {} c WHERE {})",
                    quote_ident(&logicalname),
                    condition.sql
                ));
                params.extend(condition.binds);
            }
        }
    }
    Ok(())
}

// ── Column building ───────────────────────────────────────────────────────────

#[derive(Serialize, Clone, ToSchema)]
pub struct ColumnDef {
    pub name: String,
    pub display_name: String,
    pub data_type: String,
    pub is_visible: bool,
    pub is_sortable: bool,
    pub is_searchable: bool,
    pub is_clickable: bool,
    pub route_template: String,
    /// Logical name of the entity a `data_type: "lookup"` column points to —
    /// `None` for every other column. Metadata-derived (never from
    /// `table_definition`), set alongside `data_type` in the enrichment loop
    /// below. The frontend turns this into a route
    /// (`logicalToUrlPath`) to make an unconfigured lookup cell clickable by
    /// default — a plain logical name, not a route, so this crate stays free
    /// of Angular's routing scheme.
    pub lookup_target_entity: Option<String>,
    /// Per-value color/icon presentation hints for a `data_type: "choice"`
    /// column — the raw `choice_styles` map from `attome_field::ChoiceOptions`,
    /// keyed by choice value. `None` for every other column, and for a
    /// choice column with no configured styles. Metadata-derived, set
    /// alongside `data_type` in the enrichment loop below.
    pub choice_styles: Option<Value>,
}

impl std::fmt::Debug for ColumnDef {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ColumnDef").finish_non_exhaustive()
    }
}

fn build_columns(td: Option<&Value>, sql_cols: &[String]) -> Vec<ColumnDef> {
    let arr_opt = td.and_then(|v| {
        v.as_array()
            .or_else(|| v.get("columns").and_then(|c| c.as_array()))
    });

    let Some(arr) = arr_opt else {
        return infer_columns(sql_cols);
    };

    let mut cols: Vec<ColumnDef> = arr
        .iter()
        .filter_map(|c| {
            let name = c
                .get("name")
                .or_else(|| c.get("logicalName"))
                .and_then(|v| v.as_str())?;
            Some(ColumnDef {
                name: name.to_owned(),
                display_name: c
                    .get("display_name")
                    .or_else(|| c.get("displayName"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(name)
                    .to_owned(),
                data_type: c
                    .get("data_type")
                    .or_else(|| c.get("dataType"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("text")
                    .to_owned(),
                is_visible: c
                    .get("is_visible")
                    .or_else(|| c.get("isVisible"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true),
                is_sortable: c
                    .get("is_sortable")
                    .or_else(|| c.get("isSortable"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true),
                is_searchable: c
                    .get("is_searchable")
                    .or_else(|| c.get("isSearchable"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                is_clickable: c
                    .get("is_clickable")
                    .or_else(|| c.get("isClickable"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                route_template: c
                    .get("route_template")
                    .or_else(|| c.get("routeTemplate"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
                lookup_target_entity: None,
                choice_styles: None,
            })
        })
        .collect();

    // Append any SQL output columns not present in table_definition
    let defined: std::collections::HashSet<String> = cols.iter().map(|c| c.name.clone()).collect();
    for col in sql_cols {
        if col == "id" || defined.contains(col) {
            continue;
        }
        cols.push(ColumnDef {
            name: col.clone(),
            display_name: col.replace('_', " "),
            data_type: "text".to_owned(),
            is_visible: true,
            is_sortable: true,
            is_searchable: false,
            is_clickable: false,
            route_template: String::new(),
            lookup_target_entity: None,
            choice_styles: None,
        });
    }

    cols
}

fn infer_columns(sql_cols: &[String]) -> Vec<ColumnDef> {
    sql_cols
        .iter()
        .filter(|c| c.as_str() != "id")
        .map(|c| ColumnDef {
            name: c.clone(),
            display_name: c.replace('_', " "),
            data_type: "text".to_owned(),
            is_visible: true,
            is_sortable: true,
            is_searchable: false,
            is_clickable: false,
            route_template: String::new(),
            lookup_target_entity: None,
            choice_styles: None,
        })
        .collect()
}

/// The type of what a query works out itself (a sum, a count, a yes or no).
/// Such a column belongs to no attribute, so it stays `"text"` until somebody
/// declares it in the table definition, and a list would neither align it nor
/// a chart find it. The rows know: PostgreSQL writes a number as a JSON number
/// and a boolean as a JSON boolean, never a text as either. A column without a
/// value in these rows stays as it is.
fn type_columns_from_rows(columns: &mut [ColumnDef], records: &[Value]) {
    for column in columns.iter_mut().filter(|c| c.data_type == "text") {
        let values: Vec<&Value> = records
            .iter()
            .filter_map(|record| record.get(&column.name))
            .filter(|value| !value.is_null())
            .collect();
        if values.is_empty() {
            continue;
        }
        if values.iter().all(|value| value.is_number()) {
            "number".clone_into(&mut column.data_type);
        } else if values.iter().all(|value| value.is_boolean()) {
            "bool".clone_into(&mut column.data_type);
        }
    }
}

/// `data_type` for a physical system column, which
/// [`enrich_columns_from_entity`] cannot learn from `entity.attrs` — the
/// system columns are provisioned by `attome_metadata::provision::table`'s
/// `CREATE TABLE` (D-005) and deliberately carry no `attribute_info`
/// row of their own.
///
/// Without this the enrichment loop left every one of them at
/// `build_columns`' `"text"` default, and `parameter_cast` then emitted
/// `"owner_ref" = $1::text` against a `UUID` column — PostgreSQL answers
/// `operator does not exist: uuid = text` (SQLSTATE 42883) and the whole grid
/// 500s. Same breakage for `created_at`/`modified_at` (`timestamptz > text`),
/// `is_active` (`boolean = text`), and `row_version`/`owner_type`
/// (`bigint`/`smallint` vs `text`), so the map covers all of
/// `ALL_SYSTEM_COLS`, not just the UUID ones.
///
/// The UUID columns map to `"uuid"` rather than `"lookup"`: both cast
/// identically (`parameter_cast`), but `"lookup"` additionally promises the
/// client a resolvable `lookup_target_entity` and a display-name join, which
/// these denormalized pointers do not have.
fn system_column_data_type(name: &str) -> Option<&'static str> {
    match name {
        "id" | "created_by" | "modified_by" | "organization_ref" | "owner_ref" => Some("uuid"),
        "created_at" | "modified_at" => Some("date"),
        "is_active" => Some("bool"),
        "row_version" | "owner_type" => Some("number"),
        _ => None,
    }
}

/// Applies metadata-derived `data_type`/`lookup_target_entity`/multi-choice
/// enrichment to a columns list. Pulled out into its own function because it
/// used to run only over `validation_columns` (internal filter/search
/// type-casting) and never over the `columns` actually returned to the
/// caller — a default seeded query (no admin `table_definition`) therefore
/// always reported `data_type: "text"` for every column, lookups included,
/// to the client. Both passes now call this. `resolve_target_logicalname` is
/// a closure rather than a registry reference so this function doesn't need
/// to know the arc-swap guard's concrete type.
fn enrich_columns_from_entity(
    columns: &mut [ColumnDef],
    entity: &attome_core::EntityMeta,
    resolve_target_logicalname: impl Fn(Uuid) -> Option<String>,
) -> std::collections::HashSet<String> {
    let mut multi_choice_fields = std::collections::HashSet::new();
    for column in columns.iter_mut() {
        let Some(attr) = entity
            .attrs
            .iter()
            .find(|attr| attr.logicalname == column.name)
        else {
            // Not an attribute — but it may still be a system column whose
            // physical type we know statically. An attribute always wins:
            // an entity that declares its own `is_active`/`owner_ref`
            // attribute keeps the metadata-derived type.
            if let Some(data_type) = system_column_data_type(&column.name) {
                column.data_type = data_type.to_owned();
                column.lookup_target_entity = None;
            }
            continue;
        };
        // C-16 / U9 checklist item 5: this was a second hand-copied
        // int -> string map; it is `FieldType`'s own codec now. The
        // *presentation* type: a formula column reads as its result type
        // (`number`, `date`, ...), while `rich_text`/`image` keep their own
        // name so the grid can render them (`parameter_cast` maps both to
        // `text` for filtering and search).
        column.data_type = attr.presentation_type().as_str().to_owned();
        column.lookup_target_entity = if attr.field_type_int == 11 {
            attr.lookup_entity_ref.and_then(&resolve_target_logicalname)
        } else {
            None
        };
        column.choice_styles = if matches!(attr.field_type_int, 7 | 8) {
            attr.options
                .as_ref()
                .and_then(|options| options.get("choice_styles"))
                .cloned()
        } else {
            None
        };
        if matches!(attr.field_type_int, 7 | 8)
            && attr
                .options
                .as_ref()
                .and_then(|options| options.get("multi"))
                .and_then(Value::as_bool)
                .unwrap_or(false)
        {
            multi_choice_fields.insert(column.name.clone());
        }
    }
    multi_choice_fields
}

/// Grid/list counterpart of `entity_crud::response::resolve_lookup_meta`
/// (D-077): that function batches by distinct target entity for *one* row's
/// several lookup fields; this one batches by distinct target entity across
/// an entire *page* of rows — one `WHERE id = ANY($1)` per (field, target)
/// pair covering every row on the page, never one query per row. Merges a
/// `__lookups: {field: {exists, is_active, name}}` object into each row that
/// carries at least one populated lookup field, mirroring the single-record
/// wire shape rather than overwriting `data`'s stored UUID — D-077 made that
/// raw-UUID-in-`data` contract deliberate, and this stays additive to it.
///
/// Only called when `qrow.entity_logical_name` is `Some` — the same D-133
/// boundary this file already draws for RLS scoping ("no single attribute
/// set to resolve lookup targets against" for a multi-entity/custom query).
/// M01-core C-05: resolution goes through
/// `entity_crud::resolve_visible`, which splices the target entity's own
/// `rls_predicate` in, so a target row this caller can't read is excluded
/// from the map — rendered `{exists: false, is_active: false, name: null}`
/// below, the same as a target that doesn't exist. Best-effort like its
/// single-record sibling (`entity_crud::response::resolve_lookup_meta`): a
/// target query failure is logged and that target's fields are simply left
/// as the raw UUID (no `__lookups` entry at all for that field).
#[expect(
    clippy::expect_used,
    reason = "__lookups is inserted as a JSON object just above"
)]
async fn attach_lookup_display_names(
    state: &EngineState,
    ctx: &SecurityContext,
    entity_id: Uuid,
    records: &mut [Value],
) {
    if records.is_empty() {
        return;
    }
    let lookup_attrs: Vec<(String, Uuid)> = {
        let registry = state.entities.load();
        let Some(meta) = registry.get_by_id(entity_id) else {
            return;
        };
        meta.attrs
            .iter()
            .filter(|a| a.field_type_int == 11)
            .filter_map(|a| {
                a.lookup_entity_ref
                    .map(|target| (a.logicalname.clone(), target))
            })
            .collect()
    };

    for (field, target_id) in lookup_attrs {
        let ids: Vec<Uuid> = records
            .iter()
            .filter_map(|r| {
                r.get(&field)
                    .and_then(Value::as_str)
                    .and_then(|s| Uuid::parse_str(s).ok())
            })
            .collect();
        if ids.is_empty() {
            continue;
        }

        let found = crate::entity_crud::resolve_visible(state, ctx, target_id, &ids).await;

        for record in records.iter_mut() {
            let Some(id) = record
                .get(&field)
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok())
            else {
                continue;
            };
            let (exists, is_active, name) = match found.get(&id) {
                Some(r) => (r.exists, r.is_active, r.name.clone()),
                None => (false, false, None),
            };
            if let Some(obj) = record.as_object_mut() {
                obj.entry("__lookups")
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
                    .expect("__lookups is always inserted as a JSON object literal above")
                    .insert(
                        field.clone(),
                        json!({ "exists": exists, "is_active": is_active, "name": name }),
                    );
            }
        }
    }
}

/// A13-T1: resolves the related columns a view declares and a `select`
/// names, fills their values on `records` and describes them in `columns`.
/// A requested path the caller may not follow is the caller's error, as an
/// unknown attribute is; a view's own related column the caller may not
/// follow is left out of the answer.
async fn attach_related_columns(
    state: &EngineState,
    ctx: &SecurityContext,
    entity_id: Uuid,
    select: Option<&[String]>,
    columns: &mut Vec<ColumnDef>,
    records: &mut [Value],
) -> Result<(), AppError> {
    use crate::related_columns::{self, RelatedColumn};
    let mut paths: Vec<String> = columns
        .iter()
        .filter(|c| related_columns::is_path(&c.name))
        .map(|c| c.name.clone())
        .collect();
    for name in select.unwrap_or_default() {
        if related_columns::is_path(name) && !paths.contains(name) {
            paths.push(name.clone());
        }
    }
    if paths.is_empty() {
        return Ok(());
    }
    let mut related: Vec<RelatedColumn> = Vec::with_capacity(paths.len());
    for path in &paths {
        match related_columns::resolve(state, ctx, entity_id, path) {
            Ok(column) => related.push(column),
            Err(e) if select.is_some_and(|names| names.contains(path)) => return Err(e),
            Err(_) => {}
        }
    }
    related_columns::fill(state, ctx, &related, records).await?;
    columns
        .retain(|c| !related_columns::is_path(&c.name) || related.iter().any(|r| r.path == c.name));
    for r in &related {
        if let Some(column) = columns.iter_mut().find(|c| c.name == r.path) {
            column.data_type.clone_from(&r.data_type);
            column.is_sortable = false;
            column.is_searchable = false;
            column
                .lookup_target_entity
                .clone_from(&r.lookup_target_entity);
        } else {
            columns.push(ColumnDef {
                name: r.path.clone(),
                display_name: r.path.clone(),
                data_type: r.data_type.clone(),
                is_visible: true,
                is_sortable: false,
                is_searchable: false,
                is_clickable: false,
                route_template: String::new(),
                lookup_target_entity: r.lookup_target_entity.clone(),
                choice_styles: None,
            });
        }
    }
    Ok(())
}

/// Declared `logicalName`s from `table_definition` — used as the identifier
/// whitelist for filters/search/order_by *before* the main query runs, so a
/// single query can do column-discovery, filtering, and counting together
/// (P1.11b). `table_definition` is admin-authored metadata (guidelines §4:
/// identifiers only from validated metadata), not a live sample of the SQL
/// output — a declared column that isn't actually present in `base_sql`'s
/// output will surface as a SQL error if search/filter/order_by touches it,
/// rather than being silently skipped the way a live-sample check would.
/// Returns `None` when `table_definition` is absent/unparseable/empty.
pub(crate) fn table_definition_names(td: &Value) -> Option<Vec<String>> {
    let arr = td
        .as_array()
        .or_else(|| td.get("columns").and_then(|c| c.as_array()))?;

    let names: Vec<String> = arr
        .iter()
        .filter_map(|c| {
            c.get("name")
                .or_else(|| c.get("logicalName"))
                .and_then(|v| v.as_str())
                .map(str::to_owned)
        })
        .collect();

    if names.is_empty() { None } else { Some(names) }
}

/// [`FilterSchema`] over this endpoint's own `ColumnDef`/
/// The output columns of the stored query `base_sql` (validated metadata,
/// never request data), as PostgreSQL describes a zero-row wrapper of it.
/// Works on an entity with no records.
async fn output_columns(
    conn: &mut sqlx::PgConnection,
    base_sql: &str,
) -> Result<Vec<String>, AppError> {
    describe_columns(conn, base_sql)
        .await
        .map_err(AppError::internal)
}

/// [`output_columns`] with the database's own error.
pub(crate) async fn describe_columns(
    conn: &mut sqlx::PgConnection,
    base_sql: &str,
) -> Result<Vec<String>, sqlx::Error> {
    let discovery_sql = format!("SELECT * FROM ({base_sql}) AS t LIMIT 0");
    Ok(conn
        .describe(&discovery_sql)
        .await?
        .columns()
        .iter()
        .map(|column| column.name().to_owned())
        .collect())
}

/// `table_definition`-derived whitelist — C-15 (M01 §7): the filter -> WHERE
/// fragment itself is the shared `attome_core::filter::compile` writer
/// now; only this whitelist stays entangled with this file's own
/// column-resolution machinery (this module's original filter-grammar doc
/// comment, now on `attome_core::filter` itself).
struct QueryExecFilterSchema<'a> {
    columns: &'a [ColumnDef],
    multi_choice: &'a std::collections::HashSet<String>,
    /// A17-T2: the tree each lookup column points into, when its target has
    /// exactly one self-referencing lookup.
    hierarchies: std::collections::HashMap<String, attome_core::filter::Hierarchy>,
    /// B4-T4: the base entity and caller, for `tagged`.
    tag_scope: Option<attome_core::filter::TagScope>,
    /// Q19-T1: the base entity's deterministic attributes.
    blind: Option<BlindColumns<'a>>,
}

/// What equality on an encrypted attribute compares through.
struct BlindColumns<'a> {
    ring: &'a attome_config::KeyRing,
    table: String,
    columns: std::collections::HashSet<String>,
}

/// Q19-T1: the deterministic attributes of a single-entity result.
fn blind_columns<'a>(state: &'a EngineState, entity: Option<Uuid>) -> Option<BlindColumns<'a>> {
    let registry = state.entities.load();
    let meta = registry.get_by_id(entity?)?;
    let columns: std::collections::HashSet<String> = meta
        .attrs
        .iter()
        .filter(|a| {
            crate::attr_crypto::mode_for(a)
                .is_some_and(crate::attr_crypto::AttrCryptoMode::equality_search)
        })
        .map(|a| a.logicalname.clone())
        .collect();
    (!columns.is_empty()).then(|| BlindColumns {
        ring: &state.base.config.storage.attribute_encryption_key,
        table: meta.logicalname.clone(),
        columns,
    })
}

/// A17-T2: for each lookup column, the target entity's tree, when it has one
/// self-referencing parent lookup.
fn lookup_hierarchies(
    columns: &[ColumnDef],
    registry: &attome_core::EntityMetaRegistry,
) -> std::collections::HashMap<String, attome_core::filter::Hierarchy> {
    let mut out = std::collections::HashMap::new();
    for column in columns {
        let Some(target) = column.lookup_target_entity.as_deref() else {
            continue;
        };
        let Some(meta) = registry.get(target) else {
            continue;
        };
        let mut parents = meta
            .attrs
            .iter()
            .filter(|a| a.field_type_int == 11 && a.lookup_entity_ref == Some(meta.entity_id));
        if let (Some(parent), None) = (parents.next(), parents.next()) {
            out.insert(
                column.name.clone(),
                attome_core::filter::Hierarchy {
                    table: meta.logicalname.clone(),
                    parent: parent.logicalname.clone(),
                },
            );
        }
    }
    out
}

/// The system columns every entity table has, typed for a filter compiled
/// against the record's own row.
struct SystemColumns;

impl FilterSchema for SystemColumns {
    fn cast(&self, field: &str) -> Result<&'static str, FieldCastError> {
        let data_type = system_column_data_type(field).ok_or(FieldCastError::Unknown)?;
        parameter_cast(data_type).ok_or(FieldCastError::UnsupportedType)
    }
}

impl FilterSchema for QueryExecFilterSchema<'_> {
    fn cast(&self, field: &str) -> Result<&'static str, FieldCastError> {
        let column = self
            .columns
            .iter()
            .find(|column| column.name == field)
            .ok_or(FieldCastError::Unknown)?;
        parameter_cast(&column.data_type).ok_or(FieldCastError::UnsupportedType)
    }

    fn is_multi_choice(&self, field: &str) -> bool {
        self.multi_choice.contains(field)
    }

    fn hierarchy(&self, field: &str) -> Option<attome_core::filter::Hierarchy> {
        self.hierarchies.get(field).cloned()
    }

    fn tag_scope(&self) -> Option<attome_core::filter::TagScope> {
        self.tag_scope.clone()
    }

    fn is_geolocation(&self, field: &str) -> bool {
        self.columns
            .iter()
            .any(|column| column.name == field && column.data_type == "geolocation")
    }

    fn blind_index(
        &self,
        field: &str,
        value: &str,
    ) -> Option<Result<attome_core::filter::BlindIndex, AppError>> {
        let blind = self.blind.as_ref().filter(|b| b.columns.contains(field))?;
        Some(
            crate::attr_crypto::search_indexes(blind.ring, &blind.table, field, value).map(
                |hashes| attome_core::filter::BlindIndex {
                    table: blind.table.clone(),
                    column: crate::attr_crypto::index_column(field),
                    hashes,
                },
            ),
        )
    }
}

/// PostgreSQL `undefined_function`. Also what it raises for a missing
/// *operator* — `operator does not exist: uuid = text` is a 42883.
const SQLSTATE_UNDEFINED_FUNCTION: &str = "42883";

/// `query_canceled`: what PostgreSQL raises when `statement_timeout` fires.
const SQLSTATE_QUERY_CANCELED: &str = "57014";

/// Maps a stored-query execution failure to an `AppError`, attaching the
/// operator-facing context that a bare [`AppError::internal`] call cannot:
/// that one logs only the driver's message, so a failed grid recorded
/// `internal error: error returned from database: operator does not exist:
/// uuid = text` with nothing saying which query, entity, or filter produced
/// it. The request id in the span was the only handle, and it does not
/// survive into anything the caller can act on.
///
/// Identifiers only — never a filter *value*. The whole point of masking
/// `AppError::Internal` at the transport boundary (guidelines §7) is that
/// request data must not leak, and a log line is not exempt from that.
///
/// A 42883 means a comparison's operand types don't line up. Every cast this
/// module synthesizes for a *filter* comes from the column's declared
/// `data_type` (`parameter_cast`), so when the request carried filters that
/// is the caller's input being untypeable against the physical column — a
/// 422 naming the fields, not a masked 500 (guidelines §6: "Do not convert
/// every failure to `Internal`"). A filterless query hitting 42883 is an
/// admin-authored SQL bug instead, and stays a 500.
fn query_exec_error(
    e: sqlx::Error,
    query_id: Uuid,
    entity: Option<&str>,
    filters: &[Filter],
) -> AppError {
    let filter_fields: Vec<&str> = filters.iter().map(|f| f.field.as_str()).collect();
    let entity = entity.unwrap_or("(no single entity scope)");

    // AA4-T7: the statement time limit cancelled the query.
    if e.as_database_error()
        .and_then(|db| db.code())
        .is_some_and(|code| code.as_ref() == SQLSTATE_QUERY_CANCELED)
    {
        tracing::info!(query_id = %query_id, entity, "query/execute ran past its time limit");
        return AppError::QueryTimeout;
    }
    let operand_type_mismatch = e
        .as_database_error()
        .and_then(|db| db.code())
        .is_some_and(|code| code.as_ref() == SQLSTATE_UNDEFINED_FUNCTION);
    if operand_type_mismatch && !filter_fields.is_empty() {
        tracing::warn!(
            error = %e,
            query_id = %query_id,
            entity,
            filter_fields = ?filter_fields,
            "query/execute filter does not type against its column"
        );
        return AppError::Validation(format!(
            "this query cannot be filtered on: {}",
            filter_fields.join(", ")
        ));
    }

    // The context rides in the masked detail: `AppError::Internal`'s one
    // response-boundary `error!` logs it (BTY-5), so logging here too would
    // split one failure across two lines.
    AppError::Internal(format!(
        "query/execute failed (query_id={query_id}, entity={entity}, filter_fields={filter_fields:?}): {e}"
    ))
}

/// S1-T1: the most names one `select` takes.
const MAX_SELECT: usize = 100;

/// S1-T1: a `select` list's own shape, before any query runs.
fn check_select_shape(names: &[String]) -> Result<(), AppError> {
    if names.len() > MAX_SELECT {
        return Err(AppError::Validation(format!(
            "select takes at most {MAX_SELECT} attributes"
        )));
    }
    let mut seen = std::collections::HashSet::new();
    for name in names {
        if !seen.insert(name.as_str()) {
            return Err(AppError::Validation(format!("select names {name} twice")));
        }
    }
    Ok(())
}

/// S1-T1: the names to return, in the request's order, with `id` first
/// when the request left it out. `columns` holds only what the caller may
/// read, so a hidden attribute fails exactly like a missing one.
fn resolve_select(columns: &[ColumnDef], requested: &[String]) -> Result<Vec<String>, AppError> {
    check_select_shape(requested)?;
    let mut out = Vec::with_capacity(requested.len() + 1);
    if !requested.iter().any(|n| n == "id") {
        out.push("id".to_owned());
    }
    for name in requested {
        if !columns.iter().any(|c| &c.name == name) {
            return Err(AppError::Validation(format!("unknown attribute: {name}")));
        }
        out.push(name.clone());
    }
    Ok(out)
}

#[cfg(test)]
mod select_tests {
    use super::*;

    fn col(name: &str) -> ColumnDef {
        ColumnDef {
            name: name.to_owned(),
            display_name: name.to_owned(),
            data_type: "text".to_owned(),
            is_visible: true,
            is_sortable: true,
            is_searchable: true,
            is_clickable: false,
            route_template: String::new(),
            lookup_target_entity: None,
            choice_styles: None,
        }
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn select_keeps_order_and_adds_id() {
        let columns = vec![col("id"), col("name"), col("city")];
        assert_eq!(
            resolve_select(&columns, &names(&["city", "name"])).expect("select"),
            names(&["id", "city", "name"])
        );
        assert_eq!(
            resolve_select(&columns, &names(&["name", "id"])).expect("select"),
            names(&["name", "id"])
        );
    }

    #[test]
    fn select_rejects_unknown_and_hidden_alike() {
        // `salary` exists but the caller may not read it, so it is not in
        // the columns the caller gets.
        let columns = vec![col("id"), col("name")];
        let hidden = resolve_select(&columns, &names(&["salary"])).expect_err("hidden");
        let missing = resolve_select(&columns, &names(&["nope"])).expect_err("missing");
        assert_eq!(
            hidden.to_string().replace("salary", "X"),
            missing.to_string().replace("nope", "X")
        );
    }

    #[test]
    fn select_rejects_more_than_100_names() {
        let many: Vec<String> = (0..101).map(|i| format!("c{i}")).collect();
        assert!(check_select_shape(&many).is_err());
        assert!(check_select_shape(&names(&["a", "a"])).is_err());
        assert!(check_select_shape(&names(&["a", "b"])).is_ok());
    }
}

#[cfg(test)]
mod query_exec_error_tests {
    use super::*;

    #[test]
    fn a_masked_failure_carries_its_identifiers_in_the_logged_detail() {
        let id = Uuid::nil();
        match query_exec_error(sqlx::Error::RowNotFound, id, Some("account"), &[]) {
            AppError::Internal(detail) => {
                assert!(detail.contains(&id.to_string()), "{detail}");
                assert!(detail.contains("entity=account"), "{detail}");
            }
            other => panic!("expected Internal, got {other:?}"),
        }
    }
}

// ── Response ──────────────────────────────────────────────────────────────────

#[derive(Serialize, ToSchema)]
pub struct ExecMeta {
    query_id: Uuid,
    /// Presentation view used for this execution. Raw query executions have no view.
    view_id: Option<Uuid>,
    record_no: Option<String>,
    /// Logical name resolved from the query's entity UUID link. Clients use
    /// this to derive generic list/form routes without hardcoded entity URLs.
    entity_logical_name: Option<String>,
    /// The caller may open the admin query editor for this exact query.
    /// Query mutations are currently system.admin-only, so derive this from
    /// the same authoritative SecurityContext that authorized execution.
    can_edit_query: bool,
    /// D-429's view `kind` (chart follow-up, migration 0447) — `None` when
    /// this execution has no bound view. Lets a non-admin client (e.g. the
    /// dashboard widget viewer) render `kind`-specific settings without a
    /// second, admin-gated call — see `SqlQueryRow::view_kind`'s doc comment.
    view_kind: Option<String>,
    view_metadata: Option<Value>,
}

impl std::fmt::Debug for ExecMeta {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExecMeta").finish_non_exhaustive()
    }
}

#[derive(Serialize, ToSchema)]
pub struct ExecData {
    columns: Vec<ColumnDef>,
    records: Vec<Value>,
    /// `None` in keyset/cursor mode (P1.11(g)) — `COUNT(*) OVER()` scans the
    /// full matching set regardless of OFFSET vs keyset, a cost independent
    /// of (and additional to) the O(offset) problem keyset fixes, so cursor
    /// requests skip it rather than pay for a total the typical cursor
    /// caller (export/infinite-scroll/API integration) doesn't need.
    total: Option<i64>,
    /// A13-T2: `true` when `total` is the planner's estimate rather than a
    /// count: a matching set of [`EXACT_TOTAL_LIMIT`] rows or more is not
    /// counted, as counting it would scan it all.
    total_estimated: bool,
    page: i64,
    page_size: i64,
    total_pages: Option<i64>,
    /// Present only in cursor mode: the `after_id` value the caller passes
    /// back to fetch the next page. `None` means either OFFSET mode, or
    /// cursor mode with no further rows (the page came back short).
    next_cursor: Option<Uuid>,
}

impl std::fmt::Debug for ExecData {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExecData").finish_non_exhaustive()
    }
}

#[derive(Serialize, ToSchema)]
pub struct ExecResponse {
    metadata: ExecMeta,
    data: ExecData,
}

impl ExecResponse {
    /// S1-T2: the records as a cursor page (`next_cursor` the last record's
    /// id when the page was full).
    /// P7-T1: the entity the query's rows are records of, when it has one
    /// (a multi-entity or custom query has none).
    pub fn entity_logical_name(&self) -> Option<&str> {
        self.metadata.entity_logical_name.as_deref()
    }

    /// P7-T1: the executed view's metadata (a chart's grouping), when any.
    pub fn view_metadata(&self) -> Option<&Value> {
        self.metadata.view_metadata.as_ref()
    }

    /// P7-T1: the total, and whether it is the planner's estimate.
    pub fn total(&self) -> (Option<i64>, bool) {
        (self.data.total, self.data.total_estimated)
    }

    /// P7-T1: each column's name and data type.
    pub fn column_types(&self) -> Vec<(String, String)> {
        self.data
            .columns
            .iter()
            .map(|c| (c.name.clone(), c.data_type.clone()))
            .collect()
    }

    /// P7-T1: the rows and the next keyset cursor.
    pub fn into_rows(self) -> (Vec<Value>, Option<Uuid>) {
        (self.data.records, self.data.next_cursor)
    }

    pub fn into_cursor_page(self) -> attome_types::CursorPage<Value> {
        attome_types::CursorPage::new(
            self.data.records,
            self.data.next_cursor.map(|id| id.to_string()),
        )
    }
}

impl std::fmt::Debug for ExecResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExecResponse").finish_non_exhaustive()
    }
}

/// Plans `base_sql` (with its WHERE/ORDER BY applied) live and returns its
/// total cost — the pre-phase-2 per-execute behavior, kept as the
/// `query.validate_on_execute` rollback path and as the fallback for any
/// `sql_query` row with no `sql_query_version` entry.
async fn run_live_explain<'e, E>(
    executor: E,
    base_sql: &str,
    where_sql: &str,
    order_sql: &str,
    params: &[String],
) -> Result<f64, AppError>
where
    E: sqlx::PgExecutor<'e>,
{
    let explain_sql = format!(
        "EXPLAIN (FORMAT JSON) SELECT 1 FROM ({base_sql}) AS t {where_sql} {order_sql} LIMIT 1"
    );
    let explain_sql = attome_db::tag_dynamic("query.execute", &explain_sql);
    let mut explain = sqlx::query_scalar::<_, Value>(&explain_sql);
    for param in params {
        explain = explain.bind(param.clone());
    }
    let plan = explain
        .fetch_one(executor)
        .await
        .map_err(AppError::internal)?;
    plan.pointer("/0/Plan/Total Cost")
        .and_then(Value::as_f64)
        .ok_or_else(|| AppError::internal("PostgreSQL returned an invalid query plan"))
}

/// A13-T2: the size from which a total is the planner's estimate, not a count.
pub const EXACT_TOTAL_LIMIT: i64 = 100_000;

/// The planner's estimate of how many rows `base_sql` (with its WHERE)
/// matches; nothing is read.
async fn estimate_rows<'e, E>(
    executor: E,
    base_sql: &str,
    where_sql: &str,
    params: &[String],
) -> Result<i64, AppError>
where
    E: sqlx::PgExecutor<'e>,
{
    let explain_sql = format!("EXPLAIN (FORMAT JSON) SELECT 1 FROM ({base_sql}) AS t {where_sql}");
    let explain_sql = attome_db::tag_dynamic("query.execute", &explain_sql);
    let mut explain = sqlx::query_scalar::<_, Value>(&explain_sql);
    for param in params {
        explain = explain.bind(param.clone());
    }
    let plan = explain
        .fetch_one(executor)
        .await
        .map_err(AppError::internal)?;
    Ok(plan_rows(&plan))
}

/// The top plan node's row estimate in `EXPLAIN (FORMAT JSON)` output, `0`
/// when absent.
fn plan_rows(plan: &Value) -> i64 {
    plan.pointer("/0/Plan/Plan Rows")
        .and_then(Value::as_f64)
        .map_or(0, |rows| rows.round() as i64)
}

// ── Handler ───────────────────────────────────────────────────────────────────

/// P-api-contract Phase 0: like-for-like migration of the retired
/// `openapi/query-v1.json` hand file onto generated utoipa annotations — see
/// `openapi_contract_keeps_query_v1_compatibility_points` below for the
/// compatibility points this reproduces, and `Filter`'s doc comment for the
/// one disclosed fidelity gap (`op`'s `enum` constraint).
#[utoipa::path(
    post,
    path = "/api/v1/query/execute",
    tag = "query",
    request_body = ExecuteQueryRequest,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::ReadOnly,
        None,
        "executes a stored query against the read-only pool; persists nothing",
    )))),
    params(
        ("If-None-Match" = Option<String>, Header, description = "AA7-T3: the ETag of an earlier answer; 304 when nothing it depends on has changed"),
    ),
    responses(
        (status = 200, description = "A bounded query page, with its ETag when the query is over one entity. AA7-T7: with `Accept: application/msgpack` the same page as MessagePack, its rows as arrays in the order `data.fields` names", content(
            (ExecResponse = "application/json"),
            (Vec<u8> = "application/msgpack"),
        )),
        (status = 304, description = "AA7-T3: unchanged since the ETag in If-None-Match"),
        (status = 410, description = "L7-T4: the delta token is older than the change feed keeps (resync_needed)", body = attome_types::ErrorResponse),
        (status = 422, description = "Invalid filter, ordering, or pagination contract"),
    ),
)]
/// RecordScoped, not Admin: the gate in [`execute_stored_query`] is
/// per-stored-query — a query carrying a `required_privilege` is reachable by
/// any caller holding that key, and only a query with none falls back to
/// requiring admin. Typing this handler `Admin` would collapse both arms into
/// admin-only.
///
/// AA4-T9: an identical repeat of the same caller's query within five
/// seconds is answered from [`REPEATS`], unless it asks for a total or sends
/// `Cache-Control: no-cache`.
///
/// AA7-T3: a query over one entity answers with an ETag ([`query_etag`]); a
/// request whose `If-None-Match` names the current one gets `304` without
/// the query running.
async fn execute(
    State(state): State<EngineState>,
    ctx: Authorized<RecordScoped>,
    headers: axum::http::HeaderMap,
    Json(body): Json<ExecuteQueryRequest>,
) -> Result<axum::response::Response, AppError> {
    use axum::response::IntoResponse;

    // L7-T4: a delta token asks for the changes since it, not a page.
    if let Some(token) = body.delta_token.clone() {
        return Ok(Json(execute_delta(&state, &ctx, body, &token).await?).into_response());
    }

    // An ETag is an optimisation: when it cannot be computed, the query runs.
    let etag = query_etag(&state, &ctx, &body).await.ok().flatten();
    if let Some(tag) = &etag
        && if_none_match_matches(&headers, tag)
    {
        return Ok((
            axum::http::StatusCode::NOT_MODIFIED,
            [(axum::http::header::ETAG, tag.clone())],
        )
            .into_response());
    }
    let page = execute_cached(&state, &ctx, &headers, body).await?;
    let mut response = if wants_msgpack(&headers) {
        let bytes = rmp_serde::to_vec_named(&packed(page)).map_err(AppError::internal)?;
        (
            [(
                axum::http::header::CONTENT_TYPE,
                axum::http::HeaderValue::from_static(MSGPACK),
            )],
            bytes,
        )
            .into_response()
    } else {
        Json(page).into_response()
    };
    // The JSON and MessagePack answers differ, so a cache keys on Accept.
    response.headers_mut().insert(
        axum::http::header::VARY,
        axum::http::HeaderValue::from_static("Accept"),
    );
    if let Some(tag) = etag.and_then(|tag| axum::http::HeaderValue::from_str(&tag).ok()) {
        response.headers_mut().insert(axum::http::header::ETAG, tag);
    }
    Ok(response)
}

/// L7-T4: the changes since `token` among the rows `body` selects (see
/// `changes`'s module doc). The change feed says which records changed; the
/// query itself, restricted to them, says which it still holds and how it
/// shows them, under the caller's privilege, record scope and field security.
pub async fn execute_delta(
    state: &EngineState,
    ctx: &SecurityContext,
    mut body: ExecuteQueryRequest,
    token: &str,
) -> Result<crate::changes::EntityDelta, AppError> {
    let entity = match body.entity.clone() {
        Some(entity) => entity,
        None => {
            let db = state.base.readonly_query_pool(ctx.user_id).await;
            let row = lookup(db, &body).await?;
            row.entity_logical_name
                .and_then(|id| {
                    state
                        .entities
                        .load()
                        .get_by_id(id)
                        .map(|meta| meta.logicalname.clone())
                })
                .ok_or_else(|| {
                    AppError::Validation("a delta token needs a query over one entity".into())
                })?
        }
    };
    let window = crate::changes::delta_window(state, ctx, &entity, token).await?;
    if window.touched.is_empty() {
        return Ok(window.answer(Vec::new()));
    }
    body.delta_token = None;
    body.filters.push(attome_core::filter::Filter {
        field: "id".into(),
        op: "in".into(),
        value: Some(Value::Array(
            window
                .touched
                .iter()
                .map(|id| Value::String(id.to_string()))
                .collect(),
        )),
    });
    body.page = 1;
    body.page_size = i64::try_from(window.touched.len()).unwrap_or(crate::changes::DELTA_PAGE);
    body.after_id = None;
    body.seek = None;
    body.include_total = false;
    body.force_cursor = true;
    let response = execute_stored_query_with_definition(state, ctx, body, None).await?;
    Ok(window.answer(response.data.records))
}

/// AA7-T7: the MessagePack media type `query/execute` answers in when asked.
pub const MSGPACK: &str = "application/msgpack";

/// AA7-T7: whether `Accept` asks for MessagePack (and does not refuse it
/// with `q=0`). JSON stays the default for every other `Accept`.
fn wants_msgpack(headers: &axum::http::HeaderMap) -> bool {
    headers
        .get_all(axum::http::header::ACCEPT)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|range| {
            let mut parts = range.split(';').map(str::trim);
            let media = parts.next().unwrap_or_default();
            let refused = parts.any(|p| {
                p.strip_prefix("q=")
                    .and_then(|q| q.trim().parse::<f32>().ok())
                    .is_some_and(|q| q <= 0.0)
            });
            !refused
                && (media.eq_ignore_ascii_case(MSGPACK)
                    || media.eq_ignore_ascii_case("application/x-msgpack"))
        })
}

/// AA7-T7: the page with each record as an array, so attribute names travel
/// once. `data.fields` names the array positions: the columns in their
/// order, then any other key a record carries. A key a record lacks is
/// `null`. Everything else is the JSON page unchanged.
fn packed(mut page: Value) -> Value {
    let Some(data) = page.get_mut("data").and_then(Value::as_object_mut) else {
        return page;
    };
    let records = match data.remove("records") {
        Some(Value::Array(records)) => records,
        _ => Vec::new(),
    };
    let mut fields: Vec<String> = data
        .get("columns")
        .and_then(Value::as_array)
        .map(|columns| {
            columns
                .iter()
                .filter_map(|c| c.get("name").and_then(Value::as_str))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    for record in &records {
        if let Some(object) = record.as_object() {
            for key in object.keys() {
                if !fields.iter().any(|f| f == key) {
                    fields.push(key.clone());
                }
            }
        }
    }
    let rows: Vec<Value> = records
        .into_iter()
        .map(|record| {
            let mut object = match record {
                Value::Object(object) => object,
                _ => serde_json::Map::new(),
            };
            Value::Array(
                fields
                    .iter()
                    .map(|f| object.remove(f).unwrap_or(Value::Null))
                    .collect(),
            )
        })
        .collect();
    data.insert(
        "fields".to_owned(),
        Value::Array(fields.into_iter().map(Value::String).collect()),
    );
    data.insert("rows".to_owned(), Value::Array(rows));
    page
}

/// AA7-T3: whether `If-None-Match` lists `tag` (or `*`), comparing weakly.
fn if_none_match_matches(headers: &axum::http::HeaderMap, tag: &str) -> bool {
    let bare = |t: &str| t.trim().trim_start_matches("W/").to_owned();
    let want = bare(tag);
    headers
        .get_all(axum::http::header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|t| t.trim() == "*" || bare(t) == want)
}

/// AA7-T3: the ETag of `body`'s answer for `ctx`, or `None` when it has
/// none: a total was asked for, the query is not over one entity, the
/// caller would be refused (so a `304` never answers a request the query
/// itself would refuse), or the caller's rows are filtered record by record
/// (AA7-T12: a removed share or a changed owner is neither a change-feed
/// event nor a permission change, so only an admin or a caller with global
/// read on the entity gets an ETag). It hashes the request, the caller and their
/// permission set, the stored query's definition and the entity change
/// feed's newest position. The position is the whole feed's, not only this
/// entity's: an entity's stored SQL may join other tables.
pub async fn query_etag(
    state: &EngineState,
    ctx: &SecurityContext,
    body: &ExecuteQueryRequest,
) -> Result<Option<String>, AppError> {
    use sha2::{Digest, Sha256};

    if body.include_total {
        return Ok(None);
    }
    let db = state.base.readonly_query_pool(ctx.user_id).await;
    let qrow = lookup(db, body).await?;
    let Some(entity_id) = qrow.entity_logical_name else {
        return Ok(None);
    };
    let Some(entity) = state
        .entities
        .load()
        .get_by_id(entity_id)
        .map(|meta| meta.logicalname.clone())
    else {
        return Ok(None);
    };
    let gated = match &qrow.required_privilege {
        Some(key) => ctx.require_key(key),
        None => ctx.require_admin(),
    };
    if gated.is_err() || ctx.require(&entity, "read").is_err() {
        return Ok(None);
    }
    if !ctx.is_admin {
        let level = attome_security::resolve_entity_access_level(
            &state.base.db,
            ctx.user_id,
            entity_id,
            &entity,
            attome_security::RecordAction::Read,
        )
        .await?;
        if level != AccessLevel::Global {
            return Ok(None);
        }
    }
    let position: Option<i64> = sqlx::query_scalar("SELECT max(seq) FROM entity_change_event")
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let request = serde_json::to_string(body).map_err(AppError::internal)?;
    let mut hash = Sha256::new();
    for part in [
        request.as_str(),
        &ctx.user_id.to_string(),
        &ctx.permission_fingerprint(),
        &qrow.id.to_string(),
        &qrow.view_id.map(|v| v.to_string()).unwrap_or_default(),
        &qrow.sql_query,
        qrow.table_definition.as_deref().unwrap_or_default(),
        &position.unwrap_or_default().to_string(),
    ] {
        hash.update(part.as_bytes());
        hash.update([0u8]);
    }
    let hex: String = hash
        .finalize()
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(Some(format!("W/\"{hex}\"")))
}

/// [`execute`]'s run, through the AA4-T9 repeat cache.
async fn execute_cached(
    state: &EngineState,
    ctx: &SecurityContext,
    headers: &axum::http::HeaderMap,
    body: ExecuteQueryRequest,
) -> Result<Value, AppError> {
    let no_cache = headers
        .get(axum::http::header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("no-cache"));
    let user_key = ctx.user_id.to_string();
    let run = |body: ExecuteQueryRequest| async move {
        let response = execute_stored_query(state, ctx, body).await?;
        serde_json::to_value(response).map_err(AppError::internal)
    };
    let Some(cache) = REPEATS
        .as_ref()
        .filter(|_| !no_cache && !body.include_total)
    else {
        return run(body).await;
    };
    let key = match repeat_key(state, ctx, &body).await {
        Ok(key) => key,
        // The cache is a convenience: without a position, run the query.
        Err(_) => return run(body).await,
    };
    cache.get_or_load_for(&user_key, &key, run(body)).await
}

/// AA4-T9: identical repeat queries within a short window.
///
/// - Source of truth: the stored query's tables, read through
///   [`execute_stored_query`] with the caller's own access.
/// - Key: `records:query_repeat:{user_id}:{change position}:{request hash}`,
///   per user because the rows are filtered by record-level access.
/// - TTL: five seconds.
/// - Invalidation: the entity change feed's newest event id is in the key,
///   so any recorded write starts a new key; so are the caller's authz
///   epoch (bumped on every access change for them), permission
///   fingerprint and the count and newest id of the record shares that name
///   them, their teams or the people under them, so a grant, a share or a
///   revoke (none of which is a change event) is never answered from before
///   it.
/// - Failure: process-local only, never Redis; no change position means the
///   query simply runs.
/// - Cold start: empty. Bounded at 64 MiB of serialized responses.
static REPEAT_SPEC: attome_cache::spec::CacheSpec = attome_cache::spec::CacheSpec {
    name: "records:query_repeat",
    crate_name: "records",
    purpose: "query_repeat",
    source_of_truth: "the stored query's tables, read with the caller's access",
    ttl: std::time::Duration::from_secs(5),
    jitter_pct: 0,
    l1_capacity: 2_000,
    partition: attome_cache::spec::Partition::PerUser,
    sensitivity: attome_cache::spec::CacheSensitivity::LocalOnly,
    failure: attome_cache::spec::FailureMode::FallBackToSource,
    invalidation: "the change-feed position is part of the key; five-second TTL",
    cold_start: "empty",
    warm_on_start: false,
};

static REPEATS: std::sync::LazyLock<Option<attome_cache::tiered::TieredCache<Value>>> =
    std::sync::LazyLock::new(|| {
        attome_cache::tiered::TieredCache::new(&REPEAT_SPEC, None)
            .ok()
            .map(|cache| cache.with_quota(64 * 1024 * 1024))
    });

/// The change-feed position and a hash of the whole request.
async fn repeat_key(
    state: &EngineState,
    ctx: &SecurityContext,
    body: &ExecuteQueryRequest,
) -> Result<String, AppError> {
    use sha2::{Digest, Sha256};
    // uuid has an order but no max(); ids are UUIDv7, so the last is newest.
    let position: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM entity_change_event ORDER BY id DESC LIMIT 1")
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    // The shares that can reach the caller. Ids only grow (UUIDv7), so the
    // count and the newest id change whenever the set does: a share adds a
    // newer id, a revoke lowers the count.
    let mut principals = Vec::with_capacity(1 + ctx.team_ids.len());
    principals.push(ctx.user_id);
    principals.extend(ctx.team_ids.iter().copied());
    principals.extend(ctx.subordinate_user_ids.iter().copied());
    let (shares, newest_share): (i64, Option<Uuid>) = sqlx::query_as(
        "SELECT count(*), (SELECT s.id FROM record_share s WHERE s.principal_id = ANY($1) \
                            ORDER BY s.id DESC LIMIT 1) \
           FROM record_share WHERE principal_id = ANY($1)",
    )
    .bind(&principals)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let request = serde_json::to_string(body).map_err(AppError::internal)?;
    let hash: String = Sha256::digest(request.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    // The authz epoch moves on every access change for the caller (a role's
    // access level, a grant): the fingerprint alone does not see a level.
    Ok(format!(
        "{}:{}:{}:{shares}:{}:{hash}",
        position.map_or_else(|| "none".to_owned(), |p| p.to_string()),
        ctx.epoch,
        ctx.permission_fingerprint(),
        newest_share.map_or_else(|| "none".to_owned(), |p| p.to_string()),
    ))
}

/// Running a stored query, with every transport concern removed.
///
/// Extracted from the handler above so `attome-ai`'s `query.execute` reuses
/// THIS — including the per-query privilege gate, the record-level scoping,
/// the read-only pinned-aware pool, the statement timeout, and the pagination
/// contract. An action that rebuilt any of that would be a second way to run
/// admin-authored SQL, which is precisely what invariant I-9 and guidelines §4
/// exist to prevent.
///
/// The model's role at the layer above is to CHOOSE a stored query and bind
/// its parameters. It never authors SQL, and nothing here would let it: the
/// `name` selects a row from `sql_query`, and everything else is a
/// bound value.
pub async fn execute_stored_query(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    body: ExecuteQueryRequest,
) -> Result<ExecResponse, AppError> {
    execute_stored_query_with_definition(state, ctx, body, None).await
}

/// E7-T3: page size for the id-only reads below.
const ID_PAGE_SIZE: i64 = 200;

/// E7-T3: the record ids a stored query returns to `ctx`, through the very
/// same path as [`execute_stored_query`] (pinned version, privilege gate,
/// record scoping, read-only pool, statement timeout) with only the `id`
/// column selected, paged to the end or to `limit`. `restrict_to` keeps only
/// the given ids. A query without an `id` column is refused by the column
/// check that `select` already runs.
pub async fn execute_stored_query_ids(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    query_id: Uuid,
    restrict_to: Option<&[Uuid]>,
    limit: Option<i64>,
) -> Result<Vec<Uuid>, AppError> {
    let keep: Option<std::collections::HashSet<Uuid>> =
        restrict_to.map(|ids| ids.iter().copied().collect());
    let cap = usize::try_from(limit.unwrap_or(i64::MAX).max(0)).unwrap_or(usize::MAX);
    let mut out = Vec::new();
    let mut after: Option<Uuid> = None;
    let mut page = 1;
    loop {
        let mut request =
            ExecuteQueryRequest::for_published_widget(query_id, None, ID_PAGE_SIZE, Vec::new());
        request.select = Some(vec!["id".to_owned()]);
        request.after_id = after;
        request.page = page;
        let response = execute_stored_query(state, ctx, request).await?;
        let rows = response.data.records.len() as i64;
        for record in &response.data.records {
            let Some(id) = record
                .get("id")
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok())
            else {
                continue;
            };
            if keep.as_ref().is_none_or(|k| k.contains(&id)) {
                out.push(id);
                if out.len() >= cap {
                    return Ok(out);
                }
            }
        }
        match response.data.next_cursor {
            Some(cursor) => after = Some(cursor),
            None if after.is_none() && rows == ID_PAGE_SIZE => page += 1,
            None => break,
        }
    }
    Ok(out)
}

/// M12-T1: one keyset page of the record ids a view returns to `ctx`, after
/// `after`, through the same path as [`execute_stored_query`] (the view's
/// query, privilege gate, record scoping, read-only pool, statement
/// timeout) with only `id` selected. An empty page is the end.
pub async fn execute_view_ids_page(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    view_id: Uuid,
    after: Option<Uuid>,
    page_size: i64,
) -> Result<Vec<Uuid>, AppError> {
    let Some(mut request) =
        ExecuteQueryRequest::for_draft_widget(Some(view_id), None, page_size, Vec::new())
    else {
        return Ok(Vec::new());
    };
    request.select = Some(vec!["id".to_owned()]);
    request.after_id = after;
    request.force_cursor = true;
    let response = execute_stored_query(state, ctx, request).await?;
    Ok(response
        .data
        .records
        .iter()
        .filter_map(|record| record.get("id").and_then(Value::as_str))
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect())
}

/// E7-T3: how many rows the stored query returns to `ctx`: the exact count,
/// or the planner's estimate once the set is too large to count.
pub async fn estimate_stored_query_rows(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    query_id: Uuid,
) -> Result<i64, AppError> {
    let mut request = ExecuteQueryRequest::for_published_widget(query_id, None, 1, Vec::new());
    request.include_total = true;
    let response = execute_stored_query(state, ctx, request).await?;
    Ok(response.data.total.unwrap_or(0))
}

/// D-543 — the definition a published dashboard captured at publish, replacing
/// the parts of a query/view that execution would otherwise read live. Built
/// server-side from a published snapshot; never accepted from a client
/// (D-522 decision 7), which is why it is a separate argument rather than a
/// field on [`ExecuteQueryRequest`].
///
/// It overrides the executable *definition* only: the column metadata (which
/// decides the identifier whitelist and the returned columns) and the view's
/// presentation semantics. It never touches `required_privilege`, the query's
/// `is_active`, record-level scope, the pinned SQL or the cost ceiling — those
/// stay live (D-521 rule 3).
#[derive(Debug, Default, Clone)]
pub struct PublishedDefinition {
    /// The captured `table_definition`, already parsed. `None` leaves the live
    /// one in place (a format-2 snapshot, or a widget with no captured
    /// metadata).
    pub column_definition: Option<Value>,
    /// The captured view `kind`, echoed in the response metadata.
    pub view_kind: Option<String>,
    /// The captured `view_metadata`, echoed in the response metadata — this is
    /// what chart settings ride on.
    pub view_metadata: Option<Value>,
}

/// V2-D1808: a spec-only stored query (S4-T9) run for `query/execute`, so a
/// query widget, an agent or a document reads it like any stored query. The
/// same per-query privilege gate as SQL; then the QuerySpec engine
/// (`query/run`'s), which applies the caller's record scope and field
/// security before it aggregates, so a pack's KPI counts only what this
/// reader may see. The request's filters narrow the spec's own condition;
/// what a spec cannot honour (search, sort, keyset, seek, a relationship, a
/// delta, a second offset page) is a 422 rather than silently ignored.
async fn execute_saved_spec(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    db: &DbPool,
    qrow: SqlQueryRow,
    body: ExecuteQueryRequest,
    definition: Option<PublishedDefinition>,
) -> Result<ExecResponse, AppError> {
    use crate::query_spec::model::Condition;

    match &qrow.required_privilege {
        Some(key) => ctx.require_key(key)?,
        None => ctx.require_admin()?,
    }
    let unsupported = !body.search.is_empty()
        || !body.order_by.is_empty()
        || body.order_near.is_some()
        || body.after_id.is_some()
        || body.seek.is_some()
        || body.related_to.is_some()
        || body.delta_token.is_some();
    if unsupported {
        return Err(AppError::Validation(
            "this stored query is a QuerySpec: search, order_by, order_near, after_id, seek, \
             related_to and delta_token do not apply; filters do"
                .into(),
        ));
    }
    if !(1..=attome_types::MAX_PAGE_SIZE).contains(&body.page_size) {
        return Err(AppError::Validation(format!(
            "page_size must be between 1 and {}",
            attome_types::MAX_PAGE_SIZE
        )));
    }
    if body.page != 1 {
        return Err(AppError::Validation(
            "this stored query is a QuerySpec: it answers one page here; page through it with \
             POST /api/v1/query/run and query_id"
                .into(),
        ));
    }
    let (spec, params) = match body.query_version_id {
        Some(version_id) => {
            let row: Option<(Option<Value>, Option<Value>)> =
                sqlx::query_as(attome_db::tagged_sql!(
                    "query.execute",
                    "SELECT query_spec, parameters FROM sql_query_version \
                     WHERE id = $1 AND query_id = $2"
                ))
                .bind(version_id)
                .bind(qrow.id)
                .fetch_optional(db)
                .await
                .map_err(AppError::internal)?;
            let (spec, params) = row.ok_or_else(|| {
                AppError::Validation("query_version_id does not belong to this query".into())
            })?;
            let spec = spec.ok_or_else(|| {
                AppError::Validation("this version of the query has no query_spec".into())
            })?;
            let spec: crate::query_spec::QuerySpec = serde_json::from_value(spec).map_err(|e| {
                AppError::internal(format!("pinned query_spec of {}: {e}", qrow.id))
            })?;
            let params: Vec<crate::query_spec::saved::ParamDecl> = match params {
                Some(p) => serde_json::from_value(p).map_err(|e| {
                    AppError::internal(format!("pinned parameters of {}: {e}", qrow.id))
                })?,
                None => Vec::new(),
            };
            (spec, params)
        }
        None => {
            let saved = crate::query_spec::saved::load(db, qrow.id).await?;
            (saved.spec, saved.params)
        }
    };
    let mut spec = spec;
    // A run here names no values: every parameter takes its default.
    spec.params = crate::query_spec::saved::coerce(&params, &Default::default())?;
    spec.cursor = None;
    spec.explain = false;
    let aggregate =
        !(spec.aggregates.is_empty() && spec.group_by.is_empty() && spec.having.is_none());
    if !body.filters.is_empty() {
        let mut all: Vec<Condition> = spec.r#where.take().into_iter().collect();
        all.extend(body.filters.iter().map(|f| Condition::Compare {
            field: f.field.clone(),
            op: f.op.clone(),
            value: f.value.clone(),
        }));
        spec.r#where = Some(Condition::And { all });
    }
    if let Some(select) = &body.select {
        if aggregate {
            return Err(AppError::Validation(
                "select: an aggregate QuerySpec returns groups, not records".into(),
            ));
        }
        spec.select = select.clone();
    }
    if !aggregate {
        spec.page_size = Some(body.page_size);
    }
    let group_names: Vec<String> = spec.group_by.iter().map(|g| g.field.clone()).collect();
    let aggregate_names: Vec<String> = spec.aggregates.iter().map(|a| a.alias.clone()).collect();
    let select_names = spec.select.clone();
    let entity_logical_name = Some(spec.entity.clone());

    let answer = crate::query_spec::routes::execute_spec_on(
        state,
        ctx,
        spec,
        attome_security::field_gate::Surface::Interactive,
    )
    .await?;
    let (names, records, more): (Vec<String>, Vec<Value>, bool) = match answer {
        crate::query_spec::routes::RunResponse::Aggregate(result) => {
            let records = result
                .groups
                .into_iter()
                .map(|group| {
                    let mut row = group.keys;
                    row.extend(group.values);
                    Value::Object(row)
                })
                .collect();
            (
                group_names.into_iter().chain(aggregate_names).collect(),
                records,
                false,
            )
        }
        crate::query_spec::routes::RunResponse::Rows(page) => {
            let more = page.next_cursor.is_some();
            let mut names = select_names;
            if !names.iter().any(|n| n == "id") {
                names.insert(0, "id".to_owned());
            }
            (
                names,
                page.items
                    .into_iter()
                    .map(|row| Value::Object(row.0))
                    .collect(),
                more,
            )
        }
        _ => {
            return Err(AppError::internal(
                "a stored QuerySpec answered neither rows nor groups",
            ));
        }
    };
    let count = i64::try_from(records.len()).unwrap_or(i64::MAX);
    tracing::info!(
        query_id = %qrow.id,
        caller_id = %ctx.user_id,
        row_count = records.len(),
        "query/execute served a stored QuerySpec"
    );
    let mut columns = build_columns(None, &names);
    type_columns_from_rows(&mut columns, &records);
    Ok(ExecResponse {
        metadata: ExecMeta {
            query_id: qrow.id,
            view_id: qrow.view_id,
            record_no: qrow.record_no,
            entity_logical_name,
            can_edit_query: ctx.is_admin,
            view_kind: definition
                .as_ref()
                .and_then(|d| d.view_kind.clone())
                .or(qrow.view_kind),
            view_metadata: definition
                .as_ref()
                .and_then(|d| d.view_metadata.clone())
                .or(qrow.view_metadata),
        },
        data: ExecData {
            columns,
            records,
            // A page that came back full has more rows behind it, which this
            // route does not page to: no exact total then.
            total: (!more).then_some(count),
            total_estimated: false,
            page: 1,
            page_size: body.page_size,
            total_pages: (!more).then_some(1),
            next_cursor: None,
        },
    })
}

/// [`execute_stored_query`] with an optional published definition. The
/// ordering is deliberate and must not change: `lookup` resolves the query,
/// the pinned version is loaded, the per-query privilege gate and record
/// scoping run against live security, and only the definition-shaped reads are
/// replaced.
#[expect(
    clippy::expect_used,
    reason = "each expect() here guards an invariant its message states"
)]
pub async fn execute_stored_query_with_definition(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    body: ExecuteQueryRequest,
    definition: Option<PublishedDefinition>,
) -> Result<ExecResponse, AppError> {
    // P-api-consistency-hardening (a): route through the pinned-aware pool so
    // a caller who just published (query_admin.rs) or wrote through this same
    // execute path doesn't see a stale replica for either the metadata lookup
    // below or the data-fetching transaction further down — see
    // `AppState::readonly_query_pool`'s doc comment for why this can't just
    // reuse `read_pool` (that one may fall through to the full-privilege `db`
    // pool, reopening P1.1e's SELECT-only isolation for stored SQL).
    let db = state.base.readonly_query_pool(ctx.user_id).await;
    // S1-T1: checked against the output columns once they are known.
    let select_names = body.select.clone();
    if let Some(names) = &select_names {
        check_select_shape(names)?;
    }
    let qrow = lookup(db, &body).await?;
    // V2-D1808: a spec-only stored query (S4-T9) runs through the QuerySpec
    // engine, which applies the caller's record scope before any aggregate.
    if qrow.sql_query.trim().is_empty() {
        return execute_saved_spec(state, ctx, db, qrow, body, definition).await;
    }
    // D-521 — pinned SQL, live security: resolved before the privilege gate
    // below so a wrong version is refused the same way for every caller, but
    // it changes nothing about which privilege or record scope applies.
    let pinned = match body.query_version_id {
        Some(version_id) => Some(load_pinned_version(db, qrow.id, version_id).await?),
        None => None,
    };
    let linked_entity_logical_name = {
        let registry = state.entities.load();
        qrow.entity_logical_name
            .and_then(|id| registry.get_by_id(id))
            .map(|entity| entity.logicalname.clone())
    };
    // Y12-T8: a filter may name a renamed attribute by its old name.
    let mut body = body;
    if let Some(entity) = linked_entity_logical_name.as_deref() {
        for f in &mut body.filters {
            if let Some(current) =
                crate::entity_crud::aliases::resolve_field(state, entity, &f.field)
            {
                f.field = current;
            }
        }
        // A1-T6: a high-volume entity is read through a window on
        // `created_at`. A view (an entity's list) without one shows the last
        // 30 days; any other query without one is refused.
        if attome_metadata::provision::storage::storage_mode_of(&state.base.db, entity)
            .await?
            .is_high_volume()
            && !names_date_window(&body.filters, &qrow.sql_query)
        {
            if qrow.view_id.is_none() {
                return Err(AppError::Validation(format!(
                    "date_window_required: {entity} is a high-volume entity; filter on {} \
                     (gte/lte/gt/lt/eq/in) to read it",
                    attome_metadata::provision::storage::PARTITION_COLUMN
                )));
            }
            body.filters.push(default_date_window(chrono::Utc::now()));
        }
    }

    // Per-query gating: a query opting in via required_privilege is reachable
    // by any caller holding that exact key (admin always short-circuits);
    // queries that don't opt in keep the coarse admin-only default.
    match &qrow.required_privilege {
        Some(key) => ctx.require_key(key)?,
        None => ctx.require_admin()?,
    }

    // M01 Core C-12: this record-level scoping used to run after the readonly
    // transaction below opened, calling attome_security's resolve_* helpers and
    // apply_multi_entity_record_scope against `state.base.db` while a second
    // connection was already checked out for `tx` on the same pool (`db` can be
    // the very same pool as `state.base.db` -- see readonly_query_pool's own doc
    // comment) -- N such requests self-deadlock under pool saturation waiting on
    // a second connection each never frees (M01-core C-12). None of it needs the
    // transaction's own connection -- only `qrow`/`ctx`/`state` -- so it now runs
    // here, before `db.begin()`, on the pool alone.
    let mut conds: Vec<String> = vec![];
    let mut params: Vec<String> = vec![];

    // D-133: record-level scoping for single-entity stored queries only —
    // the exact D-057 boundary this codebase already established
    // ("List-path filtering is skipped entirely for admin-authored custom/
    // multi-entity stored queries... since there's no single attribute set
    // to resolve lookup targets against"). A multi-entity/custom query is
    // admin-authored and already privilege-gated by `required_privilege`
    // (D-036) — RLS does not wrap it, same trust boundary this file already
    // uses for the `entity_logical_name.is_some()` branch above.
    //
    // `rls_predicate`'s generated SQL casts every placeholder explicitly
    // (`$N::uuid` etc.), so it binds correctly through this file's existing
    // `Vec<String>` param convention (`to_text_params()`) even though every
    // other caller of this function (`entity_crud.rs`) binds typed values —
    // see `RlsBinds::to_text_params`'s doc comment.
    // Row-scoping depth is resolved from the entity's own "{entity}.read"
    // grant (`resolve_entity_access_level`), independent of whatever custom
    // `required_privilege` gated running this query at all (D-036) — same
    // separation `entity_crud.rs` already keeps between the boolean
    // `ctx.require(entity, "read")` gate and the record-level scope.
    if let Some(entity_id) = qrow.entity_logical_name {
        let cached_logicalname = state
            .entities
            .load()
            .get_by_id(entity_id)
            .map(|meta| meta.logicalname.clone());
        // A just-provisioned entity can briefly predate the async registry
        // refresh. Skipping RLS during that window would fail open, so fall
        // back to authoritative metadata and fail closed if the entity has
        // disappeared.
        let entity_logicalname = match cached_logicalname {
            Some(logicalname) => logicalname,
            None => sqlx::query_scalar(attome_db::tagged_sql!(
                "query.execute",
                "SELECT logicalname FROM entity_info \
                 WHERE id = $1 AND is_active = true LIMIT 1"
            ))
            .bind(entity_id)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?
            .ok_or(AppError::NotFound)?,
        };
        let access_level = attome_security::resolve_entity_access_level(
            &state.base.db,
            ctx.user_id,
            entity_id,
            &entity_logicalname,
            attome_security::RecordAction::Read,
        )
        .await?;
        if crate::entity_crud::POLYMORPHIC_AUDIT_ENTITIES.contains(&entity_logicalname.as_str()) {
            // `audit_header`/`audit_detail`/`audit_snapshot`
            // rows have no meaningful row-level RLS of their own — nobody
            // shares an individual audit-log entry via `record_share`
            // keyed to the audit row's own id, so ANDing `rls_predicate`
            // (audit entity's own scope) with `polymorphic_audit_predicate`
            // (referenced-record scope) unconditionally would make a
            // target-bearing row's referenced-record share unsatisfiable for
            // a narrowed-tier caller (D-147's bug, fixed by 9ec8c7a). But a
            // *target-less* row (e.g. a login/logout audit entry —
            // `polymorphic_audit_predicate` deliberately evaluates `false`
            // for these, see its own doc comment) has no referenced record
            // to check at all, so it must fall back to the caller's own
            // audit-entity scope instead of being left unfiltered — mirrors
            // `entity_crud.rs::get_record`'s `None` arm falling back to
            // `require_record_access` when `polymorphic_audit_target`
            // resolves no target. The two predicates are therefore OR'd
            // per-row, gated by which case applies, not ANDed globally.
            if !ctx.is_admin && access_level != AccessLevel::Global {
                // `audit_detail` has no `entity_name`/`record_id` of its
                // own — they live on the `audit_header` row it points at
                // via `audit_ref` (`polymorphic_audit_target`'s two shapes).
                // A correlated scalar subquery keeps this inside the
                // existing WHERE-splice convention without touching the
                // FROM clause (which is a bare `FROM {table} t`, no join,
                // for every entity this function handles).
                let (entity_name_col, record_id_col) = if entity_logicalname == "audit_detail" {
                    (
                        "(SELECT h.entity_name FROM audit_header h WHERE h.id = t.audit_ref)"
                            .to_string(),
                        "(SELECT h.record_id FROM audit_header h WHERE h.id = t.audit_ref)"
                            .to_string(),
                    )
                } else {
                    // `::uuid` — redundant for the audit entities' native
                    // `uuid` column, load-bearing for `attome_document`'s plain
                    // `text` column (see `access.rs::polymorphic_audit_target`'s
                    // comment on why it can't be a `lookup`-typed column
                    // instead). `polymorphic_audit_predicate` compares this
                    // expression against `record_share.record_id`,
                    // a native `uuid` column — a bare `text` column here
                    // would fail that comparison at the SQL level, not just
                    // read wrong.
                    ("t.entity_name".to_string(), "t.record_id::uuid".to_string())
                };

                // `access_level != Global` was just checked above, so this is
                // always `Some` — the audit entity's own narrowed scope,
                // applied only to target-less rows below.
                let own_scope_pred = attome_security::rls_predicate(
                    ctx,
                    entity_id,
                    "t",
                    access_level,
                    attome_security::RecordAction::Read.share_capability(),
                    params.len() + 1,
                )
                .expect("access_level != Global was just checked above");
                let own_scope_sql = own_scope_pred.sql.trim_start_matches("AND ").to_owned();
                params.extend(own_scope_pred.binds.to_text_params());

                let access_by_entity = attome_security::resolve_all_entity_access_levels(
                    &state.base.db,
                    ctx.user_id,
                    attome_security::RecordAction::Read,
                )
                .await?;
                // Entity-default shares carry no `record_id`, so they resolve
                // once per request here rather than as a correlated subquery
                // re-evaluated per candidate audit row (D-357).
                let default_share_entities = attome_security::resolve_default_share_entities(
                    &state.base.db,
                    ctx.user_id,
                    &ctx.team_ids,
                    attome_security::RecordAction::Read
                        .share_capability()
                        .as_i16(),
                )
                .await?;
                let poly_pred = attome_security::polymorphic_audit_predicate(
                    ctx,
                    &access_by_entity,
                    &default_share_entities,
                    // No fast tier here: the audit rows carry no
                    // organization_ref of their own, which is D-146's original
                    // structural reason and is unchanged. `None` generates
                    // byte-identical SQL to before TODO-003.
                    None,
                    &entity_name_col,
                    &record_id_col,
                    params.len() + 1,
                );
                let poly_sql = poly_pred.sql.trim_start_matches("AND ").to_owned();
                params.extend(poly_pred.binds.to_text_params());

                // Outer parens are load-bearing: `conds` are ANDed together
                // below (`conds.join(" AND ")`), and SQL's `AND` binds
                // tighter than `OR` — without wrapping the whole per-row
                // disjunction, a sibling `cond` would attach to only one
                // side of the `OR`.
                conds.push(format!(
                    "((({record_id_col} IS NULL OR {entity_name_col} IS NULL) \
                      AND {own_scope_sql}) OR {poly_sql})"
                ));
            }
        } else if !ctx.is_admin {
            // D-369/D-371: the same predicate a single record's read takes
            // (`entity_crud::access`): the tier, the owner arm and every grant
            // condition on `{entity}.read` — a list must never show a row the
            // record itself would refuse. Attributes come from the registry; a
            // condition whose field it does not know renders as FALSE (fail
            // closed).
            let attrs = state
                .entities
                .load()
                .get_by_id(entity_id)
                .map(|meta| meta.attrs.clone())
                .unwrap_or_default();
            // At Global scope there is no tier, so the owner arm is moot.
            let owner_visible = access_level != AccessLevel::Global
                && attome_security::resolve_owner_visible(
                    &state.base.db,
                    ctx.user_id,
                    entity_id,
                    &entity_logicalname,
                    attome_security::RecordAction::Read,
                )
                .await?;
            if let Some(pred) = attome_security::rls_predicate_with_conditions(
                ctx,
                entity_id,
                "t",
                access_level,
                attome_security::RecordAction::Read.share_capability(),
                &format!("{entity_logicalname}.read"),
                &attrs,
                owner_visible,
                params.len() + 1,
            ) {
                conds.push(pred.sql.trim_start_matches("AND ").to_owned());
                if let Some(tier) = &pred.tier_binds {
                    params.extend(tier.to_text_params());
                }
                params.extend(pred.condition_binds.iter().cloned());
            }
        }

        // U1 (basic-units plan B-R1): a polymorphic child row (note,
        // communication, tag, follow) is additionally gated by the record it is
        // attached to. ANDed with the row's own scope above, never substituted
        // for it (unlike the audit family: these rows have real row-level
        // security of their own), and applied at every access level short of
        // admin, so a caller with Global read on `note` still cannot list
        // the notes of a record hidden from them.
        if !ctx.is_admin
            && crate::entity_crud::POLYMORPHIC_CHILD_ENTITIES.contains(&entity_logicalname.as_str())
        {
            // `record_id` is a plain `text` column on these entities. A value
            // that is not a UUID becomes NULL instead of raising a cast error
            // for the whole page. `polymorphic_audit_predicate` then hides the
            // row unless the caller reads the named parent entity at Global
            // scope (every record of it visible anyway), and a NULL or unknown
            // `entity_name` hides it outright: fail closed. No own-scope
            // fallback is OR'd in for target-less rows, deliberately.
            let record_id_col = concat!(
                "(CASE WHEN t.record_id ~* ",
                "'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ",
                "THEN t.record_id::uuid END)"
            );
            let access_by_entity = attome_security::resolve_all_entity_access_levels(
                &state.base.db,
                ctx.user_id,
                attome_security::RecordAction::Read,
            )
            .await?;
            let default_share_entities = attome_security::resolve_default_share_entities(
                &state.base.db,
                ctx.user_id,
                &ctx.team_ids,
                attome_security::RecordAction::Read
                    .share_capability()
                    .as_i16(),
            )
            .await?;
            let parent_pred = attome_security::polymorphic_audit_predicate(
                ctx,
                &access_by_entity,
                &default_share_entities,
                None,
                "t.entity_name",
                record_id_col,
                params.len() + 1,
            );
            conds.push(parent_pred.sql.trim_start_matches("AND ").to_owned());
            params.extend(parent_pred.binds.to_text_params());
        }

        // M01 Core P3 gap (D-455) — `related_to`: narrow to rows joined,
        // through a named M:M relationship, to one anchor record on the
        // other side. Spliced as one more `t.id IN (...)` condition into
        // the same `conds`/`params` convention every filter/RLS fragment
        // above already uses — an ordinary correlated subquery against the
        // relationship's join table, never a join added to the base query's
        // own `FROM` clause (which stays a bare `FROM {table} t` for every
        // entity this branch handles, same invariant the audit-entity
        // scalar-subquery comment above already documents).
        if let Some(related) = &body.related_to {
            let registry = state.relationships.load();
            let def = registry
                .get(&related.relationship)
                .filter(|d| d.is_active)
                .ok_or(AppError::NotFound)?;
            let side = def.other_side(&entity_logicalname).ok_or_else(|| {
                AppError::Validation(format!(
                    "relationship '{}' does not connect entity '{entity_logicalname}'",
                    related.relationship
                ))
            })?;
            let join_table = quote_ident(&def.join_table);
            let this_col = side.this_column;
            let other_col = side.other_column;
            let n = params.len() + 1;
            params.push(related.id.to_string());
            conds.push(format!(
                "t.id IN (SELECT {this_col} FROM {join_table} \
                          WHERE {other_col} = ${n}::uuid AND is_active = true)"
            ));
        }
    } else if body.related_to.is_some() {
        return Err(AppError::Validation(
            "related_to is only supported for single-entity queries".into(),
        ));
    } else {
        apply_multi_entity_record_scope(
            state,
            ctx,
            qrow.id,
            pinned.as_ref().map(|p| (p.id, p.relations.as_slice())),
            &mut conds,
            &mut params,
        )
        .await?;
    }
    // V2-D1808: how many of `conds` are the single-entity record scope
    // (filters and search come after), checked against the query's output
    // once it is described.
    let scope_conds = if qrow.entity_logical_name.is_some() && !ctx.is_admin {
        conds.len()
    } else {
        0
    };

    // S1-T2: the generic list reads the entity's live attributes, not its
    // seeded default view (which selects only `id`, so every filter, sort
    // and select on a real attribute would be "unknown"). That is both
    // `GET /api/v1/{entity}` and the ad-hoc `{"entity": ...}` request, which
    // names no query, view or version (the web app's pickers read real
    // attributes through it; Y12-T8 filters it by an attribute's old name).
    let entity_list = body.entity.is_some()
        && (body.force_cursor
            || (body.query_id.is_none()
                && body.view_id.is_none()
                && body.query_version_id.is_none()));
    let list_sql = if entity_list {
        entity_list_sql(state, ctx, qrow.entity_logical_name)
    } else {
        None
    };
    let base_sql: &str = match &list_sql {
        Some(sql) => sql.as_str(),
        None => pinned
            .as_ref()
            .map(|p| p.sql_query.as_str())
            .unwrap_or(qrow.sql_query.as_str()),
    };
    if body.page < 1 {
        return Err(AppError::Validation("page must be at least 1".into()));
    }
    if !(1..=attome_types::MAX_PAGE_SIZE).contains(&body.page_size) {
        return Err(AppError::Validation(format!(
            "page_size must be between 1 and {}",
            attome_types::MAX_PAGE_SIZE
        )));
    }
    if body.page > 10_000 {
        return Err(AppError::Validation(
            "page exceeds the offset-pagination limit; use after_id".into(),
        ));
    }
    if !matches!(body.order_dir.to_ascii_lowercase().as_str(), "asc" | "desc") {
        return Err(AppError::Validation("order_dir must be asc or desc".into()));
    }
    let page = body.page;
    // Guidelines §12: max page size is the platform-wide constant (was a
    // hardcoded 1000, ex-audit-finding #44).
    let page_size = body.page_size;
    let offset = (page - 1)
        .checked_mul(page_size)
        .ok_or_else(|| AppError::Validation("pagination offset is too large".into()))?;

    // AB6-T6: a report runs on the long pool (the same read-only role, on
    // the primary, so a just-written row is visible), never taking one of
    // the interactive pool's connections for its seconds-long statement.
    // A query over one entity that the read-only role cannot answer (it reads
    // a sensitive field, or archived rows) runs on the runtime pool, in a
    // transaction that cannot write (`needs_runtime_pool`).
    let on_runtime = qrow.entity_logical_name.is_some_and(|id| {
        let registry = state.entities.load();
        registry
            .get_by_id(id)
            .is_some_and(|entity| needs_runtime_pool(entity, base_sql, list_sql.is_some()))
    });
    let db = if on_runtime {
        &state.base.db
    } else if qrow.is_report {
        state.base.long_pool(db)
    } else {
        db
    };
    // The stored SQL actually runs inside a transaction on the same
    // pinned-aware pool `db` resolved to above, so we can bound it with SET
    // LOCAL statement_timeout — a fast-read 500ms default, 5s for queries
    // flagged is_report (guidelines §14.1).
    let mut tx = attome_db::tx::begin(db).await?;
    if on_runtime {
        sqlx::query("SET TRANSACTION READ ONLY")
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    }
    // AA4-T7: the deployment's limits, by kind of request.
    // AA9-T3: a stored runtime setting wins over the boot value.
    let limits = state.base.config.query.timeouts_ms;
    let (key, boot) = if qrow.is_report {
        ("query.timeout_ms.report", limits.report)
    } else {
        ("query.timeout_ms.interactive", limits.interactive)
    };
    let timeout_ms = state
        .runtime_limit(key)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(boot)
        .max(1);
    sqlx::query(&attome_db::tag_dynamic(
        "query.execute",
        &format!("SET LOCAL statement_timeout = {timeout_ms}"),
    ))
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;

    // Parse table_definition varchar → JSON up front — it's the preferred
    // (trusted, pre-query) source for the column whitelist below. D-543: a
    // published widget uses the metadata captured at publish instead, so an
    // edit to the view or query after publication cannot change the columns
    // or the whitelist a viewer sees.
    let td_json: Option<Value> = match definition
        .as_ref()
        .and_then(|d| d.column_definition.clone())
    {
        Some(captured) => Some(captured),
        // The generic list's columns are the live attributes it selected; the
        // default view's stored definition may predate a rename.
        None if list_sql.is_some() => None,
        None => qrow
            .table_definition
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok()),
    };
    // A13-T1: a related column (`account_ref.industry`) is read after the
    // query, so it is never an identifier the SQL below may name.
    let td_names: Option<Vec<String>> = td_json
        .as_ref()
        .and_then(table_definition_names)
        .map(|names| {
            names
                .into_iter()
                .filter(|n| !crate::related_columns::is_path(n))
                .collect::<Vec<_>>()
        })
        .filter(|names| !names.is_empty());

    let needs_validation =
        !body.search.is_empty() || !body.filters.is_empty() || !body.order_by.is_empty();

    // AA4-T8: a view run as it stands (no pinned version, no published
    // snapshot, not the generic list's own SQL) uses its prepared plan: the
    // SQL's output columns and the row narrowed to what the view shows.
    let view_plan = match qrow.view_id {
        Some(view_id) if list_sql.is_none() && pinned.is_none() && definition.is_none() => {
            let registry = state.entities.load();
            let entity = qrow
                .entity_logical_name
                .and_then(|id| registry.get_by_id(id));
            let plan = crate::view_plan::prepared(
                &mut tx,
                view_id,
                base_sql,
                td_json.as_ref(),
                qrow.view_metadata.as_ref(),
                entity,
            )
            .await
            .map_err(|e| {
                query_exec_error(
                    e,
                    qrow.id,
                    linked_entity_logical_name.as_deref(),
                    &body.filters,
                )
            })?;
            Some(plan)
        }
        _ => None,
    };
    let narrow = view_plan.as_ref().filter(|_| !body.whole_row);
    let row_sql = narrow.map_or(crate::view_plan::WHOLE_ROW, |plan| {
        plan.row_sql(select_names.as_deref())
    });

    // Identifier whitelist for anything interpolated into SQL below. Prefer
    // table_definition (validated metadata, no query needed). Default entity
    // queries have no table_definition, so ask PostgreSQL to describe a
    // zero-row wrapper. This works even when the entity has no records.
    let mut whitelist: Vec<String> = match &td_names {
        Some(names) => names.clone(),
        None => match &view_plan {
            Some(plan) => plan.output.clone(),
            None => output_columns(&mut tx, base_sql).await?,
        },
    };

    // V2-D1808: the record scope names the rows' own columns (`t.id`, and
    // `t.organization_ref`, `t.owner_ref`, `t.owner_type` or a grant
    // condition's field by the reader's access). An output that lacks one
    // but keeps `id` is scoped through the id on the entity's own table; one
    // with no `id` at all (an aggregate KPI) cannot be narrowed to this reader
    // and is refused as forbidden rather than failing in the database.
    // Administrators and readers no filter narrows still run it; a pack's KPI
    // is declared as a QuerySpec, which applies the scope before aggregating.
    if scope_conds > 0 {
        let needed = row_columns_named(&conds[..scope_conds]);
        if !needed.is_empty() {
            let output: Vec<String> = if td_names.is_none() {
                whitelist.clone()
            } else if let Some(plan) = &view_plan {
                plan.output.clone()
            } else {
                output_columns(&mut tx, base_sql).await?
            };
            let missing: Vec<&str> = needed
                .iter()
                .map(String::as_str)
                .filter(|name| !output.iter().any(|o| o == name))
                .collect();
            let has_id = output.iter().any(|o| o == "id");
            match (
                missing.is_empty(),
                has_id,
                linked_entity_logical_name.as_deref(),
            ) {
                (true, _, _) => {}
                // An output that keeps the record's `id` but not the other
                // columns (a view selecting a few attributes) is scoped on
                // the entity's own row through that id: the inner `t` is the
                // table, so the same predicate and placeholders apply, and a
                // row whose id the reader may not read is left out.
                (false, true, Some(table)) => {
                    let scope = conds.drain(..scope_conds).collect::<Vec<_>>().join(" AND ");
                    conds.insert(
                        0,
                        format!(
                            "t.id IN (SELECT t.id FROM {} t WHERE {scope})",
                            quote_ident(table)
                        ),
                    );
                }
                _ => {
                    tracing::warn!(
                        query_id = %qrow.id,
                        user_id = %ctx.user_id,
                        ?missing,
                        "records: a stored query does not return the columns the record filter \
                         needs, so a reader below full read access is refused; declare it as a \
                         QuerySpec or return these columns (V2-D1808)"
                    );
                    return Err(AppError::Forbidden);
                }
            }
        }
    }

    // A system column the SQL selects is always a valid filter and sort
    // identifier: the high-volume date window filters on `created_at` and a
    // delta read restricts on `id`, even when the table definition lists
    // only attributes. The SQL is described only when one is asked for.
    let wants_system_column = body
        .filters
        .iter()
        .map(|f| f.field.as_str())
        .chain(std::iter::once(body.order_by.as_str()))
        .any(|field| {
            attome_core::ALL_SYSTEM_COLS.contains(&field) && !whitelist.iter().any(|w| w == field)
        });
    if td_names.is_some() && wants_system_column {
        let output = match &view_plan {
            Some(plan) => plan.output.clone(),
            None => output_columns(&mut tx, base_sql).await?,
        };
        for name in output {
            if attome_core::ALL_SYSTEM_COLS.contains(&name.as_str()) && !whitelist.contains(&name) {
                whitelist.push(name);
            }
        }
    }

    // Columns as known from the whitelist — used only to check is_searchable
    // for the search condition below, not returned to the caller.
    let mut validation_columns = build_columns(td_json.as_ref(), &whitelist);
    // `build_columns` leaves `id` out (it is never a shown column), but a
    // system column the SQL selects is still a filter and sort identifier:
    // a delta read restricts on `id`.
    for name in &whitelist {
        if let Some(data_type) = system_column_data_type(name)
            && !validation_columns.iter().any(|c| &c.name == name)
        {
            validation_columns.push(ColumnDef {
                name: name.clone(),
                display_name: name.clone(),
                data_type: data_type.to_owned(),
                is_visible: false,
                is_sortable: true,
                is_searchable: false,
                is_clickable: false,
                route_template: String::new(),
                lookup_target_entity: None,
                choice_styles: None,
            });
        }
    }
    // The database storage kind is metadata-owned: never trust a request
    // field to claim that an arbitrary output column is a `TEXT[]` Choice.
    let mut multi_choice_fields = std::collections::HashSet::new();
    if let Some(entity_id) = qrow.entity_logical_name {
        let registry = state.entities.load();
        if let Some(entity) = registry.get_by_id(entity_id) {
            multi_choice_fields =
                enrich_columns_from_entity(&mut validation_columns, entity, |target_id| {
                    registry.get_by_id(target_id).map(|m| m.logicalname.clone())
                });
        }
    }
    // Prefer per-entity, per-caller masking (matches entity_crud.rs's
    // `is_sensitive && !has_field_read_grant` gate) when this query has a
    // single known entity scope — the registry-wide `sensitive_field_names`
    // union over-masks every other entity's unrelated same-named columns,
    // including for a caller who does hold the grant. Fall back to the
    // conservative registry-wide set only for a custom stored query with no
    // single entity scope to derive per-field grants from.
    let sensitive: std::collections::HashSet<String> = {
        let registry = state.entities.load();
        match qrow
            .entity_logical_name
            .and_then(|id| registry.get_by_id(id))
        {
            // D-589: query/execute is a bulk surface. Hidden = every attribute
            // the gate refuses, not only the sensitive ones. The generic
            // record list (S1-T2) is an interactive surface.
            Some(entity) => entity
                .attrs
                .iter()
                // Q15-T1: a field the list shows masked is kept only when the
                // rows came from `entity_list_sql`, which masked it in the
                // query; from any other SQL it would be the raw value.
                .filter(|attr| {
                    match attome_security::field_gate::projection(
                        ctx,
                        &entity.logicalname,
                        attr,
                        entity.primary_name_attribute.as_deref(),
                        if entity_list {
                            attome_security::field_gate::Surface::Interactive
                        } else {
                            attome_security::field_gate::Surface::Bulk
                        },
                    ) {
                        attome_core::field_mask::ColumnAccess::Full => false,
                        attome_core::field_mask::ColumnAccess::Masked(_) => list_sql.is_none(),
                        attome_core::field_mask::ColumnAccess::Hidden => true,
                    }
                })
                .map(|attr| attr.logicalname.clone())
                .collect(),
            // A custom stored query with no single entity scope: the
            // conservative registry-wide set, and for a D-589 `listed` caller
            // also every attribute name that none of the caller's roles lists
            // on any entity. A column the query's author renamed with an alias
            // isn't an attribute name and so isn't caught here: publishing an
            // unscoped query is an admin act (`required_privilege`), and the
            // author owns what its aliases expose.
            None => {
                let mut hidden: std::collections::HashSet<String> = registry
                    .sensitive_field_names()
                    .into_iter()
                    .map(str::to_owned)
                    .collect();
                if let attome_server::security::BulkFields::Listed(listed) = &ctx.bulk_fields
                    && !ctx.is_admin
                {
                    let listed_names: std::collections::HashSet<&str> = listed
                        .iter()
                        .filter_map(|pair| pair.split_once('.').map(|(_, f)| f))
                        .collect();
                    for meta in registry.iter() {
                        for attr in &meta.attrs {
                            let primary =
                                meta.primary_name_attribute.as_deref() == Some(&attr.logicalname);
                            if !primary && !listed_names.contains(attr.logicalname.as_str()) {
                                hidden.insert(attr.logicalname.clone());
                            }
                        }
                    }
                }
                hidden
            }
        }
    };
    whitelist.retain(|field| !sensitive.contains(field));
    validation_columns.retain(|column| !sensitive.contains(&column.name));
    if needs_validation && whitelist.is_empty() {
        return Err(AppError::Validation(
            "filters, search, and ordering require declared query columns".into(),
        ));
    }

    // The entity's fields this caller may read in full, whether or not the
    // query selects them: a view shows a few of them, and is still filtered
    // and searched by the others (a record's consents, by the record).
    let (row_columns, row_multi_choice) = row_attributes(
        state,
        ctx,
        qrow.entity_logical_name
            .filter(|_| whitelist.iter().any(|w| w == "id")),
        entity_list,
    );

    // ── WHERE conditions ──────────────────────────────────────────────────────

    // Global search across isSearchable columns
    if !body.search.is_empty() {
        let searchable: Vec<String> = validation_columns
            .iter()
            .filter(|c| c.is_searchable && parameter_cast(&c.data_type) == Some("text"))
            .map(|c| format!("{} ILIKE ${}", quote_ident(&c.name), params.len() + 1))
            .collect();
        // A view that declares no columns, or no text one, is searched by the
        // record's own text fields.
        let own: Vec<String> = if searchable.is_empty() {
            row_columns
                .iter()
                .filter(|c| c.data_type == "text")
                .take(MAX_ROW_SEARCH_COLUMNS)
                .map(|c| format!("e.{} ILIKE ${}", quote_ident(&c.name), params.len() + 1))
                .collect()
        } else {
            Vec::new()
        };
        match linked_entity_logical_name.as_deref() {
            _ if !searchable.is_empty() => conds.push(format!("({})", searchable.join(" OR "))),
            Some(entity) if !own.is_empty() => conds.push(format!(
                "id IN (SELECT e.id FROM {} e WHERE {})",
                quote_ident(entity),
                own.join(" OR ")
            )),
            _ => {
                return Err(AppError::Validation(
                    "search requested but the query has no searchable text columns".into(),
                ));
            }
        }
        params.push(format!("%{}%", body.search));
    }

    // Column-level filters (field must be in the whitelist) — C-15 (M01 §7):
    // the actual WHERE-fragment rendering is `attome_core::filter::compile`
    // now, shared with `attome-search::aggregate`, `data_export.rs`, and
    // `legal_matter_admin.rs`; this loop keeps only the whitelist membership
    // check and this endpoint's own `ColumnDef` adapter.
    let filter_schema = QueryExecFilterSchema {
        blind: blind_columns(state, qrow.entity_logical_name),
        columns: &validation_columns,
        multi_choice: &multi_choice_fields,
        hierarchies: lookup_hierarchies(&validation_columns, &state.entities.load()),
        tag_scope: qrow.entity_logical_name.and_then(|id| {
            state
                .entities
                .load()
                .get_by_id(id)
                .map(|e| attome_core::filter::TagScope {
                    entity: e.logicalname.clone(),
                    user_id: ctx.user_id,
                })
        }),
    };
    let row_schema = QueryExecFilterSchema {
        blind: blind_columns(state, qrow.entity_logical_name),
        columns: &row_columns,
        multi_choice: &row_multi_choice,
        hierarchies: lookup_hierarchies(&row_columns, &state.entities.load()),
        tag_scope: None,
    };
    // A13-T1: `@me`, `@my_team`, `@this_month` and the like, for this caller
    // today.
    let dynamic = attome_core::filter::DynamicValues::of(ctx);
    for f in &body.filters {
        // A1-T6: a system column the SQL does not select (a high-volume
        // entity's `created_at` window over a view that selects only `id`)
        // is read from the record's own row, on a query over one entity. So
        // is a field of the entity the view does not show.
        let row_attribute = row_columns.iter().any(|c| c.name == f.field);
        let row_entity = (!whitelist.contains(&f.field)
            && whitelist.iter().any(|w| w == "id")
            && (row_attribute || system_column_data_type(&f.field).is_some()))
        .then_some(linked_entity_logical_name.as_deref())
        .flatten();
        if !whitelist.contains(&f.field) && row_entity.is_none() {
            return Err(AppError::Validation(format!(
                "unknown filter field: {}",
                f.field
            )));
        }
        for f in attome_core::filter::expand_dynamic(f, &dynamic)? {
            match row_entity {
                Some(entity) => {
                    let (cond, binds) = if row_attribute {
                        attome_core::filter::compile(&f, &row_schema, params.len() + 1)?
                    } else {
                        attome_core::filter::compile(&f, &SystemColumns, params.len() + 1)?
                    };
                    conds.push(format!(
                        "id IN (SELECT e.id FROM {} e WHERE {cond})",
                        quote_ident(entity)
                    ));
                    params.extend(binds);
                }
                None => {
                    let (cond, binds) =
                        attome_core::filter::compile(&f, &filter_schema, params.len() + 1)?;
                    conds.push(cond);
                    params.extend(binds);
                }
            }
        }
    }
    // AA4-T4: a seek is a bound comparison on the sort column, compiled like
    // a filter so it is coerced and cast the same way.
    if let Some(seek) = &body.seek {
        if body.after_id.is_some() {
            return Err(AppError::Validation(
                "seek_and_after_id: give seek or after_id, not both".into(),
            ));
        }
        let sort_field = if body.order_by.is_empty() {
            "id"
        } else {
            body.order_by.as_str()
        };
        if !whitelist.iter().any(|w| w == sort_field) {
            return Err(AppError::Validation(format!(
                "unknown order_by field: {sort_field}"
            )));
        }
        let value = match seek {
            Value::String(_) => seek.clone(),
            Value::Number(_) | Value::Bool(_) => Value::String(seek.to_string()),
            _ => {
                return Err(AppError::Validation(
                    "seek: a string, number or boolean".into(),
                ));
            }
        };
        let descending = body.order_dir.eq_ignore_ascii_case("desc");
        let seek_filter = attome_core::filter::Filter {
            field: sort_field.to_owned(),
            op: if descending { "lte" } else { "gte" }.to_owned(),
            value: Some(value),
        };
        let (cond, binds) =
            attome_core::filter::compile(&seek_filter, &filter_schema, params.len() + 1)?;
        conds.push(cond);
        params.extend(binds);
    }

    let where_sql = if conds.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conds.join(" AND "))
    };

    // ── ORDER BY (validated against the whitelist) ────────────────────────────

    let dir = if body.order_dir.to_lowercase() == "desc" {
        "DESC"
    } else {
        "ASC"
    };
    // B21-T3: an Arabic reader's text column sorts by the ICU Arabic
    // collation. Not with a seek, whose bound compares in the column's own
    // collation and would then disagree with the order.
    let sorts_text = !body.order_by.is_empty()
        && FilterSchema::cast(&filter_schema, &body.order_by) == Ok("text")
        && !filter_schema.is_multi_choice(&body.order_by);
    let collate = if sorts_text
        && body.seek.is_none()
        && is_arabic_locale(&state.user_locale(ctx.user_id))
        && arabic_collation_available(&state.base.db).await
    {
        Some(ARABIC_COLLATION)
    } else {
        None
    };
    // A2-T3: nearest first, from a parsed and range-checked anchor.
    let near = match body.order_near.as_deref() {
        None => None,
        Some(text) => {
            if !whitelist.contains(&body.order_by) || !filter_schema.is_geolocation(&body.order_by)
            {
                return Err(AppError::Validation(
                    "order_near needs order_by to name a geolocation field".into(),
                ));
            }
            if body.after_id.is_some() || body.seek.is_some() {
                return Err(AppError::Validation(
                    "order_near returns one page: no after_id or seek".into(),
                ));
            }
            Some(attome_core::filter::near_point(text).ok_or_else(|| {
                AppError::Validation(
                    "order_near takes \"lat,lng\" (lat -90..90, lng -180..180)".into(),
                )
            })?)
        }
    };
    let order_sql = if let Some((lat, lng)) = near {
        format!(
            "ORDER BY {} {dir}",
            attome_core::filter::geo_distance_km_to(&quote_ident(&body.order_by), lat, lng)
        )
    } else if body.order_by.is_empty() {
        String::new()
    } else if whitelist.contains(&body.order_by) {
        format!(
            "ORDER BY {} {}",
            sort_expr(&quote_ident(&body.order_by), collate),
            dir
        )
    } else {
        return Err(AppError::Validation(format!(
            "unknown order_by field: {}",
            body.order_by
        )));
    };

    // Reject plans that are predictably too expensive before they consume
    // the execution-time budget. Reports get a larger, still finite ceiling.
    //
    // P-stored-query-containment phase 2 / D-126 (audit finding #25): by
    // default, skip re-planning on every request and trust the cost captured
    // once in sql_query_version when this query was published
    // (query_admin.rs's publish-time lint). `query.validate_on_execute`
    // (default false) is the rollback switch back to a live EXPLAIN on every
    // call. A query with no version row — the seeded per-entity default view
    // (`attome_metadata::provision::ensure_default_query`) writes `sql_query`
    // directly and never goes through query_admin.rs's publish path — always
    // falls back to a live EXPLAIN rather than skipping the cost ceiling.
    let total_cost = if state.base.config.query.validate_on_execute {
        run_live_explain(&mut *tx, base_sql, &where_sql, &order_sql, &params).await?
    } else {
        let cached: Option<f64> = match &pinned {
            Some(p) => Some(p.cost_estimate),
            None => sqlx::query_scalar(attome_db::tagged_sql!(
                "query.execute",
                "SELECT cost_estimate FROM sql_query_version \
                 WHERE query_id = $1 ORDER BY id DESC LIMIT 1"
            ))
            .bind(qrow.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(AppError::internal)?,
        };

        match cached {
            Some(cost) => cost,
            None => run_live_explain(&mut *tx, base_sql, &where_sql, &order_sql, &params).await?,
        }
    };
    let max_cost = if qrow.is_report {
        1_000_000.0
    } else {
        100_000.0
    };
    if total_cost > max_cost {
        return Err(AppError::Validation(format!(
            "query plan cost {total_cost:.2} exceeds the allowed limit {max_cost:.0}"
        )));
    }

    // P1.11(h): debug-visibility only, never blocks the request — warns when
    // a sort/filter targets an attribute that exists on this query's entity
    // but isn't flagged sortable/filterable (so no provision-time index is
    // expected for it). Only checkable when the stored query is scoped to a
    // single known entity; a custom multi-entity/join query has no single
    // attribute set to check against, so it's skipped rather than guessed at.
    if let Some(entity_id) = qrow.entity_logical_name {
        let registry = state.entities.load();
        if let Some(meta) = registry.get_by_id(entity_id) {
            let find = |name: &str| meta.attrs.iter().find(|a| a.logicalname == name);
            // Q19-T1: an encrypted attribute answers no sort and no range
            // or text filter; refuse before any SQL runs.
            if let Some(a) = find(&body.order_by) {
                crate::attr_crypto::check_sort(a)?;
            }
            for f in &body.filters {
                if let Some(a) = find(&f.field) {
                    crate::attr_crypto::check_filter(a, &f.op)?;
                }
            }
            if !body.order_by.is_empty()
                && let Some(a) = find(&body.order_by).filter(|a| !a.is_sortable)
            {
                tracing::warn!(
                    entity = %meta.logicalname, field = %a.logicalname,
                    "query/execute sorts on an attribute not flagged is_sortable — no provision-time index expected"
                );
            }
            for f in &body.filters {
                if let Some(a) = find(&f.field).filter(|a| !a.is_filterable) {
                    tracing::warn!(
                        entity = %meta.logicalname, field = %a.logicalname,
                        "query/execute filters on an attribute not flagged is_filterable — no provision-time index expected"
                    );
                }
            }
        }
    }

    // ── DATA, one query per mode ───────────────────────────────────────────────
    // P1.11(g) / P-stored-query-containment phase 2 (D-126): `after_id`
    // continues an existing keyset/cursor page — O(page_size) regardless of
    // depth instead of OFFSET's scan-and-discard. `config.query.cursor_default`
    // (default true) additionally makes a request with NO `after_id` and
    // `include_total: false` (now also the default, see `ExecuteQueryRequest::include_total`)
    // start a *fresh* cursor page from the beginning of the set instead of
    // falling back to plain OFFSET — cursor mode is the default execution mode
    // now, not an opt-in one. `include_total: true` always forces the OFFSET +
    // `COUNT(*) OVER()` branch regardless of this flag, since that's the only
    // way to get an exact total. Setting `cursor_default: false` restores the
    // pre-phase-2 default (plain OFFSET, no total, no cursor) for one release
    // as a rollback switch.
    let cursor_default = state.base.config.query.cursor_default;
    // A report may be an aggregate with no `id` column to page by, so it never
    // starts a fresh cursor page; it runs in offset mode unless the caller
    // continues a cursor.
    let use_cursor = body.after_id.is_some()
        || body.force_cursor
        || body.seek.is_some()
        || (!body.include_total && cursor_default && !qrow.is_report);
    // AA4-T3: an offset page reads and discards every row before it; past the
    // configured depth, keyset paging is the only answer.
    let max_offset = state.base.config.query.max_offset_rows.max(0);
    if !use_cursor && offset > max_offset {
        return Err(AppError::Validation(format!(
            "offset paging stops at row {max_offset}; page with after_id (the last id you have) instead"
        )));
    }

    // A13-T2: a large matching set gets the planner's estimate, not a count.
    let estimated_total = if body.include_total && !use_cursor {
        let estimate = estimate_rows(&mut *tx, base_sql, &where_sql, &params).await?;
        (estimate >= EXACT_TOTAL_LIMIT).then_some(estimate)
    } else {
        None
    };
    let total_estimated = estimated_total.is_some();
    let (mut records, total, total_pages, next_cursor): (
        Vec<Value>,
        Option<i64>,
        Option<i64>,
        Option<Uuid>,
    ) = if use_cursor {
        let sort_col = if !body.order_by.is_empty() && whitelist.contains(&body.order_by) {
            body.order_by.as_str()
        } else {
            "id"
        };
        let sort_col = quote_ident(sort_col);
        // B21-T3: the keyset bound compares in the same collation it sorts by.
        // A2-T3: a nearest-first page sorts by distance (no keyset follows).
        let sort_by = match near {
            Some((lat, lng)) => {
                attome_core::filter::geo_distance_km_to(&format!("t.{sort_col}"), lat, lng)
            }
            None => sort_expr(&format!("t.{sort_col}"), collate),
        };

        // `after_id` present: continue an existing page, anchored via a
        // subquery that looks the cursor's sort value up from the DB by id rather
        // than accepting it from the client — this predicate then compares
        // against `sort_col`'s own native type, the same basis `ORDER BY`
        // itself uses, without this endpoint needing to know base_sql's
        // arbitrary output types up front. A stale/deleted after_id (the
        // referenced row no longer matches base_sql) makes that value NULL,
        // which makes the whole page empty too, rather than an explicit
        // error — acceptable for this mode's scope.
        //
        // `after_id` absent (cursor_default's fresh-start case): the same
        // shape with no anchor predicate at all — just the first
        // page in sort order.
        let main_sql = build_cursor_sql(
            row_sql,
            base_sql,
            &sort_col,
            &sort_by,
            dir,
            &conds,
            params.len() + 1,
            body.after_id.is_some(),
        );
        let main_sql = attome_db::tag_dynamic("query.execute", &main_sql);
        let mut main_q = sqlx::query_as::<_, (Value,)>(&main_sql);
        for p in &params {
            main_q = main_q.bind(p.clone());
        }
        if let Some(after_id) = body.after_id {
            main_q = main_q.bind(after_id);
        }
        main_q = main_q.bind(page_size);
        let rows: Vec<(Value,)> = main_q.fetch_all(&mut *tx).await.map_err(|e| {
            query_exec_error(
                e,
                qrow.id,
                linked_entity_logical_name.as_deref(),
                &body.filters,
            )
        })?;

        tx.commit().await.map_err(AppError::internal)?;

        let records: Vec<Value> = rows.into_iter().map(|(row,)| row).collect();
        // A short page (fewer rows than requested) means there is
        // nothing further — only offer a cursor when the page is full,
        // matching the usual "keep paging until short" client contract.
        let next_cursor = (records.len() as i64 == page_size && near.is_none())
            .then(|| records.last())
            .flatten()
            .and_then(|r| r.get("id"))
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok());

        (records, None, None, next_cursor)
    } else if body.include_total && estimated_total.is_none() {
        // ── DATA + COUNT, one query (P1.11b) ──────────────────────────────
        // COUNT(*) OVER() is a window aggregate computed over the whole
        // matching set before LIMIT/OFFSET apply, so every returned row
        // carries the same total — read it off the first row instead of a
        // separate COUNT query.
        let lp = params.len() + 1;
        let op = params.len() + 2;
        let main_sql = format!(
            "SELECT row_to_json({row_sql}) AS __row, COUNT(*) OVER() AS __total_count
                 FROM ({base_sql}) AS t {where_sql} {order_sql} LIMIT ${lp} OFFSET ${op}"
        );
        let main_sql = attome_db::tag_dynamic("query.execute", &main_sql);
        let mut main_q = sqlx::query_as::<_, (Value, i64)>(&main_sql);
        for p in &params {
            main_q = main_q.bind(p.clone());
        }
        main_q = main_q.bind(page_size).bind(offset);
        let rows: Vec<(Value, i64)> = main_q.fetch_all(&mut *tx).await.map_err(|e| {
            query_exec_error(
                e,
                qrow.id,
                linked_entity_logical_name.as_deref(),
                &body.filters,
            )
        })?;

        tx.commit().await.map_err(AppError::internal)?;

        // Zero rows means zero total too (COUNT(*) OVER() would've been on
        // the same row set) — handled explicitly rather than assuming row
        // 0 exists.
        let total: i64 = rows.first().map(|(_, c)| *c).unwrap_or(0);
        let records: Vec<Value> = rows.into_iter().map(|(row, _)| row).collect();
        let total_pages = (total + page_size - 1).max(0) / page_size.max(1);

        (records, Some(total), Some(total_pages), None)
    } else {
        // Only reachable when `cursor_default` is false (the rollback
        // switch) — the pre-phase-2 plain-OFFSET-no-total default.
        let lp = params.len() + 1;
        let op = params.len() + 2;
        let main_sql = format!(
            "SELECT row_to_json({row_sql}) AS __row
             FROM ({base_sql}) AS t {where_sql} {order_sql} LIMIT ${lp} OFFSET ${op}"
        );
        let main_sql = attome_db::tag_dynamic("query.execute", &main_sql);
        let mut main_q = sqlx::query_as::<_, (Value,)>(&main_sql);
        for p in &params {
            main_q = main_q.bind(p.clone());
        }
        main_q = main_q.bind(page_size).bind(offset);
        let records = main_q
            .fetch_all(&mut *tx)
            .await
            .map_err(|e| {
                query_exec_error(
                    e,
                    qrow.id,
                    linked_entity_logical_name.as_deref(),
                    &body.filters,
                )
            })?
            .into_iter()
            .map(|(row,)| row)
            .collect();
        tx.commit().await.map_err(AppError::internal)?;
        // A13-T2: the estimate stands in for the count it would cost.
        let total_pages =
            estimated_total.map(|total| (total + page_size - 1).max(0) / page_size.max(1));
        (records, estimated_total, total_pages, None)
    };

    // P-entity-contract-hardening item (a): list responses return the raw
    // stored UUID for every lookup field, same as `entity_crud.rs`'s
    // single-record paths now do — the D-057 orphan-nulling block that used
    // to live here is gone (superseded; see DECISIONS.md). This removes the
    // asymmetry the plan documented rather than adding one: custom/
    // multi-entity queries always returned the raw UUID, and now every path
    // agrees.

    // Final column list for the response: prefer actual output columns (to
    // catch any SQL column not declared in table_definition, same as the old
    // live-sample behavior) — read off the first returned row instead of a
    // separate discovery query. Falls back to the whitelist when there are
    // no rows to read columns from.
    // A9-T1: read_time formulas of a single-entity result are computed now,
    // from the row's own fields, before hidden fields are dropped.
    if let Some(entity_id) = qrow.entity_logical_name {
        let entity = state
            .entities
            .load()
            .get_by_id(entity_id)
            .map(|meta| (meta.logicalname.clone(), meta.attrs.clone()));
        if let Some((name, attrs)) = entity {
            // Q19-T1: formulas below read the opened value.
            if crate::attr_crypto::has_encrypted(&attrs) {
                let ring = &state.base.config.storage.attribute_encryption_key;
                for object in records.iter_mut().filter_map(Value::as_object_mut) {
                    crate::attr_crypto::open_fields(ring, &name, &attrs, object, |_| false);
                }
            }
            crate::entity_mutation::fill_read_time_formulas(state, &name, &attrs, &mut records)
                .await;
        }
    }
    // AA4-T8: what the view leaves out; the query already did unless a
    // formula above had to read it.
    let left_out = narrow.and_then(|plan| plan.dropped(select_names.as_deref()));
    for record in &mut records {
        if let Some(object) = record.as_object_mut() {
            object.retain(|name, _| {
                !sensitive.contains(name.as_str())
                    && !left_out.is_some_and(|names| names.contains(name.as_str()))
            });
        }
    }

    // Order from `whitelist` (read straight off the driver's column-position
    // metadata via `describe()`, or off `table_definition`'s own order — both
    // genuine SELECT-list order), not from the row object's own key order:
    // `serde_json::Map` is BTreeMap-backed in this workspace (no
    // `preserve_order` feature), so iterating a row's keys silently
    // alphabetizes every column — which is what made the first visible
    // column, and therefore `EntityListComponent`'s record-link column,
    // effectively random with respect to the SQL that produced it. Any
    // output column absent from `whitelist` (a custom query's column
    // `table_definition` never learned about) is still appended, preserving
    // the "catch any undeclared column" behavior above.
    let sql_cols: Vec<String> = records
        .first()
        .and_then(|r| r.as_object())
        .map(|o| {
            let mut ordered: Vec<String> = whitelist
                .iter()
                .filter(|name| o.contains_key(name.as_str()))
                .cloned()
                .collect();
            ordered.extend(o.keys().filter(|name| !whitelist.contains(name)).cloned());
            ordered
        })
        .unwrap_or_else(|| whitelist.clone());
    let mut columns = build_columns(td_json.as_ref(), &sql_cols);
    // Same enrichment as `validation_columns` above, applied here too: a
    // default seeded query has no `table_definition`, so without this every
    // column — lookups included — would reach the client as plain
    // `data_type: "text"` regardless of what the entity's metadata says.
    if let Some(entity_id) = qrow.entity_logical_name {
        let registry = state.entities.load();
        if let Some(entity) = registry.get_by_id(entity_id) {
            enrich_columns_from_entity(&mut columns, entity, |target_id| {
                registry.get_by_id(target_id).map(|m| m.logicalname.clone())
            });
        }
    }
    type_columns_from_rows(&mut columns, &records);
    let mut columns: Vec<ColumnDef> = columns
        .into_iter()
        .filter(|column| !sensitive.contains(column.name.as_str()))
        .collect();
    // A13-T1: related columns, from the view's definition and the select
    // list, read for this page through the caller's access.
    if let Some(entity_id) = qrow.entity_logical_name {
        attach_related_columns(
            state,
            ctx,
            entity_id,
            select_names.as_deref(),
            &mut columns,
            &mut records,
        )
        .await?;
    }

    // S1-T1: only the named columns, in the caller's order; a hidden column
    // is not in `columns`, so it reads as unknown, like a missing one.
    if let Some(names) = &select_names {
        let selected = resolve_select(&columns, names)?;
        columns = selected
            .iter()
            .filter_map(|name| columns.iter().find(|c| &c.name == name).cloned())
            .collect();
        for record in &mut records {
            if let Some(obj) = record.as_object_mut() {
                obj.retain(|key, _| selected.iter().any(|s| s == key));
            }
        }
    }

    // Grid/list name resolution: additive `__lookups` sidecar per row, same
    // wire pattern D-077 gave single-record reads — computed after `columns`
    // so the synthetic key never leaks into the column list. Single-entity
    // queries only (see `attach_lookup_display_names`'s doc comment).
    if let Some(entity_id) = qrow.entity_logical_name {
        attach_lookup_display_names(state, ctx, entity_id, &mut records).await;
    }

    // Q15-T5: full reads of Financial and Health values in a single-entity
    // result (lists, query/execute, reports), logged off the request path.
    if let Some(entity_id) = qrow.entity_logical_name {
        let reads = state
            .entities
            .load()
            .get_by_id(entity_id)
            .map(|meta| {
                attome_security::view_log::full_reads(
                    ctx,
                    &meta.logicalname,
                    &meta.attrs,
                    &records,
                    chrono::Utc::now(),
                )
            })
            .unwrap_or_default();
        attome_security::view_log::record(&state.base.db, reads).await?;
    }

    // P-stored-query-containment addendum §11(d): a lightweight execution
    // record, not a durable AuditService event — this is the platform's
    // designated hot list-serving path (D-036), and a per-request audit
    // write would undo Phase 2's whole point of removing per-execute
    // overhead. Durable audit coverage lives on the publish/update/delete
    // side (query_admin.rs); this is the execute-side complement so an
    // operator can still correlate "who ran query X, how many rows, which
    // pagination mode" from the trace log.
    tracing::info!(
        query_id = %qrow.id,
        caller_id = %ctx.user_id,
        row_count = records.len(),
        cursor_mode = use_cursor,
        "query/execute served"
    );

    Ok(ExecResponse {
        metadata: ExecMeta {
            query_id: qrow.id,
            view_id: qrow.view_id,
            record_no: qrow.record_no,
            entity_logical_name: linked_entity_logical_name,
            can_edit_query: ctx.is_admin,
            // D-543: the published view semantics, when this ran from a
            // snapshot.
            view_kind: definition
                .as_ref()
                .and_then(|d| d.view_kind.clone())
                .or(qrow.view_kind),
            view_metadata: definition
                .as_ref()
                .and_then(|d| d.view_metadata.clone())
                .or(qrow.view_metadata),
        },
        data: ExecData {
            columns,
            records,
            total,
            total_estimated,
            page,
            page_size,
            total_pages,
            next_cursor,
        },
    })
}

// ── Router ────────────────────────────────────────────────────────────────────

/// P-api-contract Phase 0 — retired `openapi/query-v1.json` (was
/// hand-maintained, served via `include_str!`): `execute`'s `#[utoipa::path]`
/// plus the `ToSchema` derives on `ExecuteQueryRequest`/`Filter`/`ExecResponse`/
/// `ExecMeta`/`ExecData`/`ColumnDef` are the source of truth for this
/// endpoint's contract.
///
/// Phase 1 turned this from "the whole document" into one fragment among ~56:
/// every handler-owning file now carries its own `ApiDocFragment`, and
/// `crate::openapi::openapi_document()` merges them. The explicit
/// `components(schemas(...))` list stays because these six types are the ones
/// the retired hand file named — keeping them listed pins them into the
/// document even if a future refactor stops referencing one from a response.
#[derive(utoipa::OpenApi)]
#[openapi(
    paths(
        execute,
        crate::changes::changes,
        crate::query_spec::routes::run_query,
        crate::odata::service_document,
        crate::odata::metadata,
        crate::odata::entity_set,
        crate::odata::entity_count
    ),
    components(schemas(
        crate::query_spec::routes::RunRequest,
        crate::query_spec::routes::RunResponse,
        crate::query_spec::routes::RunRow,
        crate::query_spec::routes::ExplainResponse,
        crate::query_spec::aggregate::AggregateResult,
        crate::query_spec::aggregate::Group,
        ExecuteQueryRequest,
        Filter,
        ExecResponse,
        ExecMeta,
        ExecData,
        ColumnDef
    ))
)]
pub(crate) struct QueryApiDoc;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <QueryApiDoc as utoipa::OpenApi>::openapi()
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/query/execute", post(execute))
        // AA7-T4: what changed in an entity since a cursor.
        .route("/api/v1/query/changes", post(crate::changes::changes))
        // S4-T7: a QuerySpec or its text form, with security inside the SQL.
        .route(
            "/api/v1/query/run",
            post(crate::query_spec::routes::run_query),
        )
        // S7-T1: the read-only OData feed for Excel and Power BI.
        .merge(crate::odata::routes())
}

#[cfg(test)]
mod contract_tests {

    /// V2-D1808: the row's own columns, not the share subqueries' or a
    /// parent's, and quoted names unquoted.
    #[test]
    fn the_record_scope_names_only_the_rows_own_columns() {
        let fragments = vec![
            "(t.organization_ref = ANY($5::uuid[]) OR (t.owner_ref = $2::uuid AND t.owner_type = 0) \
             OR EXISTS (SELECT 1 FROM record_share s WHERE s.record_id = t.id) \
             OR EXISTS (SELECT 1 FROM \"account\" rls_parent WHERE rls_parent.id = t.\"account_ref\"))"
                .to_owned(),
            "(t.is_confidential = $7::boolean)".to_owned(),
        ];
        let names: Vec<String> = super::row_columns_named(&fragments).into_iter().collect();
        assert_eq!(
            names,
            [
                "account_ref",
                "id",
                "is_confidential",
                "organization_ref",
                "owner_ref",
                "owner_type"
            ]
        );
    }

    #[test]
    fn a_plan_s_row_estimate_is_read_from_its_top_node() {
        let plan =
            serde_json::json!([{ "Plan": { "Node Type": "Seq Scan", "Plan Rows": 250000.0 } }]);
        assert_eq!(super::plan_rows(&plan), 250_000);
        assert_eq!(super::plan_rows(&serde_json::json!([])), 0);
        assert!(super::plan_rows(&plan) >= super::EXACT_TOTAL_LIMIT);
    }

    use super::*;

    #[test]
    fn openapi_contract_keeps_query_v1_compatibility_points() {
        // P-api-contract Phase 0: re-expressed against the utoipa-generated
        // document instead of the retired hand-written `openapi/query-v1.json`
        // — same compatibility points the old golden test asserted, with one
        // disclosed, deliberate fidelity gap (see below) rather than a silent
        // drop.
        //
        // Phase 1 pointed this at this file's own fragment rather than the
        // whole-workspace document: these assertions are about the
        // `query/execute` contract specifically, and running them against the
        // merged document would make an unrelated crate's annotation able to
        // fail this test.
        let document: Value = serde_json::to_value(openapi_fragment())
            .expect("utoipa::openapi::OpenApi must serialize to JSON");
        assert_eq!(document["openapi"], "3.1.0");
        let request = &document["components"]["schemas"]["ExecuteQueryRequest"];
        assert_eq!(request["properties"]["page_size"]["maximum"], 200);
        // P-stored-query-containment phase 2 (D-126): flipped false -> cursor
        // mode is the default execution mode now; include_total: true is the
        // only way to get an exact COUNT(*) OVER() total.
        assert_eq!(request["properties"]["include_total"]["default"], false);
        assert!(document["paths"]["/api/v1/query/execute"]["post"]["responses"]["422"].is_object());
        // Disclosed Phase 0 gap (see `Filter`'s doc comment): the retired
        // hand file declared `op` as a JSON-schema `enum` of these 8
        // operators; this session did not reproduce that constraint via
        // utoipa's `schema_with` escape hatch (unverifiable builder-API call
        // without a compiler). Asserting the field exists and is a string
        // schema instead of asserting an `enum` array that isn't there yet —
        // tighten this back up once `schema_with` is added and compile-checked.
        let op_schema = &document["components"]["schemas"]["Filter"]["properties"]["op"];
        assert_eq!(op_schema["type"], "string");
        assert!(
            op_schema.get("enum").is_none(),
            "op enum constraint not yet reproduced (Phase 0 disclosed gap) — \
             update this assertion (and add schema_with) once it is, rather \
             than leaving a stale comment"
        );
    }

    #[test]
    fn only_a_plain_query_over_its_own_table_leaves_the_read_only_role() {
        use crate::query_spec::compile::fixtures::{attr, entity};
        use attome_core::FieldType;
        let audit = entity(
            1,
            "audit_header",
            vec![
                attr("operation", FieldType::Number, false),
                attr("user_email", FieldType::Text, true),
            ],
        );
        let runtime = |sql: &str| needs_runtime_pool(&audit, sql, false);

        assert!(runtime("SELECT id, user_email FROM audit_header"));
        assert!(runtime(
            r#"SELECT id FROM "audit_header" WHERE is_active = false"#
        ));
        assert!(runtime(
            r#"SELECT "id", user_email FROM audit_header
                WHERE operation = 1 ORDER BY created_at DESC, id"#
        ));
        assert!(runtime(
            "select id, user_email from audit_header where created_at >= NOW() - INTERVAL '7 days'"
        ));
        // Nothing the role lacks.
        assert!(!runtime("SELECT id, operation FROM audit_header"));
        // Another table, a second one, a credential, a subquery.
        assert!(!runtime("SELECT id, user_email FROM user_account"));
        assert!(!runtime(
            "SELECT user_email FROM audit_header , user_account"
        ));
        assert!(!runtime(
            "SELECT user_email FROM audit_header h JOIN user_account u ON true"
        ));
        assert!(!runtime(
            "SELECT user_email, password_hash FROM audit_header"
        ));
        assert!(!runtime(
            "SELECT user_email FROM audit_header WHERE id IN (SELECT id FROM user_account)"
        ));
        // A field under another name, which the field gate would not know; the
        // whole row; a function; a second table without a subquery or a join;
        // a name spelled in escapes; the real `FROM` behind a quoted one.
        for hidden in [
            "SELECT id, user_email AS operation FROM audit_header",
            "SELECT id, user_email operation FROM audit_header",
            "SELECT id, user_email || '' FROM audit_header",
            "SELECT id, user_email, audit_header FROM audit_header",
            "SELECT id, user_email FROM audit_header WHERE audit_header::text LIKE '%x%'",
            "SELECT id, lower(user_email) FROM audit_header",
            "SELECT id, user_email FROM audit_header UNION TABLE user_account",
            "SELECT id, user_email FROM audit_header WHERE operation = '1'EXCEPT TABLE user_account",
            r#"SELECT id, user_email FROM audit_header WHERE U&"p\0061ssword" = 'x'"#,
            r#"SELECT user_email, "a FROM audit_header WHERE " FROM user_account"#,
            "SELECT user_email FROM audit_header, user_account",
            "SELECT user_email from",
            "SELECT from audit_header",
            "DELETE FROM audit_header",
        ] {
            assert!(!runtime(hidden), "{hidden}");
        }
        // The engine's own list SQL is judged by the fields it reads only.
        assert!(needs_runtime_pool(
            &audit,
            "SELECT \"user_email\" FROM x",
            true
        ));
    }

    // `parameter_cast`'s own coverage moved to `attome_core::filter`
    // (C-15, M01 §7) — it's tested there now, next to the function itself.

    /// Every physical system column must have a `data_type`, or the
    /// enrichment loop leaves it at `build_columns`' `"text"` default and a
    /// filter on it emits e.g. `"owner_ref" = $1::text` against a `UUID`
    /// column — `operator does not exist: uuid = text`, a 500 on the grid.
    /// Keyed off `ALL_SYSTEM_COLS` rather than a copy of the list so a
    /// column added to `provision::table`'s `CREATE TABLE` fails here instead
    /// of silently reintroducing the bug.
    #[test]
    fn every_system_column_has_a_filterable_data_type() {
        for name in attome_core::ALL_SYSTEM_COLS {
            let data_type = system_column_data_type(name)
                .unwrap_or_else(|| panic!("system column {name} has no data_type mapping"));
            assert!(
                parameter_cast(data_type).is_some(),
                "system column {name} maps to {data_type}, which parameter_cast rejects"
            );
        }
    }

    /// The UUID system columns must not claim to be `lookup`s: both cast to
    /// `::uuid`, but `lookup` additionally promises the client a resolvable
    /// `lookup_target_entity` and a display-name join these denormalized
    /// pointers have no target for.
    #[test]
    fn uuid_system_columns_cast_to_uuid_without_claiming_to_be_lookups() {
        for name in [
            "id",
            "created_by",
            "modified_by",
            "organization_ref",
            "owner_ref",
        ] {
            assert_eq!(system_column_data_type(name), Some("uuid"), "{name}");
            assert_eq!(parameter_cast("uuid"), Some("uuid"));
        }
    }

    fn attr(logicalname: &str, field_type_int: i32) -> attome_core::AttrInfo {
        attome_core::AttrInfo {
            logicalname: logicalname.to_owned(),
            field_type_int,
            is_required: false,
            max_length: None,
            is_sensitive: false,
            is_write_restricted: false,
            is_sortable: true,
            is_filterable: true,
            lookup_entity_ref: None,
            on_target_delete: Default::default(),
            data_classification: Default::default(),
            sensitivity: Default::default(),
            sensitivity_confirmed: false,
            options: None,
        }
    }

    fn entity_meta(
        logicalname: &str,
        attrs: Vec<attome_core::AttrInfo>,
    ) -> attome_core::EntityMeta {
        attome_core::EntityMeta {
            entity_id: Uuid::nil(),
            logicalname: logicalname.to_owned(),
            attrs,
            is_append_only: false,
            primary_name_attribute: None,
        }
    }

    /// The regression: a seeded query has no `table_definition`, so every
    /// output column arrives as `"text"` and only the ones backed by an
    /// `attribute_info` row get corrected. The system columns have
    /// no such row by design, and used to stay `"text"` — this asserts the
    /// enrichment pass now types them from their physical shape.
    #[test]
    fn enrichment_types_system_columns_that_have_no_attribute_row() {
        let entity = entity_meta("note", vec![attr("title", 3)]);
        let mut columns = infer_columns(&[
            "title".to_owned(),
            "owner_ref".to_owned(),
            "organization_ref".to_owned(),
            "created_at".to_owned(),
            "is_active".to_owned(),
            "row_version".to_owned(),
        ]);

        enrich_columns_from_entity(&mut columns, &entity, |_| None);

        let of = |name: &str| {
            columns
                .iter()
                .find(|c| c.name == name)
                .unwrap_or_else(|| panic!("{name} missing"))
                .data_type
                .clone()
        };
        assert_eq!(of("title"), "text");
        assert_eq!(of("owner_ref"), "uuid");
        assert_eq!(of("organization_ref"), "uuid");
        assert_eq!(of("created_at"), "date");
        assert_eq!(of("is_active"), "bool");
        assert_eq!(of("row_version"), "number");
    }

    /// An entity that declares its own attribute named like a system column
    /// keeps the metadata-derived type — the fallback only fills a gap, it
    /// never overrides metadata.
    #[test]
    fn an_entity_attribute_still_wins_over_the_system_column_fallback() {
        let entity = entity_meta("custom", vec![attr("is_active", 3)]);
        let mut columns = infer_columns(&["is_active".to_owned()]);

        enrich_columns_from_entity(&mut columns, &entity, |_| None);

        assert_eq!(columns[0].data_type, "text");
    }

    // regression: "Pipeline value by stage" came back as three text columns,
    // so its chart had nothing to draw.
    #[test]
    fn a_worked_out_column_takes_its_type_from_the_rows() {
        let mut columns =
            infer_columns(&["stage", "value", "won", "phone", "empty", "mixed"].map(str::to_owned));
        type_columns_from_rows(
            &mut columns,
            &[
                serde_json::json!({ "stage": "proposal", "value": 1200.5, "won": false, "phone": "0501234567", "empty": null, "mixed": 1 }),
                serde_json::json!({ "stage": "won", "value": null, "won": true, "phone": null, "empty": null, "mixed": "one" }),
            ],
        );
        let types: Vec<&str> = columns.iter().map(|c| c.data_type.as_str()).collect();
        assert_eq!(types, ["text", "number", "bool", "text", "text", "text"]);
    }

    #[test]
    fn build_columns_reads_editor_snake_case_routing_definition() {
        let definition = serde_json::json!([{
            "name": "customer_name",
            "display_name": "Customer",
            "data_type": "string",
            "is_visible": true,
            "is_sortable": false,
            "is_searchable": true,
            "is_clickable": true,
            "route_template": "/customers/{{customer_id}}"
        }]);

        let columns = build_columns(Some(&definition), &["customer_name".to_owned()]);
        assert_eq!(columns.len(), 1);
        assert_eq!(columns[0].name, "customer_name");
        assert_eq!(columns[0].display_name, "Customer");
        assert!(columns[0].is_clickable);
        assert_eq!(columns[0].route_template, "/customers/{{customer_id}}");
        assert_eq!(
            table_definition_names(&definition),
            Some(vec!["customer_name".to_owned()])
        );
    }

    // `text_array_literal`'s own coverage moved to `attome_core::filter`
    // too, same reason.

    // ── QueryExecFilterSchema (C-15's per-caller adapter) ─────────────────

    fn column_def(name: &str, data_type: &str) -> ColumnDef {
        ColumnDef {
            name: name.to_owned(),
            display_name: name.to_owned(),
            data_type: data_type.to_owned(),
            is_visible: true,
            is_sortable: true,
            is_searchable: false,
            is_clickable: false,
            route_template: String::new(),
            lookup_target_entity: None,
            choice_styles: None,
        }
    }

    #[test]
    fn query_exec_filter_schema_cast_agrees_with_parameter_cast() {
        let columns = vec![column_def("amount", "number"), column_def("name", "text")];
        let multi_choice = std::collections::HashSet::new();
        let schema = QueryExecFilterSchema {
            columns: &columns,
            multi_choice: &multi_choice,
            hierarchies: std::collections::HashMap::new(),
            tag_scope: None,
            blind: None,
        };
        assert_eq!(FilterSchema::cast(&schema, "amount"), Ok("numeric"));
        assert_eq!(FilterSchema::cast(&schema, "name"), Ok("text"));
    }

    #[test]
    fn query_exec_filter_schema_rejects_a_field_not_in_the_column_list() {
        let columns = vec![column_def("amount", "number")];
        let multi_choice = std::collections::HashSet::new();
        let schema = QueryExecFilterSchema {
            columns: &columns,
            multi_choice: &multi_choice,
            hierarchies: std::collections::HashMap::new(),
            tag_scope: None,
            blind: None,
        };
        assert_eq!(
            FilterSchema::cast(&schema, "ssn"),
            Err(FieldCastError::Unknown)
        );
    }

    #[test]
    fn query_exec_filter_schema_reports_multi_choice_from_its_own_set() {
        let columns = vec![column_def("tags", "choice")];
        let multi_choice = std::collections::HashSet::from(["tags".to_owned()]);
        let schema = QueryExecFilterSchema {
            columns: &columns,
            multi_choice: &multi_choice,
            hierarchies: std::collections::HashMap::new(),
            tag_scope: None,
            blind: None,
        };
        assert!(FilterSchema::is_multi_choice(&schema, "tags"));
        assert!(!FilterSchema::is_multi_choice(&schema, "amount"));
    }
}

/// Property-based coverage for this file's pure filter/SQL-builder functions —
/// `P-verification-depth-hardening` (splits `P-enterprise-maturity-backlog`
/// item 1, triggered 2026-07-30), explicitly named by that item as one of the
/// two "query/policy compiler" surfaces to generalize (the other is
/// `attome-security`'s `rls_property.rs`, whose style this file follows). Kept
/// in-crate rather than an external `tests/*.rs` file because every function
/// under test here (`build_columns`, `table_definition_names`,
/// `QueryExecFilterSchema`) is module-private, per `testing`'s own
/// "pure logic → unit tests in-crate" rule.
///
/// C-15 (M01 §7) moved the proptests that were really about the *generic*
/// `Filter` grammar (`text_array_literal`'s round-trip, `filter_type`'s
/// cast-agreement/whitelist-rejection, `scalar_filter_value`/
/// `multi_choice_filter_values`) to `attome_core::filter::proptests`,
/// since the functions they exercise live there now — what's left here is
/// specific to this file's own `ColumnDef`/`table_definition` machinery.
///
/// Deliberately pure: zero I/O, no `DATABASE_URL`, no Redis, no running
/// server. **Verified 2026-08-24 (MAINT-10): 7 passed, 0 failed.** This
/// previously read "NOT verified against a real `cargo test` run in the
/// session that authored this file — no Rust toolchain available"
/// (`document/detailed-plans/P-verification-depth-hardening.md` §10 TODO 1);
/// the toolchain exists now and the proptests pass as written. Run with:
///
/// ```powershell
/// cargo test -p attome-records --lib query_exec::proptests
/// ```
/// B21-T3: the ICU collation Arabic text sorts by (alif before ba, hamza
/// forms and tatweel handled), present when PostgreSQL was built with ICU.
const ARABIC_COLLATION: &str = "ar-x-icu";

/// Whether this server's PostgreSQL has [`ARABIC_COLLATION`]; asked once and
/// kept for the process (a catalog fact that does not change while it runs).
/// A failed probe is not kept, so the next sort asks again; two first sorts
/// at once may both ask, which is harmless.
static ARABIC_COLLATION_AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

async fn arabic_collation_available(db: &DbPool) -> bool {
    if let Some(available) = ARABIC_COLLATION_AVAILABLE.get() {
        return *available;
    }
    let probe = sqlx::query_scalar::<_, bool>(attome_db::tagged_sql!(
        "query.execute",
        "SELECT EXISTS (SELECT 1 FROM pg_collation WHERE collname = $1)"
    ))
    .bind(ARABIC_COLLATION)
    .fetch_one(db)
    .await;
    match probe {
        Ok(available) => {
            if !available {
                tracing::debug!("no ICU Arabic collation; Arabic text sorts by the default one");
            }
            *ARABIC_COLLATION_AVAILABLE.get_or_init(|| available)
        }
        Err(e) => {
            tracing::warn!(error = %e, "could not look up the ICU Arabic collation");
            false
        }
    }
}

/// B21-T3: whether a BCP-47 tag is Arabic (`ar`, `ar-SA`, `ar_EG`).
fn is_arabic_locale(tag: &str) -> bool {
    let tag = tag.trim().to_ascii_lowercase();
    tag == "ar" || tag.starts_with("ar-") || tag.starts_with("ar_")
}

/// AA4-T2: the keyset page query over `base_sql`: `conds`, then, with a
/// cursor, the row comparison `(sort, id) > (cursor's sort, cursor id)`
/// whose cursor value is one scalar subquery looked up by id (AA4-T1), so
/// the planner can walk the sort index from the cursor and stop after the
/// page. `sort_col` is the quoted column, `sort_by` the sort expression
/// (with any collation), `next_param` the first free bind number: the
/// cursor id takes it when `has_cursor`, and the page size the one after.
/// `row_sql` is what each row becomes: `t.*`, or the columns a view keeps
/// (AA4-T8).
#[allow(clippy::too_many_arguments)]
pub fn build_cursor_sql(
    row_sql: &str,
    base_sql: &str,
    sort_col: &str,
    sort_by: &str,
    dir: &str,
    conds: &[String],
    next_param: usize,
    has_cursor: bool,
) -> String {
    if has_cursor {
        let cursor_param = next_param;
        let cursor_op = if dir == "DESC" { "<" } else { ">" };
        let mut cursor_conds = conds.to_vec();
        cursor_conds.push(format!(
            "({sort_by}, t.id) {cursor_op} (                    (SELECT c.{sort_col} FROM ({base_sql}) AS c WHERE c.id = ${cursor_param}),                    ${cursor_param}::uuid)"
        ));
        let cursor_where = format!("WHERE {}", cursor_conds.join(" AND "));
        let limit_param = cursor_param + 1;
        format!(
            "SELECT row_to_json({row_sql}) AS __row
                 FROM ({base_sql}) AS t
                 {cursor_where}
                 ORDER BY {sort_by} {dir}, t.id {dir}
                 LIMIT ${limit_param}"
        )
    } else {
        let where_sql = if conds.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conds.join(" AND "))
        };
        format!(
            "SELECT row_to_json({row_sql}) AS __row
             FROM ({base_sql}) AS t
             {where_sql}
             ORDER BY {sort_by} {dir}, t.id {dir}
             LIMIT ${next_param}"
        )
    }
}

/// B21-T3: a sort key, under `collation` when one is given.
fn sort_expr(column_sql: &str, collation: Option<&str>) -> String {
    match collation {
        Some(collation) => format!("{column_sql} COLLATE \"{collation}\""),
        None => column_sql.to_owned(),
    }
}

#[cfg(test)]
mod arabic_collation_tests {
    use super::*;

    #[test]
    fn arabic_collation_applies_to_arabic_locales_only() {
        for tag in ["ar", "ar-SA", "AR-eg", "ar_EG"] {
            assert!(is_arabic_locale(tag), "{tag}");
        }
        for tag in ["en-US", "fr", "arn", "", "a"] {
            assert!(!is_arabic_locale(tag), "{tag}");
        }
    }

    #[test]
    fn arabic_collation_sort_expression() {
        assert_eq!(
            sort_expr("\"name\"", Some(ARABIC_COLLATION)),
            "\"name\" COLLATE \"ar-x-icu\""
        );
        assert_eq!(sort_expr("t.\"name\"", None), "t.\"name\"");
    }
}

#[cfg(test)]
mod proptests {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        /// `QueryExecFilterSchema::cast` succeeds if and only if
        /// `parameter_cast` recognizes the column's `data_type` — for any
        /// data-type string (known or unknown) and any field name.
        /// Generalizes the hand-picked unit test's cases; the operator/
        /// multi-choice semantics downstream of a resolved cast are
        /// `attome_core::filter::compile`'s own property coverage now,
        /// not this file's.
        #[test]
        fn query_exec_filter_schema_cast_agrees_with_parameter_cast_for_any_data_type(
            data_type in prop_oneof![
                Just("number".to_owned()), Just("numeric".to_owned()), Just("decimal".to_owned()),
                Just("integer".to_owned()), Just("date".to_owned()), Just("datetime".to_owned()),
                Just("timestamp".to_owned()), Just("bool".to_owned()), Just("boolean".to_owned()),
                Just("choice".to_owned()), Just("lookup".to_owned()), Just("uuid".to_owned()),
                Just("text".to_owned()), Just("file".to_owned()), Just("string".to_owned()),
                "[a-z]{1,10}", // plausible-but-unrecognized data types too
            ],
            field in "[a-z_]{1,8}",
        ) {
            let columns = vec![ColumnDef {
                name: field.clone(),
                display_name: field.clone(),
                data_type: data_type.clone(),
                is_visible: true,
                is_sortable: true,
                is_searchable: false,
                is_clickable: false,
                route_template: String::new(),
                lookup_target_entity: None,
                choice_styles: None,
            }];
            let multi_choice = std::collections::HashSet::new();
            let schema = QueryExecFilterSchema { columns: &columns, multi_choice: &multi_choice, hierarchies: Default::default(), tag_scope: None, blind: None };
            prop_assert_eq!(
                FilterSchema::cast(&schema, &field).is_ok(),
                parameter_cast(&data_type).is_some()
            );
        }

        /// A field name absent from the column list is always rejected,
        /// regardless of what other columns are declared — the whitelist
        /// half of this adapter's contract (guidelines §4: identifiers only
        /// from validated metadata).
        #[test]
        fn query_exec_filter_schema_rejects_any_field_not_in_the_column_list(
            known_fields in prop::collection::vec("[a-z_]{1,8}", 0..4),
            probe in "[a-z_]{1,8}",
        ) {
            prop_assume!(!known_fields.contains(&probe));
            let columns: Vec<ColumnDef> = known_fields
                .into_iter()
                .map(|name| ColumnDef {
                    name,
                    display_name: String::new(),
                    data_type: "text".to_owned(),
                    is_visible: true,
                    is_sortable: true,
                    is_searchable: false,
                    is_clickable: false,
                    route_template: String::new(),
                    lookup_target_entity: None,
                    choice_styles: None,
                })
                .collect();
            let multi_choice = std::collections::HashSet::new();
            let schema = QueryExecFilterSchema { columns: &columns, multi_choice: &multi_choice, hierarchies: Default::default(), tag_scope: None, blind: None };
            prop_assert!(FilterSchema::cast(&schema, &probe).is_err());
        }

        /// `infer_columns` never surfaces the implicit `id` column and always
        /// surfaces every other distinct SQL output column, for any list of
        /// column names.
        #[test]
        fn infer_columns_excludes_id_and_includes_everything_else(
            cols in prop::collection::vec(prop_oneof![Just("id".to_owned()), "[a-z_]{1,8}"], 0..6),
        ) {
            let result = infer_columns(&cols);
            prop_assert!(result.iter().all(|c| c.name != "id"));
            for col in cols.iter().filter(|c| c.as_str() != "id") {
                prop_assert!(result.iter().any(|c| &c.name == col));
            }
        }

        /// `build_columns`/`table_definition_names` must never panic on an
        /// arbitrary JSON shape for `table_definition` — admin-authored
        /// metadata (guidelines §4) is validated before it reaches this path
        /// in production, but this function itself must degrade to its
        /// documented no-op/inferred-columns fallback rather than panic on a
        /// malformed or unexpected shape.
        #[test]
        fn build_columns_never_panics_on_arbitrary_table_definition_shape(
            td in prop_oneof![
                Just(serde_json::Value::Null),
                any::<bool>().prop_map(serde_json::Value::Bool),
                any::<i32>().prop_map(|n| serde_json::json!(n)),
                "[a-z]{0,8}".prop_map(serde_json::Value::String),
                Just(serde_json::json!([])),
                Just(serde_json::json!([{ "logicalName": "x" }])),
                Just(serde_json::json!({ "columns": [{ "logicalName": "y" }] })),
                Just(serde_json::json!({ "unrelated": true })),
            ],
            sql_cols in prop::collection::vec("[a-z_]{1,6}", 0..4),
        ) {
            let _ = table_definition_names(&td);
            let _ = build_columns(Some(&td), &sql_cols);
            let _ = build_columns(None, &sql_cols);
        }
    }
}

/// AA7-T7: MessagePack answers.
#[cfg(test)]
mod msgpack_tests {
    use super::*;

    #[test]
    fn msgpack_is_chosen_only_when_accept_asks_for_it() {
        let accept = |v: &str| {
            let mut h = axum::http::HeaderMap::new();
            h.insert(axum::http::header::ACCEPT, v.parse().expect("header"));
            wants_msgpack(&h)
        };
        assert!(accept("application/msgpack"));
        assert!(accept("application/json;q=0.5, application/x-msgpack"));
        assert!(!accept("application/json"));
        assert!(!accept("*/*"));
        assert!(!accept("application/msgpack;q=0"));
        assert!(!wants_msgpack(&axum::http::HeaderMap::new()));
    }

    #[test]
    fn msgpack_page_sends_attribute_names_once_and_round_trips() {
        let page = json!({
            "metadata": { "query_id": "q" },
            "data": {
                "columns": [{ "name": "id" }, { "name": "title" }],
                "records": [
                    { "id": "a", "title": "one", "extra": 1 },
                    { "id": "b" }
                ],
                "page": 1
            }
        });
        let packed = packed(page);
        assert_eq!(packed["data"]["fields"], json!(["id", "title", "extra"]));
        assert_eq!(
            packed["data"]["rows"],
            json!([["a", "one", 1], ["b", null, null]])
        );
        assert!(packed["data"].get("records").is_none());
        assert_eq!(packed["data"]["page"], 1);

        let bytes = rmp_serde::to_vec_named(&packed).expect("encode");
        let back: Value = rmp_serde::from_slice(&bytes).expect("decode");
        assert_eq!(back, packed);
    }
}

#[cfg(test)]
mod date_window_tests {
    use super::*;

    fn filter(field: &str, op: &str) -> Filter {
        Filter {
            field: field.into(),
            op: op.into(),
            value: Some(Value::String("2026-10-01T00:00:00Z".into())),
        }
    }

    /// A1-T6: a bound on created_at, in the filters or the query's own
    /// WHERE clause, is a window; anything else is not.
    #[test]
    fn high_volume_query_requires_window() {
        let plain = "SELECT id FROM \"event\" WHERE is_active = true";
        assert!(!names_date_window(&[], plain));
        assert!(!names_date_window(&[filter("status", "eq")], plain));
        assert!(!names_date_window(
            &[filter("created_at", "is_not_null")],
            plain
        ));
        assert!(names_date_window(&[filter("created_at", "gte")], plain));
        assert!(names_date_window(
            &[],
            "SELECT id FROM \"event\" WHERE created_at >= now() - interval '7 days'"
        ));
        // Selecting the column is not a window.
        assert!(!names_date_window(
            &[],
            "SELECT id, created_at FROM \"event\" WHERE is_active = true"
        ));
        let now = chrono::DateTime::parse_from_rfc3339("2026-10-30T00:00:00Z")
            .map(|d| d.with_timezone(&chrono::Utc))
            .unwrap_or_default();
        let window = default_date_window(now);
        assert_eq!(window.field, "created_at");
        assert_eq!(window.op, "gte");
        assert_eq!(
            window.value,
            Some(Value::String("2026-09-30T00:00:00+00:00".into()))
        );
        assert!(names_date_window(&[window], plain));
    }
}
