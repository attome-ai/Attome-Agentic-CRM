//! The reference graph (roadmap Y1-T4): every object's outgoing references,
//! replaced on each save in the save's own transaction, in the existing
//! `metadata_reference` table.
//!
//! A metadata-model target is written as `to_entity = '<kind>:<object id>'`
//! with an empty `to_attribute` (migration 0012), so the table's unique
//! `(from_kind, from_ref, to_entity, to_attribute)` index still holds one row
//! per source and target.
//!
//! [`record_links`] is the table's one writer: the queries, flows, dashboards
//! and metrics of the engines above come through it too (`attome_core::lineage`).
//!
//! A reference to an object that does not exist is *dangling*. It does not
//! block saving a draft (the target may be created next); publishing refuses
//! it (Y1-T5).

use attome_db::ident::quote_ident;
use attome_db::{DbPool, Tx};
use attome_types::{AppError, OnePageQuery, PaginatedResponse};
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::KindRegistry;
use crate::identity::{ObjectId, ObjectRef};
use crate::kind::{Issue, RefMode, Reference};

impl RefMode {
    /// The stored value.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Reads => "reads",
            Self::Writes => "writes",
            Self::Triggers => "triggers",
        }
    }
}

/// The stored target of a reference to a metadata-model object.
pub fn target_key(target: &ObjectRef) -> String {
    format!("{}:{}", target.kind, target.id)
}

/// One link a definition makes: what it uses, and how.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// `entity`, or `metric` with the metric's id in `to_ref`.
    pub to_kind: &'static str,
    pub to_ref: Option<Uuid>,
    /// An entity's name, or `<kind>:<id>` of a metadata object or another
    /// definition.
    pub to_entity: String,
    /// One of the entity's attributes; empty for the whole.
    pub to_attribute: String,
    /// `reads`, `writes`, `derives` or `triggers`.
    pub edge_kind: &'static str,
    /// `parsed`, or `entity_only` when the definition could not be read.
    pub confidence: &'static str,
}

/// Takes away the links with these ids and answers how many there were. Each
/// stays in `lineage_edge_history` with the time it was replaced, so the graph
/// can still be read as it stood on an earlier day; one that was made in this
/// very transaction never stood on any.
pub async fn retire_links(conn: &mut PgConnection, ids: &[Uuid]) -> Result<i64, AppError> {
    const COLUMNS: &str = "from_kind, from_ref, from_label, to_kind, to_ref, to_entity, \
         to_attribute, edge_kind, confidence";
    if ids.is_empty() {
        return Ok(0);
    }
    sqlx::query_scalar(&format!(
        "WITH gone AS ( \
             DELETE FROM metadata_reference WHERE id = ANY($1) RETURNING {COLUMNS}, created_at \
         ), kept AS ( \
             INSERT INTO lineage_edge_history ({COLUMNS}, written_at, replaced_at) \
             SELECT {COLUMNS}, created_at, now() FROM gone WHERE created_at < now() \
         ) \
         SELECT count(*) FROM gone"
    ))
    .bind(ids)
    .fetch_one(conn)
    .await
    .map_err(AppError::internal)
}

/// Makes `links` what `(from_kind, from_ref)` uses, in the save's own
/// transaction: every definition's links are written here.
///
/// A link that stays keeps the day it was made. One that is gone, or is used
/// differently now, goes to the history ([`retire_links`]). A link a
/// person documented by hand is not the definition's to take away: it stays.
pub async fn record_links(
    tx: &mut Tx<'_>,
    from_kind: &str,
    from_ref: Uuid,
    from_label: &str,
    links: &[Link],
) -> Result<(), AppError> {
    // One row per target: the first one named.
    let mut seen = std::collections::BTreeSet::new();
    let links: Vec<&Link> = links
        .iter()
        .filter(|l| seen.insert((l.to_entity.as_str(), l.to_attribute.as_str())))
        .collect();
    let entities: Vec<String> = links.iter().map(|l| l.to_entity.clone()).collect();
    let attributes: Vec<String> = links.iter().map(|l| l.to_attribute.clone()).collect();
    let edge_kinds: Vec<String> = links.iter().map(|l| l.edge_kind.to_owned()).collect();
    let confidences: Vec<String> = links.iter().map(|l| l.confidence.to_owned()).collect();
    let to_kinds: Vec<String> = links.iter().map(|l| l.to_kind.to_owned()).collect();
    let to_refs: Vec<Option<Uuid>> = links.iter().map(|l| l.to_ref).collect();
    // Locked until they go: the rename of a field writes to these rows too.
    let gone: Vec<Uuid> = sqlx::query_scalar(
        "SELECT r.id FROM metadata_reference r \
          WHERE r.from_kind = $1 AND r.from_ref = $2 AND r.confidence <> 'hand' \
            AND NOT EXISTS ( \
                SELECT 1 FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) \
                         AS n(to_entity, to_attribute, edge_kind, confidence) \
                 WHERE n.to_entity = r.to_entity AND n.to_attribute = r.to_attribute \
                   AND n.edge_kind = r.edge_kind AND n.confidence = r.confidence) \
            FOR UPDATE",
    )
    .bind(from_kind)
    .bind(from_ref)
    .bind(&entities)
    .bind(&attributes)
    .bind(&edge_kinds)
    .bind(&confidences)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    retire_links(tx, &gone).await?;
    sqlx::query(
        "INSERT INTO metadata_reference \
             (from_kind, from_ref, from_label, to_entity, to_attribute, edge_kind, confidence, \
              to_kind, to_ref) \
         SELECT $1, $2, $3, n.to_entity, n.to_attribute, n.edge_kind, n.confidence, n.to_kind, \
                n.to_ref \
           FROM unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::uuid[]) \
                AS n(to_entity, to_attribute, edge_kind, confidence, to_kind, to_ref) \
         ON CONFLICT (from_kind, from_ref, to_entity, to_attribute) DO UPDATE \
            SET from_label = EXCLUDED.from_label \
          WHERE metadata_reference.from_label <> EXCLUDED.from_label",
    )
    .bind(from_kind)
    .bind(from_ref)
    .bind(from_label)
    .bind(&entities)
    .bind(&attributes)
    .bind(&edge_kinds)
    .bind(&confidences)
    .bind(&to_kinds)
    .bind(&to_refs)
    .execute(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Replaces `source`'s outgoing references with `refs`, in `tx`.
pub async fn replace_references(
    tx: &mut Tx<'_>,
    source: &ObjectRef,
    refs: &[Reference],
) -> Result<(), AppError> {
    let links: Vec<Link> = refs
        .iter()
        .map(|reference| Link {
            to_kind: "entity",
            to_ref: None,
            to_entity: target_key(&reference.target),
            to_attribute: String::new(),
            // A target named more than once: the strongest use counts
            // (triggers > writes > reads).
            edge_kind: refs
                .iter()
                .filter(|r| r.target == reference.target)
                .map(|r| r.mode)
                .max()
                .unwrap_or(reference.mode)
                .as_str(),
            confidence: "parsed",
        })
        .collect();
    // Its name is read where it is shown (`attome_core::lineage::links`).
    record_links(tx, source.kind.as_str(), source.id.0, "", &links).await
}

/// The targets of `refs` that do not exist. A target of an adapter kind is
/// looked up in that kind's own table; any other target in the metadata
/// object store. A target of an unknown kind does not exist.
pub async fn missing_targets(
    tx: &mut Tx<'_>,
    registry: &KindRegistry,
    refs: &[Reference],
) -> Result<Vec<ObjectRef>, AppError> {
    let mut missing = Vec::new();
    for reference in refs {
        let target = &reference.target;
        let exists = match registry.get(target.kind.as_str()) {
            None => false,
            Some(kind) => match kind.adapter_table() {
                // A code-literal table name the kind declares, never input.
                Some(table) => sqlx::query_scalar(&format!(
                    "SELECT EXISTS (SELECT 1 FROM {table} WHERE id = $1)",
                    table = quote_ident(table)
                ))
                .bind(target.id.0)
                .fetch_one(&mut **tx)
                .await
                .map_err(AppError::internal)?,
                None => sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM metadata_object \
                     WHERE id = $1 AND kind = $2 AND is_active)",
                )
                .bind(target.id.0)
                .bind(target.kind.as_str())
                .fetch_one(&mut **tx)
                .await
                .map_err(AppError::internal)?,
            },
        };
        if !exists && !missing.contains(target) {
            missing.push(*target);
        }
    }
    Ok(missing)
}

/// The issue reported for a reference to an object that does not exist.
pub fn dangling_issue(target: &ObjectRef) -> Issue {
    Issue::new(
        "",
        "dangling_reference",
        format!("{} {} does not exist", target.kind, target.id),
    )
}

/// Issues for the references whose target does not exist.
pub async fn dangling(
    tx: &mut Tx<'_>,
    registry: &KindRegistry,
    refs: &[Reference],
) -> Result<Vec<Issue>, AppError> {
    Ok(missing_targets(tx, registry, refs)
        .await?
        .iter()
        .map(dangling_issue)
        .collect())
}

/// One stored reference.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
pub struct ReferenceRow {
    pub from_kind: String,
    pub from_ref: Uuid,
    pub to_entity: String,
    pub to_attribute: String,
    pub mode: String,
    pub created_at: DateTime<Utc>,
}

const ROW_COLUMNS: &str =
    "from_kind, from_ref, to_entity, to_attribute, edge_kind AS mode, created_at";
const ROW_ORDER: &str = "ORDER BY from_kind, from_ref, to_entity, to_attribute";

/// The references pointing at `target`.
pub async fn references_in(
    pool: &DbPool,
    target: &ObjectRef,
    page: &OnePageQuery,
) -> Result<PaginatedResponse<ReferenceRow>, AppError> {
    let window = page.window();
    let key = target_key(target);
    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM metadata_reference WHERE to_entity = $1")
            .bind(&key)
            .fetch_one(pool)
            .await
            .map_err(AppError::internal)?;
    let items: Vec<ReferenceRow> = sqlx::query_as(&format!(
        "SELECT {ROW_COLUMNS} FROM metadata_reference WHERE to_entity = $1 {ROW_ORDER} LIMIT $2 OFFSET $3"
    ))
    .bind(&key)
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(PaginatedResponse {
        items,
        total,
        page: window.page,
        page_size: window.page_size,
        warnings: Vec::new(),
    })
}

/// The references `source` makes.
pub async fn references_out(
    pool: &DbPool,
    source: &ObjectRef,
    page: &OnePageQuery,
) -> Result<PaginatedResponse<ReferenceRow>, AppError> {
    let window = page.window();
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM metadata_reference WHERE from_kind = $1 AND from_ref = $2",
    )
    .bind(source.kind.as_str())
    .bind(source.id.0)
    .fetch_one(pool)
    .await
    .map_err(AppError::internal)?;
    let items: Vec<ReferenceRow> = sqlx::query_as(&format!(
        "SELECT {ROW_COLUMNS} FROM metadata_reference WHERE from_kind = $1 AND from_ref = $2 \
         {ROW_ORDER} LIMIT $3 OFFSET $4"
    ))
    .bind(source.kind.as_str())
    .bind(source.id.0)
    .bind(window.page_size)
    .bind(window.offset)
    .fetch_all(pool)
    .await
    .map_err(AppError::internal)?;
    Ok(PaginatedResponse {
        items,
        total,
        page: window.page,
        page_size: window.page_size,
        warnings: Vec::new(),
    })
}

/// The source of a stored model reference, parsed back from `to_entity`.
pub fn parse_target(to_entity: &str) -> Option<(String, ObjectId)> {
    let (kind, id) = to_entity.split_once(':')?;
    Some((kind.to_owned(), ObjectId(Uuid::parse_str(id).ok()?)))
}
