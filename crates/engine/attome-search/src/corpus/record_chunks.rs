//! N15-T2: records, timelines and documents as retrievable passages.
//!
//! The record index (`search_index`, one row per record) finds a record; it
//! cannot hand an answer the paragraph that answers it. This source chunks
//! what a record says at length: a long text or rich-text field and a
//! document's extracted text. It uses the knowledge chunker
//! (`chunk_article`), so splits fall on headings, then paragraphs, then
//! sentences. Each field becomes a section headed by its name, so a passage
//! carries where in the record it came from.
//!
//! What is written *about* a record, its notes, emails, calls and tasks, is
//! kept here too, at any length and in a way of its own ([`super::timeline`]).
//!
//! ## Its own change-feed consumer
//!
//! [`CONSUMER`] reads `entity_change_event` through its own cursor (Y7,
//! D-358), beside the record drain and on the same tick, so a changed record
//! is re-chunked within the drain interval. A source whose chunks did not
//! change is not rewritten (content hash per chunk, and the version of the
//! word rules it was prepared with). A chunk whose text changed has its
//! vector cleared, and [`embed_pending`] fills it in outside any transaction.
//! A source that is gone, deactivated or no longer long enough has its chunks
//! removed; a purge removes them too.
//!
//! ## Access
//!
//! A chunk keeps the record it came from (`source_entity`, `source_id`, and
//! for a timeline item the organization of the item, `source_organization`).
//! It also keeps the record it belongs to (`entity_logicalname`,
//! `record_id`): the source itself, or for a timeline item the record it is
//! attached to. A reader must pass **both** record checks, as the record API
//! does for a polymorphic child (B-R1): attaching a note to a visible record
//! does not make the note visible. Sensitive attributes are never chunked, as
//! never indexed (S3).
//!
//! ## Attachments (A25-T6)
//!
//! A document's file text is chunked page by page, and each passage keeps
//! its page (`record_chunk.page`, PDFs only) so a result opens the file
//! there. A table that goes on over a page has its first row there as well.
//! Its passages belong to the record the document is attached to:
//! a document's visibility *is* its parent's (`POLYMORPHIC_AUDIT_ENTITIES`
//! in the entity engine), so a reader passes the parent's check. A file
//! labelled sensitive or encrypted is not chunked at all
//! ([`super::file_text_allowed`]), and a document's passages are embedded
//! only when the parent entity's search setting `document_embedding` is on.

use std::borrow::Cow;
use std::time::{Duration, Instant};

use attome_core::change_feed::{self, ChangeOperation};
use attome_core::sql_ident::quote_ident;
use attome_core::{AttrInfo, EntityMetaRegistry};
use attome_types::AppError;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::knowledge::{ArticleChunk, chunk_article};
use super::tables::continued;
use super::timeline::{self, NOT_OF_TIMELINE, TIMELINE_KINDS};
use super::{
    DOCUMENT_ENTITY, PAGE_BREAK, POLYMORPHIC_CHILD_ENTITIES, document_attachment, index_value,
    indexable_attributes,
};
use crate::drain::{begin_write, log_failure};
use crate::project::TEXT_VERSION;

/// A passage to write and the file page it came from.
pub type PagedChunk = (ArticleChunk, Option<i32>);

/// A25-T6: a file's text as passages, page by page, numbered from
/// `first_ordinal`. Empty pages give none but keep the numbering; `paged`
/// says whether the pages are real (a PDF) and so are kept. Pure.
pub fn file_chunks(title: &str, text: &str, paged: bool, first_ordinal: i32) -> Vec<PagedChunk> {
    let mut out = Vec::new();
    let mut ordinal = first_ordinal;
    let mut before = Cow::Borrowed("");
    for (index, page) in text.split(PAGE_BREAK).enumerate() {
        let whole = if paged {
            continued(&before, page)
        } else {
            None
        };
        let page = whole.map_or(Cow::Borrowed(page), Cow::Owned);
        if !page.trim().is_empty() {
            let number = paged.then(|| i32::try_from(index + 1).unwrap_or(i32::MAX));
            let body = record_body(&[("content".to_owned(), page.to_string())]);
            for mut chunk in chunk_article(title, &body) {
                chunk.ordinal = ordinal;
                ordinal = ordinal.saturating_add(1);
                out.push((chunk, number));
            }
        }
        before = page;
    }
    out
}

/// This consumer's cursor name.
pub const CONSUMER: &str = "attome-search/record-chunks";

/// Events read at a time.
pub const BATCH: i64 = 200;

/// A field shorter than this is left to the record index; chunking a short
/// value only adds a near-duplicate passage.
pub const MIN_FIELD_CHARS: usize = 400;

/// What one pass did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ChunkStats {
    pub read: u64,
    pub written: u64,
    pub removed: u64,
}

/// The chunker's input for a record: each long field as a section headed by
/// its name, in attribute order.
pub fn record_body(sections: &[(String, String)]) -> String {
    sections
        .iter()
        .map(|(name, text)| format!("## {name}\n\n{}", text.trim()))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The long sections of a record: its indexable fields of at least
/// [`MIN_FIELD_CHARS`], and a document's text.
pub fn long_sections(values: Vec<(String, String)>) -> Vec<(String, String)> {
    values
        .into_iter()
        .filter(|(_, text)| text.trim().chars().count() >= MIN_FIELD_CHARS)
        .collect()
}

/// Removes every chunk of a source.
pub async fn remove_source(db: &PgPool, entity: &str, id: Uuid) -> Result<u64, AppError> {
    sqlx::query("DELETE FROM record_chunk WHERE source_entity = $1 AND source_id = $2")
        .bind(entity)
        .bind(id)
        .execute(db)
        .await
        .map_err(AppError::internal)
        .map(|r| r.rows_affected())
}

/// Re-chunks one source from its current row; (written, removed).
pub async fn reindex_source(
    db: &PgPool,
    registry: &EntityMetaRegistry,
    entity: &str,
    id: Uuid,
) -> Result<(u64, u64), AppError> {
    let Some(meta) = registry.get(entity) else {
        return Ok((0, remove_source(db, entity, id).await?));
    };
    // What hangs off a record is kept as part of its timeline, or not at all.
    if POLYMORPHIC_CHILD_ENTITIES.contains(&entity) {
        let item = if TIMELINE_KINDS.contains(&entity) {
            timeline::read(db, meta, entity, &[id]).await?.pop()
        } else {
            None
        };
        return match item {
            Some(item) => write_items(db, entity, &[item]).await,
            None => Ok((0, remove_source(db, entity, id).await?)),
        };
    }
    let indexable: Vec<&AttrInfo> = indexable_attributes(&meta.attrs);
    // A25-T6: a document's passages belong to its parent record; one with
    // no parent has none.
    let attachment = if entity == DOCUMENT_ENTITY {
        match document_attachment(db, registry, id).await? {
            Some(d) => match d.parent {
                Some(parent) => Some((parent, d.text_allowed)),
                None => return Ok((0, remove_source(db, entity, id).await?)),
            },
            None => return Ok((0, remove_source(db, entity, id).await?)),
        }
    } else {
        None
    };
    let mut columns: Vec<String> = indexable
        .iter()
        .map(|a| {
            format!(
                "{}::text AS {}",
                quote_ident(&a.logicalname),
                quote_ident(&a.logicalname)
            )
        })
        .collect();
    if columns.is_empty() && entity != DOCUMENT_ENTITY {
        return Ok((0, remove_source(db, entity, id).await?));
    }
    columns.push("id".into());
    let sql = format!(
        "SELECT {} FROM {} WHERE id = $1 AND is_active = true",
        columns.join(", "),
        quote_ident(entity)
    );
    let Some(row) = sqlx::query(&sql)
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?
    else {
        return Ok((0, remove_source(db, entity, id).await?));
    };
    let owner = match &attachment {
        Some((parent, _)) => parent.clone(),
        None => (entity.to_owned(), id),
    };
    let values: Vec<(String, String)> = indexable
        .iter()
        .filter_map(|a| {
            let raw: Option<String> = row.try_get(a.logicalname.as_str()).ok().flatten();
            raw.map(|v| (a.logicalname.clone(), index_value(a, v)))
        })
        .collect();
    let file_text: Option<(String, String)> = match &attachment {
        Some((_, true)) => sqlx::query_as(
            "SELECT t.content_text, t.format FROM attome_document d \
               JOIN document_text t ON t.file_key = d.file WHERE d.id = $1",
        )
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)?,
        _ => None,
    };
    let file_text = file_text
        .filter(|(text, _)| text.chars().filter(|c| *c != PAGE_BREAK).count() >= MIN_FIELD_CHARS);
    let sections = long_sections(values);
    if sections.is_empty() && file_text.is_none() {
        return Ok((0, remove_source(db, entity, id).await?));
    }
    let title = meta
        .primary_name_attribute
        .as_deref()
        .and_then(|p| row.try_get::<Option<String>, _>(p).ok().flatten())
        .unwrap_or_else(|| entity.to_owned());
    let mut chunks: Vec<PagedChunk> = if sections.is_empty() {
        Vec::new()
    } else {
        chunk_article(&title, &record_body(&sections))
            .into_iter()
            .map(|chunk| (chunk, None))
            .collect()
    };
    if let Some((text, format)) = &file_text {
        let next = i32::try_from(chunks.len()).unwrap_or(i32::MAX);
        chunks.extend(file_chunks(&title, text, format == "pdf", next));
    }
    let mut tx = begin_write(db).await?;
    let counts = write_chunks(&mut tx, entity, id, &owner, None, &chunks).await?;
    attome_db::tx::commit(tx).await?;
    Ok(counts)
}

/// Writes the passages of items of the timeline, all of one kind, in one
/// transaction; (written, removed).
pub(super) async fn write_items(
    db: &PgPool,
    kind: &str,
    items: &[timeline::Item],
) -> Result<(u64, u64), AppError> {
    let mut tx = begin_write(db).await?;
    let mut counts = (0, 0);
    for item in items {
        let chunks: Vec<PagedChunk> = item.passages.iter().map(|p| (p.clone(), None)).collect();
        let (written, removed) = write_chunks(
            &mut tx,
            kind,
            item.id,
            &item.about,
            item.organization,
            &chunks,
        )
        .await?;
        counts = (counts.0 + written, counts.1 + removed);
    }
    attome_db::tx::commit(tx).await?;
    Ok(counts)
}

/// Upserts `chunks` for a source and removes the ones past the new end. A
/// chunk whose text, owner, organization, page and word rules are unchanged is
/// not rewritten; one whose text changed loses its vector.
async fn write_chunks(
    conn: &mut sqlx::PgConnection,
    entity: &str,
    id: Uuid,
    owner: &(String, Uuid),
    organization: Option<Uuid>,
    chunks: &[PagedChunk],
) -> Result<(u64, u64), AppError> {
    let mut written = 0;
    for (chunk, page) in chunks {
        written += sqlx::query(
            "INSERT INTO record_chunk \
                 (entity_logicalname, record_id, source_entity, source_id, ordinal, heading_path, \
                  text_display, tsv, content_hash, page, text_version, source_organization) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, to_tsvector('attome_search', $8), $9, $10, $11, \
                     $12) \
             ON CONFLICT (source_entity, source_id, ordinal) DO UPDATE SET \
                 entity_logicalname = EXCLUDED.entity_logicalname, \
                 record_id = EXCLUDED.record_id, \
                 heading_path = EXCLUDED.heading_path, \
                 text_display = EXCLUDED.text_display, \
                 tsv = EXCLUDED.tsv, \
                 content_hash = EXCLUDED.content_hash, \
                 page = EXCLUDED.page, \
                 text_version = EXCLUDED.text_version, \
                 source_organization = EXCLUDED.source_organization, \
                 embedding = CASE \
                     WHEN record_chunk.content_hash IS DISTINCT FROM EXCLUDED.content_hash \
                     THEN NULL ELSE record_chunk.embedding END, \
                 embedding_model = CASE \
                     WHEN record_chunk.content_hash IS DISTINCT FROM EXCLUDED.content_hash \
                     THEN NULL ELSE record_chunk.embedding_model END, \
                 embedding_locality = CASE \
                     WHEN record_chunk.content_hash IS DISTINCT FROM EXCLUDED.content_hash \
                     THEN NULL ELSE record_chunk.embedding_locality END, \
                 indexed_at = now() \
             WHERE record_chunk.content_hash IS DISTINCT FROM EXCLUDED.content_hash \
                OR record_chunk.entity_logicalname IS DISTINCT FROM EXCLUDED.entity_logicalname \
                OR record_chunk.record_id IS DISTINCT FROM EXCLUDED.record_id \
                OR record_chunk.page IS DISTINCT FROM EXCLUDED.page \
                OR record_chunk.text_version IS DISTINCT FROM EXCLUDED.text_version \
                OR record_chunk.source_organization IS DISTINCT FROM EXCLUDED.source_organization",
        )
        .bind(&owner.0)
        .bind(owner.1)
        .bind(entity)
        .bind(id)
        .bind(chunk.ordinal)
        .bind(&chunk.heading_path)
        .bind(&chunk.text_display)
        .bind(&chunk.text_indexed)
        .bind(&chunk.content_hash)
        .bind(page)
        .bind(TEXT_VERSION)
        .bind(organization)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?
        .rows_affected();
    }
    let removed = sqlx::query(
        "DELETE FROM record_chunk WHERE source_entity = $1 AND source_id = $2 AND ordinal >= $3",
    )
    .bind(entity)
    .bind(id)
    .bind(i32::try_from(chunks.len()).unwrap_or(i32::MAX))
    .execute(&mut *conn)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    Ok((written, removed))
}

/// Goes through the change feed and re-chunks every changed source, until it
/// is caught up or `budget` is spent. An import can announce more changes in a
/// minute than one batch a tick would get through in an hour, and a note is
/// found only once its own turn has come.
///
/// The cursor moves once a batch, to the last change that was applied: a pass
/// that ends in between repeats some of them, which changes nothing.
pub async fn drain_once(
    db: &PgPool,
    registry: &EntityMetaRegistry,
    budget: Duration,
) -> Result<ChunkStats, AppError> {
    let started = Instant::now();
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let mut stats = ChunkStats::default();
    loop {
        let batch = change_feed::read_batch(&mut conn, CONSUMER, BATCH).await?;
        let mut applied = None;
        let mut failed = None;
        for event in &batch {
            match apply(db, registry, event).await {
                Ok((written, removed)) => {
                    stats.written += written;
                    stats.removed += removed;
                    applied = Some(event);
                }
                Err(error) => {
                    log_failure(event, &error);
                    failed = Some(error);
                    break;
                }
            }
        }
        if let Some(event) = applied {
            change_feed::advance(&mut conn, CONSUMER, event).await?;
        }
        if let Some(error) = failed {
            return Err(error);
        }
        stats.read += batch.len() as u64;
        if (batch.len() as i64) < BATCH || started.elapsed() >= budget {
            return Ok(stats);
        }
    }
}

/// Brings the passages of one changed source up to date; (written, removed).
async fn apply(
    db: &PgPool,
    registry: &EntityMetaRegistry,
    event: &change_feed::ChangeEvent,
) -> Result<(u64, u64), AppError> {
    let (entity, id) = (event.entity_logicalname.as_str(), event.record_id);
    match event.operation() {
        Some(ChangeOperation::Create | ChangeOperation::Update | ChangeOperation::Restore) => {
            reindex_source(db, registry, entity, id).await
        }
        Some(ChangeOperation::Delete | ChangeOperation::Purge) => {
            Ok((0, remove_source(db, entity, id).await?))
        }
        None => Ok((0, 0)),
    }
}

type PendingChunk = (Uuid, Option<Vec<u8>>, String, Vec<String>, String);

/// Which passages `c` get a vector: one of a document (bound as `$3`) only
/// when its parent entity's search setting `document_embedding` is on.
const WANTED: &str = "(c.source_entity <> $3 OR EXISTS ( \
     SELECT 1 FROM search_entity_setting s \
      WHERE s.entity_logicalname = c.entity_logicalname AND s.document_embedding))";

/// Embeds up to `batch` chunks that lack a vector from `client`'s model,
/// as the knowledge embedding pass does; the vectors written. A25-T6: a
/// document's passages only when its parent entity's search setting
/// `document_embedding` is on. None of a timeline item: nothing reads them.
///
/// Each of the two reasons to embed one has an index of its own (migration
/// 0422), so a tick with nothing to do does not read the whole table to see
/// that.
pub async fn embed_pending(
    db: &PgPool,
    client: &attome_inference::EmbeddingClient,
    batch: i64,
) -> Result<u64, AppError> {
    use crate::embedding_writer::{LOCALITY_LOCAL, embedding_text, vector_literal};
    let model = client.model_id();
    let pending: Vec<PendingChunk> = sqlx::query_as(&format!(
        "SELECT c.id, c.content_hash, c.source_entity, c.heading_path, c.text_display \
           FROM record_chunk c \
           JOIN ((SELECT c.id FROM record_chunk c \
                   WHERE c.embedding IS NULL AND {NOT_OF_TIMELINE} AND {WANTED} \
                   ORDER BY c.id LIMIT $2) \
                 UNION ALL \
                 (SELECT c.id FROM record_chunk c \
                   WHERE c.embedding IS NOT NULL AND {NOT_OF_TIMELINE} AND {WANTED} \
                     AND (c.embedding_model < $1 OR c.embedding_model > $1 \
                          OR c.embedding_model IS NULL) \
                   LIMIT $2)) pending ON pending.id = c.id \
          ORDER BY c.id LIMIT $2"
    ))
    .bind(model)
    .bind(batch)
    .bind(DOCUMENT_ENTITY)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    if pending.is_empty() {
        return Ok(0);
    }
    let texts: Vec<String> = pending
        .iter()
        .map(|(_, _, entity, path, text)| embedding_text(entity, path, text))
        .collect();
    let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
    let (vectors, _usage) = client
        .embed(&refs, attome_inference::EmbedKind::Document)
        .await
        .map_err(|e| AppError::internal(format!("record chunk embedding request failed: {e}")))?;
    let literals = vectors
        .iter()
        .map(|v| vector_literal(v))
        .collect::<Result<Vec<String>, AppError>>()?;
    let ids: Vec<Uuid> = pending.iter().map(|(id, ..)| *id).collect();
    let hashes: Vec<Option<Vec<u8>>> = pending.iter().map(|(_, hash, ..)| hash.clone()).collect();
    sqlx::query(
        "UPDATE record_chunk c \
            SET embedding = u.embedding::halfvec, embedding_model = $4, embedding_locality = $5 \
           FROM unnest($1::uuid[], $2::text[], $3::bytea[]) AS u(id, embedding, content_hash) \
          WHERE c.id = u.id AND c.content_hash IS NOT DISTINCT FROM u.content_hash",
    )
    .bind(&ids)
    .bind(&literals)
    .bind(&hashes)
    .bind(model)
    .bind(LOCALITY_LOCAL)
    .execute(db)
    .await
    .map_err(AppError::internal)
    .map(|r| r.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corpus_feed_chunks_long_fields_as_sections() {
        let long = "The customer asked for a phased rollout. ".repeat(20);
        let sections = long_sections(vec![
            ("subject".into(), "Short".into()),
            ("description".into(), long.clone()),
        ]);
        assert_eq!(
            sections.len(),
            1,
            "a short field is left to the record index"
        );
        let body = record_body(&sections);
        assert!(body.starts_with("## description\n\n"));
        let chunks = chunk_article("Renewal", &body);
        assert!(!chunks.is_empty());
        assert!(
            chunks
                .iter()
                .all(|c| c.heading_path.iter().any(|h| h == "description")),
            "every passage knows the field it came from"
        );
    }

    /// A25-T6: a PDF's passages carry their page, an empty page keeps the
    /// numbering, and ordinals continue after the record's own passages.
    #[test]
    fn attachment_chunks_keep_their_page() {
        let one = "Payment is due within thirty days of the invoice date. ".repeat(3);
        let three = "Either party may end the agreement with notice. ".repeat(3);
        let text = format!("{one}{PAGE_BREAK}{PAGE_BREAK}{three}");
        let chunks = file_chunks("Contract", &text, true, 4);
        assert!(!chunks.is_empty());
        assert_eq!(chunks[0].0.ordinal, 4);
        assert!(
            chunks
                .windows(2)
                .all(|w| w[1].0.ordinal == w[0].0.ordinal + 1)
        );
        let pages: Vec<Option<i32>> = chunks.iter().map(|(_, page)| *page).collect();
        assert!(
            pages.contains(&Some(1)) && pages.contains(&Some(3)),
            "{pages:?}"
        );
        assert!(!pages.contains(&Some(2)));
        assert!(
            chunks
                .iter()
                .filter(|(_, page)| *page == Some(3))
                .all(|(c, _)| c.text_display.contains("end the agreement"))
        );
        // A DOCX has no pages to keep.
        assert!(
            file_chunks("Memo", &one, false, 0)
                .iter()
                .all(|(_, page)| page.is_none())
        );
    }

    /// A table that goes on over the page says there too what its columns are.
    /// The sheets of a workbook are parted the same way, and are tables of
    /// their own.
    #[test]
    fn a_table_of_a_file_goes_on_over_the_page() {
        let rows = |from: usize| -> String {
            let rows = (from..from + 40).map(|n| format!("Article {n} | {n}.50\n"));
            rows.collect()
        };
        let text = format!("Item | Price\n{}{PAGE_BREAK}{}", rows(0), rows(40));
        let with_names = |paged: bool| -> Vec<bool> {
            file_chunks("Prices", &text, paged, 0)
                .iter()
                .map(|(chunk, _)| chunk.text_display.starts_with("Item | Price\nArticle"))
                .collect()
        };
        assert_eq!(with_names(true), [true, true]);
        assert_eq!(with_names(false), [true, false]);
    }

    #[test]
    fn corpus_feed_consumer_has_its_own_cursor() {
        assert_eq!(CONSUMER, "attome-search/record-chunks");
        assert_ne!(CONSUMER, crate::drain::CONSUMER);
    }
}
