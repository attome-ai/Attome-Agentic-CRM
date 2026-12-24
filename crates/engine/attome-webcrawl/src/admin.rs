//! K6-T10: what the webcrawl admin routes do beyond adding and crawling a
//! source, kept out of the handlers (guidelines §1): who may manage a
//! source, changing its settings under its row version, its run history and
//! the knowledge items its changes left for review.
//!
//! **Who.** An administrator of the Integrations area, as before, or a
//! knowledge manager: whoever may update knowledge data sources (the
//! Knowledge Manager role template, `attome-security`), since a crawl target
//! is how a website becomes a knowledge source. Reading needs
//! `knowledge_data_source.read`. Two settings stay with administrators: the
//! intranet host a source may reach (`allow_host`, K6-T8) and the credential
//! it signs in with, because they open private addresses and secrets.

use attome_core::EngineState;
use attome_security::SecurityContextExt;
use attome_server::authz::AdminArea;
use attome_server::security::SecurityContext;
use attome_types::{AppError, OnePageQuery, PaginatedResponse};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::model::{
    CreateTargetBody, MAX_DEPTH, MIN_DEPTH, PAGES_SQL, PageListItem, TARGET_COLUMNS, TargetListItem,
};

/// What a caller wants to do with crawl sources.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Read,
    Manage,
}

/// Whether `ctx` may read or manage crawl sources.
pub fn authorize(ctx: &SecurityContext, access: Access) -> Result<(), AppError> {
    if AdminArea::Integrations.held_by(ctx) {
        return Ok(());
    }
    let action = match access {
        Access::Read => "read",
        Access::Manage => "update",
    };
    ctx.require("knowledge_data_source", action)
        .map_err(|_| AppError::Forbidden)
}

/// Whether this installation crawls at all, and how far one crawl goes.
#[derive(Debug, Clone, Copy, Serialize, ToSchema)]
pub struct CrawlStatus {
    /// `webcrawl.enabled`: sites can be added and crawled.
    pub enabled: bool,
    /// The most pages one crawl reads (`webcrawl.max_pages`).
    pub max_pages: u32,
    /// How many levels a new site is read when none are chosen
    /// (`webcrawl.max_depth`).
    pub max_depth: u32,
}

/// What the configuration says about crawling.
pub fn status(state: &EngineState, ctx: &SecurityContext) -> Result<CrawlStatus, AppError> {
    authorize(ctx, Access::Read)?;
    let config = &state.base.config.webcrawl;
    Ok(CrawlStatus {
        enabled: config.enabled,
        max_pages: config.max_pages,
        max_depth: config.max_depth,
    })
}

/// The sites, the newest first, each with how many of its items wait for a
/// decision.
pub async fn targets(
    state: &EngineState,
    ctx: &SecurityContext,
    page: &OnePageQuery,
) -> Result<PaginatedResponse<TargetListItem>, AppError> {
    authorize(ctx, Access::Read)?;
    let db = &state.base.db;
    let window = page.window();
    let mut items: Vec<TargetListItem> = sqlx::query_as(&format!(
        "SELECT {TARGET_COLUMNS} FROM webcrawl_target WHERE is_deleted = FALSE \
          ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2"
    ))
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM webcrawl_target WHERE is_deleted = FALSE")
            .fetch_one(db)
            .await
            .map_err(AppError::internal)?;
    count_pages(state, &mut items).await?;
    Ok(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    ))
}

/// One site.
pub async fn target(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
) -> Result<TargetListItem, AppError> {
    authorize(ctx, Access::Read)?;
    let item: Option<TargetListItem> = sqlx::query_as(&format!(
        "SELECT {TARGET_COLUMNS} FROM webcrawl_target WHERE id = $1 AND is_deleted = FALSE"
    ))
    .bind(id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut found = vec![item.ok_or(AppError::NotFound)?];
    count_pages(state, &mut found).await?;
    found.pop().ok_or(AppError::NotFound)
}

async fn count_pages(state: &EngineState, items: &mut [TargetListItem]) -> Result<(), AppError> {
    let ids: Vec<Uuid> = items.iter().map(|item| item.id).collect();
    let counts = crate::import::page_counts(state, &ids).await?;
    for item in items {
        if let Some(count) = counts.iter().find(|count| count.target_ref == item.id) {
            item.pages_found = count.found;
            item.pages_imported = count.imported;
            item.to_review = count.to_review;
        }
    }
    Ok(())
}

/// A site's pages, by their addresses.
pub async fn pages(
    db: &attome_db::DbPool,
    ctx: &SecurityContext,
    id: Uuid,
) -> Result<Vec<PageListItem>, AppError> {
    authorize(ctx, Access::Read)?;
    require_target(db, id).await?;
    sqlx::query_as(PAGES_SQL)
        .bind(id)
        .fetch_all(db)
        .await
        .map_err(AppError::internal)
}

/// The most characters of a page's text one answer carries.
const MAX_TEXT_CHARS: usize = 100_000;

/// What the crawler kept of a page, and how its knowledge item differs.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PageText {
    pub id: Uuid,
    pub url_path: String,
    pub title: Option<String>,
    pub language: Option<String>,
    /// The text that goes into the knowledge base, at most 100,000 characters.
    pub text: String,
    /// Whether the page holds more than `text`.
    pub cut: bool,
    /// The item it became; left out when the caller may not read it.
    pub item: Option<PageItem>,
}

/// How a page's knowledge item differs from the page.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct PageItem {
    pub id: Uuid,
    pub title: Option<String>,
    /// Lines the page has and the item does not, at most 50.
    pub added: Vec<String>,
    /// Lines the item has and the page does not, at most 50.
    pub removed: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct TextRow {
    url_path: String,
    title: Option<String>,
    language: Option<String>,
    text: Option<String>,
    item: Option<Uuid>,
}

/// The text of one page of a site; not found while it has none.
pub async fn page_text(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
    page_id: Uuid,
) -> Result<PageText, AppError> {
    authorize(ctx, Access::Read)?;
    let row: Option<TextRow> = sqlx::query_as(
        "SELECT p.url_path, p.title, p.language, \
                NULLIF(p.imported_data_item_ref, '00000000-0000-0000-0000-000000000000') AS item, \
                COALESCE(p.content, (SELECT x.content_text FROM upload_session s \
                    JOIN document_text x ON x.file_key = s.final_key \
                   WHERE s.id = p.document_session_id AND s.status = 'clean')) AS text \
           FROM webcrawl_page p JOIN webcrawl_target t ON t.id = p.target_ref \
          WHERE p.id = $2 AND t.id = $1 AND p.is_deleted = FALSE AND t.is_deleted = FALSE",
    )
    .bind(id)
    .bind(page_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some(TextRow {
        url_path,
        title,
        language,
        text: Some(text),
        item,
    }) = row
    else {
        return Err(AppError::NotFound);
    };
    let item = match item {
        Some(item) => {
            match attome_records::entity_crud::read_record(state, ctx, crate::import::ITEM, item)
                .await
            {
                Ok(record) => {
                    let of = |field: &str| record.data().get(field).and_then(|v| v.as_str());
                    let (added, removed) =
                        crate::crawl::text_diff(of("text").unwrap_or_default(), &text);
                    Some(PageItem {
                        id: item,
                        title: of("title").map(str::to_owned),
                        added,
                        removed,
                    })
                }
                // Not theirs to see, or gone: the page can still be read.
                Err(AppError::Forbidden | AppError::NotFound) => None,
                Err(error) => return Err(error),
            }
        }
        None => None,
    };
    let shown: String = text.chars().take(MAX_TEXT_CHARS).collect();
    Ok(PageText {
        id: page_id,
        url_path,
        title,
        language,
        cut: shown.len() < text.len(),
        text: shown,
        item,
    })
}

/// A source's settings to change; each one left out keeps its value.
#[derive(Debug, Default, Deserialize, ToSchema)]
pub struct UpdateTargetBody {
    #[serde(default)]
    pub max_depth: Option<i32>,
    #[serde(default)]
    pub include_patterns: Option<String>,
    #[serde(default)]
    pub exclude_patterns: Option<String>,
    #[serde(default)]
    pub languages: Option<Vec<String>>,
    #[serde(default)]
    pub import_mode: Option<String>,
    #[serde(default)]
    pub schedule: Option<String>,
    #[serde(default)]
    pub sitemap_url: Option<String>,
    #[serde(default)]
    pub watch_only: Option<bool>,
    /// Administrators only.
    #[serde(default)]
    pub allow_host: Option<String>,
    /// Administrators only.
    #[serde(default)]
    pub credential_ref: Option<String>,
}

impl UpdateTargetBody {
    /// The same checks a new source's settings get, and the two settings
    /// only an administrator changes. Pure.
    pub fn validate(&self, admin: bool) -> Result<(), AppError> {
        if !admin && (self.allow_host.is_some() || self.credential_ref.is_some()) {
            return Err(AppError::Forbidden);
        }
        if self
            .max_depth
            .is_some_and(|d| !(MIN_DEPTH..=MAX_DEPTH).contains(&d))
        {
            return Err(AppError::Validation(format!(
                "max_depth must be {MIN_DEPTH} to {MAX_DEPTH}"
            )));
        }
        CreateTargetBody {
            url: String::new(),
            max_depth: self.max_depth,
            include_patterns: self.include_patterns.clone(),
            exclude_patterns: self.exclude_patterns.clone(),
            languages: self.languages.clone(),
            import_mode: self.import_mode.clone(),
            schedule: self.schedule.clone(),
            sitemap_url: self.sitemap_url.clone(),
            watch_only: self.watch_only,
            allow_host: self.allow_host.clone(),
            credential_ref: self.credential_ref.clone(),
        }
        .validate_settings()
        .map_err(AppError::Validation)
    }
}

/// Changes `id`'s settings when its row version is still `expected`:
/// `NotFound` for no such source, `VersionConflict` for a stale version. The
/// source works for whoever saved its settings last, so nobody can have a
/// crawl do with another person's rights what they may not do themselves.
pub async fn update_target(
    state: &EngineState,
    ctx: &SecurityContext,
    id: Uuid,
    expected: i64,
    body: &UpdateTargetBody,
) -> Result<TargetListItem, AppError> {
    authorize(ctx, Access::Manage)?;
    body.validate(AdminArea::Integrations.held_by(ctx))?;
    let db = &state.base.db;
    let updated: Option<Uuid> = sqlx::query_scalar(
        "UPDATE webcrawl_target \
            SET max_depth = COALESCE($3, max_depth), \
                include_patterns = COALESCE($4, include_patterns), \
                exclude_patterns = COALESCE($5, exclude_patterns), \
                languages = COALESCE($6, languages), \
                import_mode = COALESCE($7, import_mode), \
                schedule = COALESCE($8, schedule), \
                sitemap_url = COALESCE($9, sitemap_url), \
                watch_only = COALESCE($10, watch_only), \
                allow_host = COALESCE($11, allow_host), \
                credential_ref = COALESCE($12, credential_ref), \
                acts_as = $13, row_version = row_version + 1, updated_at = NOW() \
          WHERE id = $1 AND is_deleted = FALSE AND row_version = $2 \
         RETURNING id",
    )
    .bind(id)
    .bind(expected)
    .bind(body.max_depth.and_then(|d| i16::try_from(d).ok()))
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
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    if updated.is_some() {
        return target(state, ctx, id).await;
    }
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM webcrawl_target WHERE id = $1 AND is_deleted = FALSE)",
    )
    .bind(id)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    Err(if exists {
        AppError::VersionConflict
    } else {
        AppError::NotFound
    })
}

/// One crawl of a source.
#[derive(Debug, Clone, sqlx::FromRow, Serialize, ToSchema)]
pub struct RunItem {
    pub id: Uuid,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    /// `running | completed | failed`.
    pub status: String,
    pub pages_found: i32,
    pub items_imported: i32,
    pub items_updated: i32,
    /// Items an editor published that the site changed, waiting for review.
    pub items_flagged: i32,
    /// Why it failed, or what it left undone: a code, as a target's
    /// `last_error`.
    pub error: Option<String>,
}

async fn require_target(db: &attome_db::DbPool, id: Uuid) -> Result<(), AppError> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM webcrawl_target WHERE id = $1 AND is_deleted = FALSE)",
    )
    .bind(id)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    if exists {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

/// `id`'s runs, newest first.
pub async fn runs(
    db: &attome_db::DbPool,
    ctx: &SecurityContext,
    id: Uuid,
    page: &OnePageQuery,
) -> Result<PaginatedResponse<RunItem>, AppError> {
    authorize(ctx, Access::Read)?;
    require_target(db, id).await?;
    let window = page.window();
    let items: Vec<RunItem> = sqlx::query_as(
        "SELECT id, started_at, finished_at, status, pages_found, items_imported, \
                items_updated, items_flagged, error \
           FROM webcrawl_run WHERE target_id = $1 \
          ORDER BY started_at DESC, id DESC LIMIT $2 OFFSET $3",
    )
    .bind(id)
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM webcrawl_run WHERE target_id = $1")
        .bind(id)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
    Ok(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    ))
}

/// A knowledge item a recrawl changed under its editor, waiting for review.
#[derive(Debug, Clone, sqlx::FromRow, Serialize, ToSchema)]
pub struct ChangeItem {
    pub page_id: Uuid,
    pub url_path: String,
    pub item_id: Uuid,
    pub title: Option<String>,
    pub version: Option<i32>,
    pub changed_at: DateTime<Utc>,
}

/// `id`'s imported items flagged `needs_review` by a recrawl (K6-T4), oldest
/// change first. Read through the row's JSON, so a deployment whose items
/// lack the K6-T4 fields lists nothing rather than failing.
pub async fn changes(
    db: &attome_db::DbPool,
    ctx: &SecurityContext,
    id: Uuid,
    page: &OnePageQuery,
) -> Result<PaginatedResponse<ChangeItem>, AppError> {
    authorize(ctx, Access::Read)?;
    require_target(db, id).await?;
    let window = page.window();
    const FROM: &str = "FROM webcrawl_page p \
           JOIN knowledge_data_item k ON k.id = p.imported_data_item_ref \
          WHERE p.target_ref = $1 AND p.is_deleted = FALSE \
            AND (to_jsonb(k) ->> 'needs_review') = 'true' AND k.is_active IS NOT FALSE";
    let items: Vec<ChangeItem> = sqlx::query_as(&format!(
        "SELECT p.id AS page_id, p.url_path, k.id AS item_id, k.title, \
                (to_jsonb(k) ->> 'version')::numeric::int4 AS version, p.updated_at AS changed_at \
         {FROM} ORDER BY p.updated_at, p.id LIMIT $2 OFFSET $3"
    ))
    .bind(id)
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let total: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) {FROM}"))
        .bind(id)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
    Ok(PaginatedResponse::new(
        items,
        total,
        window.page,
        window.page_size,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_administrator_opens_hosts_or_credentials() {
        let host = UpdateTargetBody {
            allow_host: Some("intranet.local".into()),
            ..Default::default()
        };
        assert!(matches!(host.validate(false), Err(AppError::Forbidden)));
        assert!(host.validate(true).is_ok());
        let schedule = UpdateTargetBody {
            schedule: Some("weekly".into()),
            ..Default::default()
        };
        assert!(schedule.validate(false).is_ok());
        let bad = UpdateTargetBody {
            schedule: Some("hourly".into()),
            ..Default::default()
        };
        assert!(matches!(bad.validate(false), Err(AppError::Validation(_))));
        let deep = UpdateTargetBody {
            max_depth: Some(MAX_DEPTH + 1),
            ..Default::default()
        };
        assert!(deep.validate(true).is_err());
    }
}
