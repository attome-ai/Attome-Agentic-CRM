//! What is written about a record: its notes and their replies, its emails,
//! calls and messages, and its tasks and meetings.
//!
//! None of these is a search result of its own. Somebody who remembers that a
//! roof leaked is looking for the customer it happened to, so what is found is
//! the record an item is about, and the item is what is shown of it.
//!
//! ## Who finds a record this way
//!
//! Only somebody who may open both the record and the item, which is the rule
//! of the record API for whatever hangs off a record (B-R1). Both halves are
//! checked where the words are matched ([`crate::legs::timeline`]). An item
//! that somebody may not open therefore brings no record up, counts towards no
//! total and moves nothing in the order.
//!
//! An item whose record is gone, or is no search result itself (a task about a
//! note), is not found.
//!
//! ## What is kept
//!
//! An item's text, cut into passages in `record_chunk` like a long text of the
//! record itself, however short it is: most notes are one line. The names of
//! its fields are not among its words, or every note would be found by "note".
//! Left out are its sensitive fields, the ones an administrator took out of
//! search, and those that are for the platform ([`TECHNICAL`]).
//!
//! ## How it is kept up to date
//!
//! Through the change feed, like everything in [`super::record_chunks`]. Some
//! items come into being without an announcement: a renewal task or a note
//! about a handover that engine code writes, and all those from before the
//! timeline was searched. [`index_missing`] finds them.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use attome_core::sql_ident::quote_ident;
use attome_core::{AttrInfo, EntityMeta, EntityMetaRegistry};
use attome_types::AppError;
use sqlx::PgPool;
use uuid::Uuid;

use super::knowledge::{ArticleChunk, split_body};
use super::{SearchMode, attribute_modes, index_value, record_chunks, written_attributes};
use crate::project::{content_hash, index_text, truncate_for_index};

/// The kinds of item that are searched. A tag, a follow and a reminder say
/// nothing about a record.
///
/// Named again, in SQL, in [`NOT_OF_TIMELINE`] and in migration 0422.
pub const TIMELINE_KINDS: [&str; 4] = ["note", "note_reply", "communication", "activity"];

/// That a passage `c` is from none of [`TIMELINE_KINDS`], word for word as the
/// index `record_chunk_to_embed_idx` has it: PostgreSQL uses that index only
/// for a query that says the same.
pub const NOT_OF_TIMELINE: &str =
    "c.source_entity NOT IN ('note', 'note_reply', 'communication', 'activity')";

/// The text fields of an item that are for the platform and not for a reader:
/// what it hangs off, whom it came from and went to, what it answers, and
/// lists kept as text.
const TECHNICAL: [&str; 16] = [
    "attachments",
    "entity_name",
    "from_address",
    "meeting_id",
    "meeting_url",
    "message_id",
    "note_id",
    "reactions",
    "recipient_user_ids",
    "record_id",
    "recurrence_rule",
    "references_header",
    "replies",
    "resolved_by",
    "status",
    "to_addresses",
];

/// The fields of a kind that say something: what an item is headed by (the
/// title of a note, the subject of an email), if anything, and its text.
#[derive(Debug, Clone)]
pub struct Prose<'a> {
    pub heading: Option<&'a AttrInfo>,
    pub text: Vec<&'a AttrInfo>,
}

impl<'a> Prose<'a> {
    /// The ones that may be read. Pure.
    pub fn of(meta: &'a EntityMeta) -> Self {
        let (heading, text): (Vec<_>, Vec<_>) = written_attributes(&meta.attrs)
            .into_iter()
            .filter(|a| !TECHNICAL.contains(&a.logicalname.as_str()))
            .partition(|a| Some(a.logicalname.as_str()) == meta.primary_name_attribute.as_deref());
        match (heading.first(), text.is_empty()) {
            // A reply is named by its text, which is then no heading.
            (Some(only), true) => Self {
                heading: None,
                text: vec![*only],
            },
            (heading, _) => Self {
                heading: heading.copied(),
                text,
            },
        }
    }

    /// Every one of them, the heading first.
    pub fn fields(&self) -> impl Iterator<Item = &'a AttrInfo> + '_ {
        self.heading.iter().chain(&self.text).copied()
    }
}

/// The text of one field of an item as a reader sees it: without the markup of
/// an email or a rich text, and without the ids and the light marks of a note
/// (`@[user:…]`, `**bold**`). Pure.
pub fn readable(attr: &AttrInfo, raw: String) -> String {
    let text = index_value(attr, raw);
    let text = if attome_notification::tracking::looks_like_html(&text) {
        attome_html::html_to_text(&text)
    } else {
        text
    };
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(at) = rest.find("@[") {
        out.push_str(&rest[..at]);
        // A mention is a kind and an id. Anything else is text.
        match rest[at..].find(']') {
            Some(end) if rest[at..at + end].contains(':') => {
                out.push('@');
                rest = &rest[at + end + 1..];
            }
            _ => {
                out.push_str("@[");
                rest = &rest[at + 2..];
            }
        }
    }
    out.push_str(rest);
    out.replace("**", "").replace('`', "")
}

/// Whether a heading says what the text begins with anyway, as the title does
/// that the notes panel gives a note. Pure.
pub fn repeats(heading: &str, text: &str) -> bool {
    text.trim_start().starts_with(heading.trim())
}

/// One item, ready to be kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub id: Uuid,
    /// The record it is about.
    pub about: (String, Uuid),
    /// The organization it belongs to itself.
    pub organization: Option<Uuid>,
    pub passages: Vec<ArticleChunk>,
}

/// An item's text as passages, each with the item's heading among its words.
/// None when it says nothing. Pure.
fn passages(heading: &str, text: &str) -> Vec<ArticleChunk> {
    let (heading, text) = match (heading.trim(), text.trim()) {
        (heading, "") => ("", heading),
        (heading, text) if repeats(heading, text) => ("", text),
        both => both,
    };
    let heading_path: Vec<String> = Some(heading.to_owned())
        .into_iter()
        .filter(|h| !h.is_empty())
        .collect();
    split_body(truncate_for_index(text))
        .into_iter()
        .map(|piece| (index_text(&format!("{heading} {piece}")), piece))
        .filter(|(indexed, _)| !indexed.is_empty())
        .zip(0..)
        .map(|((text_indexed, text_display), ordinal)| ArticleChunk {
            ordinal,
            heading_path: heading_path.clone(),
            section: 0,
            content_hash: content_hash(&[heading, &text_display]),
            text_display,
            text_indexed,
        })
        .collect()
}

/// An item as it is stored: its id, its organization, the entity and the id of
/// the record it is about, and the fields asked for, in the order asked.
type StoredItem = (
    Uuid,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Vec<Option<String>>,
);

/// Reads the items `ids` of one kind. Not among them are those that are gone,
/// that are about nothing, or that say nothing.
pub async fn read(
    db: &PgPool,
    meta: &EntityMeta,
    kind: &str,
    ids: &[Uuid],
) -> Result<Vec<Item>, AppError> {
    let mut prose = Prose::of(meta);
    let modes = attribute_modes(db, kind).await?;
    let searched = |a: &AttrInfo| modes.get(&a.logicalname) != Some(&SearchMode::Off);
    prose.heading = prose.heading.filter(|a| searched(a));
    prose.text.retain(|a| searched(a));

    let names: Vec<&str> = prose.fields().map(|a| a.logicalname.as_str()).collect();
    if names.is_empty() || ids.is_empty() {
        return Ok(Vec::new());
    }
    // They are text columns, so `->>` gives what is stored. `t.*` is the whole
    // record, also where a field of it is called `t`.
    let sql = format!(
        "SELECT t.id, t.organization_ref, t.entity_name::text, t.record_id::text, \
                ARRAY(SELECT r.stored ->> f.name \
                        FROM unnest($2::text[]) WITH ORDINALITY AS f(name, nth) \
                       ORDER BY f.nth) \
           FROM {} t CROSS JOIN LATERAL to_jsonb(t.*) AS r(stored) \
          WHERE t.id = ANY($1) AND t.is_active = true",
        quote_ident(kind)
    );
    let rows: Vec<StoredItem> = sqlx::query_as(&sql)
        .bind(ids)
        .bind(&names)
        .fetch_all(db)
        .await
        .map_err(AppError::internal)?;

    let said = |text: &String| !text.trim().is_empty();
    Ok(rows
        .into_iter()
        .filter_map(|(id, organization, entity, record, values)| {
            let about = (entity.filter(said)?, Uuid::parse_str(record?.trim()).ok()?);
            let mut texts = prose
                .fields()
                .zip(values)
                .map(|(a, raw)| raw.filter(said).map(|raw| readable(a, raw)));
            // The heading, if there is one, is the first of the fields.
            let heading = prose
                .heading
                .and_then(|_| texts.next().flatten())
                .unwrap_or_default();
            let text: Vec<String> = texts.flatten().collect();
            let passages = passages(&heading, &text.join("\n\n"));
            Some(Item {
                id,
                about,
                organization,
                passages,
            })
            .filter(|item| !item.passages.is_empty())
        })
        .collect())
}

/// How often everything is looked through again from the beginning.
const WALK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

/// The items looked at in one go.
const WALK_PAGE: i64 = 200;

/// How far [`index_missing`] has come: the last item it looked at, of each
/// kind. Kept by the process that looks; one that starts anew begins again,
/// which costs it little more than reading the ids.
#[derive(Debug, Default)]
pub struct Walk {
    at: HashMap<&'static str, Uuid>,
    began: Option<Instant>,
}

/// Indexes the items that are not in the index, and answers how many.
///
/// Goes through each kind by id and stops when `budget` is spent, to carry on
/// from there the next time. Ids count upwards with time, so once at the end it
/// finds a new item as soon as it is there, for one look at the end of the
/// table. Once a day it begins again: an item can appear further back, as one
/// that came in with a long transaction does.
pub async fn index_missing(
    db: &PgPool,
    registry: &EntityMetaRegistry,
    walk: &mut Walk,
    budget: Duration,
) -> Result<u64, AppError> {
    let started = Instant::now();
    if walk.began.is_none_or(|at| at.elapsed() >= WALK_INTERVAL) {
        *walk = Walk {
            at: HashMap::new(),
            began: Some(started),
        };
    }
    let mut indexed = 0;
    for kind in TIMELINE_KINDS {
        let Some(meta) = registry.get(kind) else {
            continue;
        };
        let page_sql = format!(
            "SELECT i.id, EXISTS (SELECT 1 FROM record_chunk c \
                                   WHERE c.source_entity = $2 AND c.source_id = i.id) \
               FROM (SELECT id FROM {} WHERE id > $1 AND is_active = true \
                      ORDER BY id LIMIT $3) i \
              ORDER BY i.id",
            quote_ident(kind)
        );
        loop {
            if started.elapsed() >= budget {
                return Ok(indexed);
            }
            let page: Vec<(Uuid, bool)> = sqlx::query_as(&page_sql)
                .bind(walk.at.get(kind).copied().unwrap_or_else(Uuid::nil))
                .bind(kind)
                .bind(WALK_PAGE)
                .fetch_all(db)
                .await
                .map_err(AppError::internal)?;
            let Some((last, _)) = page.last() else {
                break;
            };
            let missing: Vec<Uuid> = page
                .iter()
                .filter(|(_, known)| !known)
                .map(|(id, _)| *id)
                .collect();
            let items = read(db, meta, kind, &missing).await?;
            if !items.is_empty() {
                record_chunks::write_items(db, kind, &items).await?;
                indexed += items.len() as u64;
            }
            walk.at.insert(kind, *last);
            if (page.len() as i64) < WALK_PAGE {
                break;
            }
        }
    }
    Ok(indexed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use attome_core::{DataClassification, OnTargetDelete};

    fn attr(name: &str, field_type_int: i32) -> AttrInfo {
        AttrInfo {
            logicalname: name.into(),
            field_type_int,
            is_required: false,
            max_length: None,
            is_sensitive: false,
            is_write_restricted: false,
            is_sortable: false,
            is_filterable: false,
            lookup_entity_ref: None,
            on_target_delete: OnTargetDelete::default(),
            data_classification: DataClassification::default(),
            sensitivity: Default::default(),
            sensitivity_confirmed: false,
            options: None,
        }
    }

    fn kind(name: &str, primary: &str, attrs: Vec<AttrInfo>) -> EntityMeta {
        EntityMeta {
            entity_id: Uuid::now_v7(),
            logicalname: name.into(),
            attrs,
            is_append_only: false,
            primary_name_attribute: Some(primary.into()),
        }
    }

    fn names(prose: &Prose<'_>) -> (Option<String>, Vec<String>) {
        (
            prose.heading.map(|a| a.logicalname.clone()),
            prose.text.iter().map(|a| a.logicalname.clone()).collect(),
        )
    }

    /// What a person wrote is kept, and a field a deployment added with it.
    /// What the platform keeps in text fields is not, nor is a sensitive one.
    #[test]
    fn only_what_somebody_wrote_is_kept() {
        let mut salary = attr("salary_note", 3);
        salary.is_sensitive = true;
        let task = kind(
            "activity",
            "subject",
            vec![
                attr("activity_type", 7),
                attr("description", 3),
                attr("due_at", 6),
                attr("entity_name", 3),
                attr("meeting_url", 3),
                attr("outcome", 17),
                attr("record_id", 3),
                salary,
                attr("status", 7),
                attr("subject", 3),
            ],
        );
        assert_eq!(
            names(&Prose::of(&task)),
            (
                Some("subject".into()),
                vec!["description".into(), "outcome".into()]
            )
        );
        // Named by its own text, which is not a heading over itself.
        let reply = kind(
            "note_reply",
            "note_text",
            vec![attr("note_id", 3), attr("note_text", 3)],
        );
        assert_eq!(names(&Prose::of(&reply)), (None, vec!["note_text".into()]));
    }

    #[test]
    fn a_sensitive_heading_is_no_heading() {
        let mut title = attr("title", 3);
        title.is_sensitive = true;
        let note = kind("note", "title", vec![attr("note_text", 3), title]);
        assert_eq!(names(&Prose::of(&note)), (None, vec!["note_text".into()]));
    }

    /// An item is one passage when it is short, and its heading is among the
    /// words of every passage: a long email is about its subject throughout.
    #[test]
    fn a_heading_is_searched_with_every_passage() {
        let short = passages("Roof", "It leaks since the storm.");
        assert_eq!(short.len(), 1);
        assert_eq!(short[0].heading_path, ["Roof"]);
        assert_eq!(short[0].text_display, "It leaks since the storm.");
        assert_eq!(
            short[0].text_indexed,
            index_text("Roof It leaks since the storm.")
        );

        let long = passages("Roof repair", &"The storm took the tiles off. ".repeat(100));
        assert!(long.len() > 1, "{}", long.len());
        let ordinals: Vec<i32> = long.iter().map(|p| p.ordinal).collect();
        assert_eq!(ordinals, (0..long.len() as i32).collect::<Vec<_>>());
        assert!(
            long.iter()
                .all(|p| p.text_indexed.starts_with(&index_text("Roof repair")))
        );
    }

    /// The notes panel names a note after its first line, and a task may have
    /// nothing but its subject. Neither is said twice, and neither is lost.
    #[test]
    fn a_heading_is_not_kept_twice_nor_lost() {
        let named_after_itself = passages("Roof leaks", "Roof leaks\nCall them back.");
        assert_eq!(named_after_itself.len(), 1);
        assert!(named_after_itself[0].heading_path.is_empty());
        assert_eq!(
            named_after_itself[0].text_indexed,
            index_text("Roof leaks Call them back.")
        );

        let only_a_subject = passages("Call Gulf Falcon back", "  ");
        assert_eq!(only_a_subject.len(), 1);
        assert_eq!(only_a_subject[0].text_display, "Call Gulf Falcon back");

        assert!(passages("", " \n ").is_empty());
        assert!(passages("", "👍").is_empty(), "no word, nothing to find");
        // The same words split another way are another item.
        assert_ne!(
            passages("a", "b c")[0].content_hash,
            passages("a b", "c")[0].content_hash
        );
    }

    /// A text nobody would type still has to be stored: PostgreSQL refuses more
    /// than a megabyte of words, and what it refuses stops the drain.
    #[test]
    fn an_endless_text_is_cut_before_it_is_refused() {
        let endless = "warehouse ".repeat(200_000);
        let kept: usize = passages("", &endless)
            .iter()
            .map(|p| p.text_indexed.len())
            .sum();
        assert!(kept <= crate::project::MAX_INDEXED_BODY_BYTES, "{kept}");
        assert!(kept > 0);
    }

    #[test]
    fn a_text_reads_as_its_reader_sees_it() {
        let body = attr("body", 3);
        for (raw, seen) in [
            (
                "<p>The roof <b>leaked</b></p><p>Again</p>",
                "The roof leaked Again",
            ),
            ("a < b and b > c", "a < b and b > c"),
            (
                "Ask @[user:0192f0c1-0000-7000-8000-000000000001] about **the roof**",
                "Ask @ about the roof",
            ),
            ("see @[record:account/0192]: `CR-90017`", "see @: CR-90017"),
            ("an @[open one", "an @[open one"),
            ("mail@[127.0.0.1]", "mail@[127.0.0.1]"),
        ] {
            assert_eq!(readable(&body, raw.to_owned()), seen);
        }
        assert_eq!(
            readable(&attr("outcome", 17), "<p>Won</p>".to_owned()),
            "Won"
        );
    }

    /// The lists written out in SQL name every kind, and none besides.
    #[test]
    fn the_kinds_are_the_same_everywhere() {
        let quoted = TIMELINE_KINDS.map(|kind| format!("'{kind}'")).join(", ");
        assert_eq!(
            NOT_OF_TIMELINE,
            format!("c.source_entity NOT IN ({quoted})")
        );
        let migration = include_str!("../../../../apps/attome/migrations/0422_timeline_search.sql");
        assert!(migration.contains(&format!("source_entity NOT IN ({quoted})")));
        assert!(
            TIMELINE_KINDS
                .iter()
                .all(|kind| super::super::POLYMORPHIC_CHILD_ENTITIES.contains(kind)),
            "each hangs off a record, whose reader it needs"
        );
    }
}
