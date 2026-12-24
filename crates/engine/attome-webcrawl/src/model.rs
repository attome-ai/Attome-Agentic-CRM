//! Wire DTOs and row shapes for the Web Crawling admin surface
//! (`attome-api/src/webcrawl_admin.rs`) and the crawl job (`crate::crawl`).

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Clone, sqlx::FromRow, Serialize, ToSchema)]
pub struct TargetListItem {
    pub id: Uuid,
    pub url: String,
    /// `pending | crawling | completed | failed`.
    pub status: String,
    pub max_depth: i16,
    /// The pages its crawls found.
    #[sqlx(default)]
    pub pages_found: i64,
    /// Those of them that are in the knowledge base.
    #[sqlx(default)]
    pub pages_imported: i64,
    /// Why the last crawl failed, or what a completed one left undone, as a
    /// code (a number the reader needs follows a colon). Failed: `address`,
    /// `no_such_site`, `private_address`, `redirects`, `too_large:<bytes>`,
    /// `timeout`, `no_answer`, `http:<status>`, `robots`, `credential`,
    /// `client`, `interrupted`. Completed: `page_limit:<most>`,
    /// `errors_in_a_row:<how many>`, `sitemap`, `no_right`, `not_taken_in`.
    pub last_error: Option<String>,
    pub last_crawled_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    /// K6-T1: path patterns to crawl, one glob per line (empty: everything).
    pub include_patterns: String,
    /// K6-T1: path patterns to skip, one glob per line.
    pub exclude_patterns: String,
    /// K6-T1: `ar` and/or `en`; empty keeps every language.
    pub languages: Vec<String>,
    /// K6-T1: `review` (a person selects pages) or `automatic`.
    pub import_mode: String,
    /// K6-T1: `manual | daily | weekly`.
    pub schedule: String,
    pub sitemap_url: Option<String>,
    /// K6-T1: watch for changes and report them, import nothing.
    pub watch_only: bool,
    /// K6-T1: the one intranet host this source may reach (K6-T8); empty
    /// keeps every private address refused.
    pub allow_host: String,
    /// K6-T1: reference to the credential the crawl signs in with.
    pub credential_ref: Option<String>,
    /// K6-T10: the version of the settings, sent back as `If-Match` to
    /// change them. A crawl does not raise it.
    pub row_version: i64,
    /// The knowledge source its pages go to, once one went in.
    pub data_source_ref: Option<Uuid>,
    /// The person it works for: pages become items with their rights. Whoever
    /// saves the settings takes it over.
    pub acts_as: Uuid,
    /// How many of its items wait for a decision, because the site changed a
    /// text somebody had published.
    #[sqlx(default)]
    pub to_review: i64,
}

/// The `webcrawl_target` columns a [`TargetListItem`] reads, in its order.
pub const TARGET_COLUMNS: &str = "id, url, status, max_depth, \
     last_error, last_crawled_at, created_at, include_patterns, exclude_patterns, languages, \
     import_mode, schedule, sitemap_url, watch_only, allow_host, credential_ref, row_version, \
     data_source_ref, COALESCE(acts_as, created_by) AS acts_as";

#[derive(Debug, Clone, sqlx::FromRow, Serialize, ToSchema)]
pub struct PageListItem {
    pub id: Uuid,
    pub url_path: String,
    pub parent_path: Option<String>,
    pub depth: i32,
    /// What the page calls itself, which its item is called too.
    pub title: Option<String>,
    pub size_bytes: Option<i32>,
    /// `pending | crawled | failed | document` (a linked PDF, Word or Excel
    /// file, which its own job fetches).
    pub status: String,
    /// Why it could not be read, as a code (see a target's `last_error`).
    pub fault: Option<String>,
    /// Whether there is a text to take into the knowledge base.
    pub has_text: bool,
    /// Where a linked file is in the upload pipeline: `pending | uploaded |
    /// scanning | clean | rejected | expired`; `None` before it is fetched.
    pub file_status: Option<String>,
    /// How many complete crawls in a row did not find it any more.
    pub missing_count: i32,
    /// The page with the same text that is in the knowledge base in its place
    /// (K6-T7).
    pub alias_of: Option<Uuid>,
    /// The knowledge item it became, while there is one.
    pub imported_data_item_ref: Option<Uuid>,
    /// Where that item stands: `draft | published | expired`; `None` counts
    /// as a draft.
    pub item_state: Option<String>,
    /// K6-T11: `ar`, `en` or another language the page declared; `None`
    /// before it is crawled.
    pub language: Option<String>,
}

/// The pages of one target, for a [`PageListItem`] each.
pub(crate) const PAGES_SQL: &str = "SELECT p.id, p.url_path, p.parent_path, p.depth, p.title, \
        p.size_bytes, p.status, p.fault, p.missing_count, p.language, s.status AS file_status, \
        k.id AS imported_data_item_ref, k.lifecycle::text AS item_state, \
        CASE WHEN EXISTS (SELECT 1 FROM webcrawl_page o \
                 JOIN knowledge_data_item i ON i.id = o.imported_data_item_ref \
                                           AND i.is_active IS DISTINCT FROM false \
                WHERE o.id = p.alias_of) THEN p.alias_of END AS alias_of, \
        (p.content IS NOT NULL OR COALESCE(s.status = 'clean', FALSE) AND EXISTS ( \
            SELECT 1 FROM document_text x WHERE x.file_key = s.final_key)) AS has_text \
   FROM webcrawl_page p LEFT JOIN upload_session s ON s.id = p.document_session_id \
   LEFT JOIN knowledge_data_item k ON k.id = p.imported_data_item_ref \
                                  AND k.is_active IS DISTINCT FROM false \
  WHERE p.target_ref = $1 AND p.is_deleted = FALSE \
  ORDER BY p.url_path";

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateTargetBody {
    pub url: String,
    /// Defaults to `config.webcrawl.max_depth` (6) when omitted; clamped to
    /// `MIN_DEPTH..=MAX_DEPTH` regardless of what's requested.
    #[serde(default)]
    pub max_depth: Option<i32>,
    /// K6-T1 source settings; each one omitted keeps its default (or, on a
    /// re-submitted URL, the value the target already has).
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
    #[serde(default)]
    pub allow_host: Option<String>,
    #[serde(default)]
    pub credential_ref: Option<String>,
}

impl CreateTargetBody {
    /// K6-T1: refuses a setting outside its allowed values, with the reason.
    pub fn validate_settings(&self) -> Result<(), String> {
        fn one_of(field: &str, value: Option<&str>, allowed: &[&str]) -> Result<(), String> {
            match value {
                Some(v) if !allowed.contains(&v) => {
                    Err(format!("{field} must be one of {}", allowed.join(", ")))
                }
                _ => Ok(()),
            }
        }
        one_of(
            "import_mode",
            self.import_mode.as_deref(),
            &["review", "automatic"],
        )?;
        one_of(
            "schedule",
            self.schedule.as_deref(),
            &["manual", "daily", "weekly"],
        )?;
        if let Some(languages) = &self.languages
            && languages.iter().any(|l| l != "ar" && l != "en")
        {
            return Err("languages may only hold ar and en".into());
        }
        if let Some(host) = &self.allow_host
            && (host.len() > 253
                || host.contains(['/', ':', '@'])
                || host.chars().any(char::is_whitespace))
        {
            return Err("allow_host must be one bare host name".into());
        }
        for (field, patterns) in [
            ("include_patterns", &self.include_patterns),
            ("exclude_patterns", &self.exclude_patterns),
        ] {
            if patterns.as_ref().is_some_and(|p| p.len() > 10_000) {
                return Err(format!("{field} is too long"));
            }
        }
        Ok(())
    }
}

/// Per-crawl depth bounds — `max_pages` already caps total work regardless
/// of depth, so this range exists to reject nonsensical input, not to bound
/// crawl cost.
pub const MIN_DEPTH: i32 = 1;
pub const MAX_DEPTH: i32 = 20;

#[cfg(test)]
mod source_settings {
    use super::CreateTargetBody;

    fn body(json: &str) -> CreateTargetBody {
        serde_json::from_str(json).unwrap_or_else(|e| panic!("{json}: {e}"))
    }

    #[test]
    fn old_bodies_still_deserialize_with_no_settings() {
        let b = body(r#"{"url": "https://example.com"}"#);
        assert!(b.schedule.is_none() && b.languages.is_none());
        assert_eq!(b.validate_settings(), Ok(()));
    }

    #[test]
    fn settings_outside_their_values_are_refused() {
        assert!(
            body(r#"{"url": "x", "schedule": "hourly"}"#)
                .validate_settings()
                .is_err()
        );
        assert!(
            body(r#"{"url": "x", "languages": ["fr"]}"#)
                .validate_settings()
                .is_err()
        );
        assert!(
            body(r#"{"url": "x", "allow_host": "http://intranet"}"#)
                .validate_settings()
                .is_err()
        );
        assert_eq!(
            body(r#"{"url": "x", "languages": ["ar", "en"], "schedule": "weekly", "allow_host": "intranet.local"}"#)
                .validate_settings(),
            Ok(())
        );
    }
}

#[derive(Debug, Deserialize, ToSchema)]
#[schema(as = CrawlImportBody)]
pub struct ImportBody {
    pub page_ids: Vec<Uuid>,
    /// Publishes their items, so that search and agents find them; otherwise
    /// new items are drafts. An automatic source always publishes.
    #[serde(default)]
    pub publish: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ImportResult {
    pub data_source_ref: Uuid,
    pub imported_count: i64,
    /// K6-T4: imported pages whose changed text replaced their item's, as
    /// its next version, or whose item was published.
    pub updated_count: i64,
    /// K6-T7: new pages with the same text as an imported page, kept as its
    /// alias instead of a second item.
    pub aliased_count: i64,
}
