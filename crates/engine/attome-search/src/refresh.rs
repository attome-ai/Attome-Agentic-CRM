//! Preparing rows again after the word rules change.
//!
//! A query finds a row only when both were cut into words by the same rules
//! ([`crate::project::index_text`]). A row is otherwise written again only
//! when its record changes, so after a change to the rules a record nobody
//! edits would keep the old words and quietly stop being found. Each drain
//! tick therefore spends up to [`BUDGET`] rewriting rows whose `text_version`
//! is below [`TEXT_VERSION`], until none is left. From then on it costs one
//! index probe per table a tick.
//!
//! Rows go back through the writers the change feed uses, so a refreshed row
//! is the row its next change would have written: the record is read again,
//! and access, soft deletion and field security are applied as they stand now.
//! Vectors are kept, because the text they were made from did not change.
//!
//! A row that cannot be read again is logged, marked as done and left as it
//! is. One bad record must not hold up the rest, and its next change writes it
//! afresh. The same goes for a row whose entity this deployment does not know:
//! it is never removed on that ground here, because a registry that failed to
//! load would then empty the index.

use std::time::{Duration, Instant};

use attome_core::EntityMetaRegistry;
use attome_types::AppError;
use sqlx::PgPool;
use uuid::Uuid;

use crate::drain::{ProjectFn, delete_row, upsert_row};
use crate::project::TEXT_VERSION;

/// How long one tick may spend here: well inside the drain interval, so new
/// changes are still indexed on time while a large index catches up.
pub const BUDGET: Duration = Duration::from_secs(2);

/// Stale rows read at a time.
const BATCH: i64 = 200;

/// What one pass did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TextRefresh {
    /// Records, passage sources and articles written again.
    pub refreshed: u64,
    /// The ones left as they were, because they could not be read.
    pub skipped: u64,
    /// Whether nothing was left below the current version.
    pub finished: bool,
}

/// Where indexed text is kept, in the order it is refreshed: records first,
/// because most searches look for one.
#[derive(Debug, Clone, Copy)]
enum Place {
    Records,
    Passages,
    Articles,
}

impl Place {
    const ALL: [Self; 3] = [Self::Records, Self::Passages, Self::Articles];

    /// The sources of up to `$2` rows below version `$1`. Ordered by the
    /// version so the index is walked from its low end, whatever the planner
    /// believes about how many rows are left.
    fn stale(self) -> &'static str {
        match self {
            Self::Records => {
                "SELECT entity_logicalname, record_id FROM search_index \
                  WHERE text_version < $1 AND corpus = 'record' \
                  ORDER BY text_version LIMIT $2"
            }
            Self::Passages => {
                "SELECT DISTINCT source_entity, source_id FROM ( \
                     SELECT source_entity, source_id FROM record_chunk \
                      WHERE text_version < $1 ORDER BY text_version LIMIT $2) stale"
            }
            Self::Articles => {
                "SELECT DISTINCT 'knowledge_data_item', source_id FROM ( \
                     SELECT source_id FROM knowledge_chunk \
                      WHERE text_version < $1 AND source_type = 'article' \
                      ORDER BY text_version LIMIT $2) stale"
            }
        }
    }

    /// Marks a source's rows as done without touching their text.
    fn mark(self) -> &'static str {
        match self {
            Self::Records => {
                "UPDATE search_index SET text_version = $3 \
                  WHERE corpus = 'record' AND entity_logicalname = $1 AND record_id = $2"
            }
            Self::Passages => {
                "UPDATE record_chunk SET text_version = $3 \
                  WHERE source_entity = $1 AND source_id = $2"
            }
            Self::Articles => {
                "UPDATE knowledge_chunk SET text_version = $3 \
                  WHERE $1 = 'knowledge_data_item' AND source_type = 'article' AND source_id = $2"
            }
        }
    }
}

/// Rewrites rows prepared under earlier rules until none is left or `budget`
/// is spent. Safe to stop at any point: each source is its own write, and what
/// was not reached is still below the current version.
pub async fn refresh_text(
    db: &PgPool,
    registry: &EntityMetaRegistry,
    project_record: ProjectFn<'_>,
    budget: Duration,
) -> Result<TextRefresh, AppError> {
    let started = Instant::now();
    let mut pass = TextRefresh::default();
    for place in Place::ALL {
        loop {
            let stale: Vec<(String, Uuid)> = sqlx::query_as(place.stale())
                .bind(TEXT_VERSION)
                .bind(BATCH)
                .fetch_all(db)
                .await
                .map_err(AppError::internal)?;
            if stale.is_empty() {
                break;
            }
            for (entity, id) in stale {
                if started.elapsed() >= budget {
                    return Ok(pass);
                }
                let written = if registry.get(&entity).is_none() {
                    Err(AppError::NotFound)
                } else {
                    write_again(place, db, registry, project_record, &entity, id).await
                };
                match written {
                    Ok(()) => pass.refreshed += 1,
                    Err(error) => {
                        tracing::warn!(
                            %entity, record_id = %id, %error,
                            "an indexed row could not be prepared again; it keeps its old words \
                             until its record changes"
                        );
                        // Fails too when the database is what is wrong; the
                        // next tick then starts from the same row.
                        sqlx::query(place.mark())
                            .bind(&entity)
                            .bind(id)
                            .bind(TEXT_VERSION)
                            .execute(db)
                            .await
                            .map_err(AppError::internal)?;
                        pass.skipped += 1;
                    }
                }
            }
        }
    }
    pass.finished = true;
    Ok(pass)
}

/// Writes one source again, as a change to it would.
async fn write_again(
    place: Place,
    db: &PgPool,
    registry: &EntityMetaRegistry,
    project_record: ProjectFn<'_>,
    entity: &str,
    id: Uuid,
) -> Result<(), AppError> {
    match place {
        Place::Records => match project_record(entity, id).await? {
            // No time given: the record itself did not change just now.
            Some((row, organization, owner)) => {
                upsert_row(db, entity, id, &row, organization, owner, None).await?;
            }
            None => {
                delete_row(db, entity, id).await?;
            }
        },
        Place::Passages => {
            crate::corpus::record_chunks::reindex_source(db, registry, entity, id).await?;
        }
        Place::Articles => {
            crate::knowledge_index::reindex_item(db, id).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names in the SQL are the ones the writers use. A drift would leave
    /// a table on its old words with nothing to show for it.
    #[test]
    fn the_queries_name_what_the_writers_write() {
        for sql in [Place::Articles.stale(), Place::Articles.mark()] {
            assert!(sql.contains(crate::knowledge_index::ITEM_ENTITY), "{sql}");
            assert!(
                sql.contains(&format!("'{}'", crate::knowledge_index::SOURCE_TYPE)),
                "{sql}"
            );
        }
        for sql in [Place::Records.stale(), Place::Records.mark()] {
            assert!(
                sql.contains(&format!("'{}'", crate::drain::CORPUS_RECORD)),
                "{sql}"
            );
        }
    }

    /// The refresh must leave most of a tick to new changes.
    #[test]
    fn a_pass_fits_inside_a_drain_tick() {
        assert!(BUDGET * 2 <= crate::scheduler::DRAIN_INTERVAL);
    }
}
