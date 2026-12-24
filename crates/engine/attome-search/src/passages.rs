//! The piece of text that shows why a record was found.
//!
//! A person gets one under a result, with the words they typed marked in it,
//! when the title does not say it already. A model gets a few longer ones, and
//! can answer from them without opening every record.
//!
//! ## Read where it is written, not from the index
//!
//! The index has a text as it was when it was put there. A field that was
//! marked sensitive since may still have its words in it, and a note that was
//! deleted a moment ago its passage. So what is shown is read from the record
//! and from the item themselves, by today's rules ([`Reading::live_text`]); the
//! index is asked only which item to read ([`Reading::best_items`]). The text of
//! a file is the exception: which page of it has the words only the index knows,
//! so the page comes from there, and only where the file's text may be shown at
//! all ([`Reading::file_texts`]).
//!
//! ## Whose it is was checked before
//!
//! The results handed to [`find`] are ones their reader may open. An item of a
//! timeline is checked besides, as in the legs that found it
//! ([`TimelineAccess`]). And of both only the fields their reader may see are
//! read: a person, who can open each result, sees them as in any list of
//! records; what a model is given is a bulk surface (D-589), where a role may
//! be shown less ([`Reading::shows`]).
//!
//! Nothing here can fail a search. What cannot be read is logged, and the
//! result is shown without it.

use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;

use attome_core::sql_ident::quote_ident;
use attome_core::{AttrInfo, EngineState, EntityMeta, EntityMetaRegistry};
use attome_security::field_gate::{self, Surface};
use attome_server::security::SecurityContext;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{Postgres, QueryBuilder};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::corpus::record_chunks::MIN_FIELD_CHARS;
use crate::corpus::timeline::{Prose, TIMELINE_KINDS, readable, repeats};
use crate::corpus::{self, DOCUMENT_ENTITY, PAGE_BREAK};
use crate::legs::Among;
use crate::legs::stage1::push_any_of_tsquery;
use crate::legs::timeline::TimelineAccess;
use crate::project::{content_terms, index_text, written_words};
use crate::router::Audience;
use crate::routes::{PreparedQuery, QueryForms, controls_or_none, read_access};

/// The most characters read of one field.
const MAX_FIELD_CHARS: i32 = 64_000;

/// The longest title of a note or subject of an email put before its text.
const MAX_HEADING_CHARS: usize = 80;

/// The longest value compared with what was typed as a whole, as a number is.
const MAX_KEY_CHARS: usize = 200;

/// Text fields that say where a record hangs and nothing about it.
const POINTERS: [&str; 3] = ["entity_name", "record_id", "source_field"];

/// Where a found word stands in a passage, counted as JavaScript counts
/// (UTF-16 code units).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
pub struct PassageMark {
    pub start: u32,
    pub length: u32,
}

/// A piece of the text that a result was found by, or, for a model, of what the
/// record says.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct SearchPassage {
    /// On one line, with `…` where something was left out. The passage of a
    /// note or an email begins with its title.
    pub text: String,
    /// The words of the query in `text`, for `human` only.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<PassageMark>,
    /// The field of the record it is from. Absent for a file, a note, an email
    /// or a task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    /// What it is from when that is not the record itself but something
    /// written about it: `note`, `note_reply`, `communication` (an email, a
    /// call, a message) or `activity` (a task, a meeting).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_entity: Option<String>,
    /// The id of that note, email or task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<Uuid>,
    /// The channel of a communication (`email`, `call`) or the type of an
    /// activity (`task`, `meeting`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<String>,
    /// When that note, email or task was written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub written_at: Option<DateTime<Utc>>,
    /// The page of the file it is on, one-based, for a PDF.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<i32>,
}

/// What a passage is looked for: the words of a query, in index form, and the
/// keys it may be.
#[derive(Debug, Clone, Default)]
pub(crate) struct Wanted {
    /// The words of the query itself, then those of its other names.
    words: Vec<String>,
    /// How many of `words` are the query's own.
    typed: usize,
    keys: Vec<String>,
    country: String,
}

impl Wanted {
    /// `country` places a phone number written without its country's code.
    pub fn new(query: &QueryForms<'_>, country: &str) -> Self {
        let mut words: Vec<String> = Vec::new();
        let mut add = |text: &str| {
            for word in text.split_whitespace() {
                if !words.iter().any(|known| known == word) {
                    words.push(word.to_owned());
                }
            }
            words.len()
        };
        // A question is not found by its `which` and its `the`. A query of
        // nothing else is.
        let typed = match content_terms(query.text).as_slice() {
            [] => add(query.stemmed),
            telling => add(&telling.join(" ")),
        };
        for name in query.synonyms {
            add(name);
        }
        let mut keys = vec![
            query.normalized.to_owned(),
            corpus::identifier_key(query.normalized),
        ];
        keys.extend(query.phone.map(str::to_owned));
        keys.retain(|key| !key.is_empty());
        Self {
            words,
            typed,
            keys,
            country: country.to_owned(),
        }
    }

    /// Which of the wanted words `word` is, a word of a text as it is written.
    fn number(&self, word: &str) -> Option<usize> {
        let first = word.chars().next()?;
        // Preparing a word is the slow part, and it never changes the first
        // letter of a Latin one.
        if first.is_ascii() {
            let first = first.to_ascii_lowercase();
            if !self.words.iter().any(|wanted| wanted.starts_with(first)) {
                return None;
            }
        }
        let word = index_text(word);
        self.words.iter().position(|wanted| *wanted == word)
    }

    /// Which of the wanted words a title has.
    fn in_title(&self, title: &str) -> Vec<usize> {
        found_words(title, self).iter().map(|w| w.number).collect()
    }

    /// Whether a title says all that was typed: it has every word, as `has`
    /// lists them, or it begins that way and the rest is still being typed.
    fn is_said_by(&self, title: &str, has: &[usize]) -> bool {
        (0..self.typed).all(|word| has.contains(&word))
            || self
                .keys
                .first()
                .is_some_and(|typed| crate::normalize_ar(title).starts_with(typed.as_str()))
    }

    /// Whether `value`, all of the field `name`, is what was typed, however
    /// either one is written.
    fn is_key(&self, name: &str, value: &str) -> bool {
        value.chars().count() <= MAX_KEY_CHARS
            && corpus::exact_keys_for(name, value, &self.country)
                .iter()
                .any(|key| self.keys.contains(&crate::normalize_ar(key)))
    }
}

/// How much is shown of what a search found.
#[derive(Debug, Clone, Copy)]
struct Size {
    /// The passages of each of the first [`FIRST`] results, and how long.
    first: (usize, usize),
    /// The same of the results after them.
    rest: (usize, usize),
    /// The characters of all of them together.
    total: usize,
    /// Whether a record of which nothing matches shows how its text begins.
    always: bool,
}

/// The results a model is told more of: an answer is most often in these.
const FIRST: usize = 3;

/// One line or two under a title.
const FOR_PEOPLE: Size = Size {
    first: (1, 200),
    rest: (1, 200),
    total: usize::MAX,
    always: false,
};

/// Little more than a third of what a conversation keeps of one tool's answer
/// (`attome_ai::context_window::DEFAULT_LIMITS`), which has the records
/// themselves in it and the articles found with them.
const FOR_MODELS: Size = Size {
    first: (3, 450),
    rest: (1, 250),
    total: 4_500,
    always: true,
};

impl Size {
    fn of(audience: Audience) -> Self {
        match audience {
            Audience::Human => FOR_PEOPLE,
            Audience::Agent => FOR_MODELS,
        }
    }

    /// The most passages of the result at `place`, and the most characters of
    /// each.
    fn at(&self, place: usize) -> (usize, usize) {
        if place < FIRST { self.first } else { self.rest }
    }
}

/// A search whose results are about to be listed.
pub(crate) struct Listing<'a> {
    pub state: &'a EngineState,
    pub ctx: &'a SecurityContext,
    pub wanted: &'a Wanted,
    pub timeline: &'a TimelineAccess<'a>,
    /// Words that were excluded, each in index form. No item with one of them
    /// is shown.
    pub excluded: &'a [String],
    pub audience: Audience,
}

/// One of its results, which the caller may open.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Listed<'a> {
    pub entity: &'a str,
    pub record_id: Uuid,
    pub title: &'a str,
    /// Something written about the record is among what found it.
    pub by_timeline: bool,
}

/// What there is to show of a result.
#[derive(Debug, Clone, Default)]
pub(crate) struct Excerpt {
    pub passages: Vec<SearchPassage>,
    /// For a document, the page of its file that the query best matches.
    pub page: Option<i32>,
}

/// A text of a result that a passage can be cut from.
#[derive(Debug, Clone, Default)]
struct Source {
    /// Everything about the passage but its text and its marks.
    passage: SearchPassage,
    /// The title of a note or the subject of an email.
    heading: String,
    text: String,
    /// All of `text` is what was typed.
    is_key: bool,
}

/// What `records` say about `question`, for a model that is to answer it: the
/// best passages of each, in the same order.
///
/// They have to be records that `ctx` has just read (entity, id and title).
/// What hangs off them is checked here, and `limit` is what an outside agent
/// may read of that.
pub async fn about(
    state: &EngineState,
    ctx: &SecurityContext,
    question: &str,
    records: &[(String, Uuid, String)],
    limit: Option<&HashSet<String>>,
) -> Result<Vec<Vec<SearchPassage>>, AppError> {
    let (access, default_shares) = read_access(state, ctx).await?;
    let controls = controls_or_none(state).await;
    let among = Among::new(None, limit, controls.off());
    let timeline = TimelineAccess::new(ctx, &access, &default_shares, &among);
    let query = PreparedQuery::new(state, &controls, question).await;
    let listing = Listing {
        state,
        ctx,
        wanted: &Wanted::new(&query.forms(), &query.country),
        timeline: &timeline,
        excluded: &[],
        audience: Audience::Agent,
    };
    let listed: Vec<Listed<'_>> = records
        .iter()
        .map(|(entity, record_id, title)| Listed {
            entity,
            record_id: *record_id,
            title,
            by_timeline: true,
        })
        .collect();
    Ok(find(&listing, &listed)
        .await
        .into_iter()
        .map(|excerpt| excerpt.passages)
        .collect())
}

/// The part of a long text that says most about `question`: at most about
/// `room` characters, as they are written, with `…` where something was left
/// out. Borrowed when all of it fits. Pure.
pub fn best_part<'a>(text: &'a str, question: &str, room: usize) -> Cow<'a, str> {
    if text.chars().count() <= room {
        return Cow::Borrowed(text);
    }
    let wanted = Wanted::new(
        &QueryForms {
            text: question,
            normalized: &crate::normalize_ar(question),
            stemmed: &index_text(question),
            synonyms: &[],
            phone: None,
        },
        "",
    );
    let words = closest_together(&found_words(text, &wanted), room).unwrap_or(0..0);
    let part = widen(text, words, room);
    let left_out = |rest: &str| {
        if rest.trim().is_empty() {
            ""
        } else {
            "\u{2026}"
        }
    };
    Cow::Owned(format!(
        "{}{}{}",
        left_out(&text[..part.start]),
        &text[part.clone()],
        left_out(&text[part.end..]),
    ))
}

/// Finds what to show of each of `results`, in the same order.
pub(crate) async fn find(listing: &Listing<'_>, results: &[Listed<'_>]) -> Vec<Excerpt> {
    let size = Size::of(listing.audience);
    let wanted = listing.wanted;
    let in_title: Vec<Vec<usize>> = results.iter().map(|r| wanted.in_title(r.title)).collect();
    let reading = Reading {
        listing,
        registry: arc_swap::Guard::into_inner(listing.state.entities.load()),
        results,
        // A title that says it all is enough for a person.
        more: results
            .iter()
            .zip(&in_title)
            .map(|(result, has)| size.always || !wanted.is_said_by(result.title, has))
            .collect(),
        size,
    };
    let items = or_none("notes and emails", reading.best_items().await);
    let live = or_none("the text of the results", reading.live_text(&items).await);
    let files = or_none("the text of files", reading.file_texts().await);

    let mut sources = reading.sources(&items, &live);
    let mut pages = vec![None; results.len()];
    for (place, file) in files {
        pages[place] = pages[place].or(file.passage.page);
        if reading.more[place] {
            sources[place].push(file);
        }
    }
    let mut passages: Vec<Vec<SearchPassage>> = sources
        .iter()
        .enumerate()
        .map(|(place, sources)| {
            let (most, room) = size.at(place);
            choose(sources, wanted, &in_title[place], most, room, size.always)
        })
        .collect();
    fit(&mut passages, size.total);
    if listing.audience == Audience::Agent {
        for passage in passages.iter_mut().flatten() {
            passage.marks.clear();
        }
    }
    passages
        .into_iter()
        .zip(pages)
        .map(|(passages, page)| Excerpt { passages, page })
        .collect()
}

/// Cuts the passages of the results down to `total` characters: every result
/// keeps its best one before any keeps a second. Pure.
fn fit(passages: &mut [Vec<SearchPassage>], total: usize) {
    let mut left = total;
    let mut kept = vec![0; passages.len()];
    for nth in 0..passages.iter().map(Vec::len).max().unwrap_or(0) {
        for (of_one, kept) in passages.iter().zip(&mut kept) {
            // One that did not fit ends it for its result: the next is worse.
            if let Some(passage) = of_one.get(nth).filter(|_| *kept == nth) {
                let chars = passage.text.chars().count();
                if chars <= left {
                    left -= chars;
                    *kept += 1;
                }
            }
        }
    }
    for (of_one, kept) in passages.iter_mut().zip(kept) {
        of_one.truncate(kept);
    }
}

/// What was read, or nothing when it could not be.
fn or_none<T: Default>(what: &str, read: Result<T, sqlx::Error>) -> T {
    read.unwrap_or_else(|error| {
        tracing::warn!(%error, "search: {what} could not be read; shown without");
        T::default()
    })
}

/// An item to read: the place of the result it is about, its kind and its id.
type ItemRef = (usize, String, Uuid);

/// One field of a record or of an item, as it is now.
#[derive(Debug, Clone, sqlx::FromRow)]
struct LiveText {
    entity: String,
    id: Uuid,
    field: String,
    value: String,
    /// For an item: its channel or type, when it was written, and the record it
    /// is about (`entity/id`).
    kind: Option<String>,
    written_at: Option<DateTime<Utc>>,
    about: Option<String>,
}

/// A page of a file, or all of a short one: the document, the entity and field
/// it was uploaded to, the page, the text, and whether it has any of the words.
type FileRow = (
    Uuid,
    Option<String>,
    Option<String>,
    Option<i32>,
    String,
    bool,
);

/// The fields of a record that say something about it: those searched and
/// written in by somebody, without the title, which is shown anyway.
fn telling_fields(meta: &EntityMeta) -> Vec<&AttrInfo> {
    let title = corpus::title_attribute(
        meta.primary_name_attribute.as_deref(),
        &corpus::indexable_attributes(&meta.attrs),
    )
    .map(|a| a.logicalname.as_str());
    corpus::written_attributes(&meta.attrs)
        .into_iter()
        .filter(|a| Some(a.logicalname.as_str()) != title)
        .filter(|a| !POINTERS.contains(&a.logicalname.as_str()))
        .collect()
}

/// Reads the texts of one page of results.
struct Reading<'a> {
    listing: &'a Listing<'a>,
    /// One snapshot, so that every read goes by the same rules.
    registry: Arc<EntityMetaRegistry>,
    results: &'a [Listed<'a>],
    /// Of which results there is more to say than the title does.
    more: Vec<bool>,
    size: Size,
}

impl Reading<'_> {
    async fn pool(&self) -> &sqlx::PgPool {
        let listing = self.listing;
        listing.state.base.read_pool(listing.ctx.user_id).await
    }

    /// Whether the reader of these results may see `field` of `meta` in them.
    fn shows(&self, meta: &EntityMeta, field: &AttrInfo) -> bool {
        field_gate::readable(
            self.listing.ctx,
            &meta.logicalname,
            field,
            meta.primary_name_attribute.as_deref(),
            match self.listing.audience {
                Audience::Human => Surface::Interactive,
                Audience::Agent => Surface::Bulk,
            },
        )
    }

    /// The fields that the passages of a record, or of an item of a timeline,
    /// are read from.
    fn fields_of<'m>(&self, meta: &'m EntityMeta) -> Vec<&'m AttrInfo> {
        let mut fields: Vec<&AttrInfo> = if TIMELINE_KINDS.contains(&meta.logicalname.as_str()) {
            Prose::of(meta).fields().collect()
        } else {
            telling_fields(meta)
        };
        fields.retain(|field| self.shows(meta, field));
        fields
    }

    /// Which items of the timelines to show of the results that were found by
    /// one: of each result those with the most of the words, and of ones alike
    /// the newer.
    async fn best_items(&self) -> Result<Vec<ItemRef>, sqlx::Error> {
        let places: Vec<usize> = (0..self.results.len())
            .filter(|place| self.more[*place] && self.results[*place].by_timeline)
            .collect();
        if places.is_empty() || self.listing.timeline.is_empty() {
            return Ok(Vec::new());
        }
        let of = |place: &usize| self.results[*place];
        let entities: Vec<String> = places.iter().map(|p| of(p).entity.to_owned()).collect();
        let ids: Vec<Uuid> = places.iter().map(|p| of(p).record_id).collect();
        let mut qb: QueryBuilder<Postgres> =
            QueryBuilder::new("SELECT o.nth, x.source_entity, x.source_id FROM UNNEST(");
        qb.push_bind(entities);
        qb.push("::text[], ");
        qb.push_bind(ids);
        qb.push(
            "::uuid[]) WITH ORDINALITY AS o(entity, id, nth) CROSS JOIN LATERAL ( \
               SELECT c.source_entity, c.source_id, max(ts_rank(c.tsv, q.query)) AS rank \
                 FROM record_chunk c, ",
        );
        push_any_of_tsquery(&mut qb, &self.listing.wanted.words);
        qb.push(
            " WHERE c.entity_logicalname = o.entity AND c.record_id = o.id \
                AND c.tsv @@ q.query",
        );
        self.listing.timeline.push(&mut qb, self.listing.excluded);
        qb.push(
            " GROUP BY c.source_entity, c.source_id \
              ORDER BY rank DESC, c.source_id DESC LIMIT ",
        );
        qb.push_bind(self.size.first.0 as i64);
        qb.push(" ) x ORDER BY o.nth, x.rank DESC, x.source_id DESC");
        let rows: Vec<(i64, String, Uuid)> =
            qb.build_query_as().fetch_all(self.pool().await).await?;
        Ok(rows
            .into_iter()
            .filter_map(|(nth, kind, id)| {
                let place = usize::try_from(nth - 1).ok().and_then(|n| places.get(n))?;
                Some((*place, kind, id))
            })
            .collect())
    }

    /// The text of the results and of `items`, field by field, read from their
    /// own tables. A field that may not be read today is not asked for, and a
    /// record that is gone gives nothing.
    async fn live_text(&self, items: &[ItemRef]) -> Result<Vec<LiveText>, sqlx::Error> {
        let mut wanted: BTreeMap<&str, Vec<Uuid>> = BTreeMap::new();
        for (result, more) in self.results.iter().zip(&self.more) {
            if *more {
                wanted
                    .entry(result.entity)
                    .or_default()
                    .push(result.record_id);
            }
        }
        for (_, kind, id) in items {
            wanted.entry(kind).or_default().push(*id);
        }
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        let mut parts = 0;
        for (entity, ids) in wanted {
            let Some(meta) = self.registry.get(entity) else {
                continue;
            };
            let is_item = TIMELINE_KINDS.contains(&entity);
            let fields = self.fields_of(meta);
            if fields.is_empty() {
                continue;
            }
            if parts > 0 {
                qb.push(" UNION ALL ");
            }
            parts += 1;
            qb.push("SELECT ");
            qb.push_bind(entity.to_owned());
            qb.push("::text AS entity, r.id, v.field, left(v.value, ");
            qb.push_bind(MAX_FIELD_CHARS);
            qb.push(") AS value, ");
            if is_item {
                let has = |name: &str| meta.attrs.iter().any(|a| a.logicalname == name);
                qb.push(match (has("channel"), has("activity_type")) {
                    (true, _) => "r.channel::text",
                    (_, true) => "r.activity_type::text",
                    _ => "NULL::text",
                });
                qb.push(" AS kind, ");
                qb.push(if has("sent_at") {
                    "COALESCE(r.sent_at, r.created_at)"
                } else {
                    "r.created_at"
                });
                qb.push(
                    "::timestamptz AS written_at, \
                     r.entity_name::text || '/' || lower(btrim(r.record_id::text))",
                );
            } else {
                qb.push("NULL::text AS kind, NULL::timestamptz AS written_at, NULL::text");
            }
            qb.push(" AS about FROM ");
            qb.push(quote_ident(entity));
            qb.push(" r CROSS JOIN LATERAL ( VALUES ");
            for (nth, field) in fields.iter().enumerate() {
                if nth > 0 {
                    qb.push(", ");
                }
                qb.push("(");
                qb.push_bind(field.logicalname.clone());
                qb.push("::text, r.");
                qb.push(quote_ident(&field.logicalname));
                qb.push("::text)");
            }
            qb.push(" ) AS v(field, value) WHERE r.id = ANY(");
            qb.push_bind(ids);
            qb.push("::uuid[]) AND r.is_active = true AND v.value <> ''");
        }
        if parts == 0 {
            return Ok(Vec::new());
        }
        // Written for the entities of one page, so not worth keeping prepared.
        qb.build_query_as()
            .persistent(false)
            .fetch_all(self.pool().await)
            .await
    }

    /// The pages of the files among the results that have the words, best
    /// first; for a model also where a file begins when none has. Nothing of a
    /// file that is labelled sensitive or encrypted or that its reader may not
    /// see, here or where it was uploaded.
    async fn file_texts(&self) -> Result<Vec<(usize, Source)>, sqlx::Error> {
        let documents: Vec<Uuid> = self
            .results
            .iter()
            .filter(|result| result.entity == DOCUMENT_ENTITY)
            .map(|result| result.record_id)
            .collect();
        let may_show = |entity: &str, name: &str| -> bool {
            let meta = self.registry.get(entity);
            let field = meta.and_then(|m| m.attrs.iter().find(|a| a.logicalname == name));
            corpus::file_text_allowed(field)
                && meta
                    .zip(field)
                    .is_none_or(|(meta, field)| self.shows(meta, field))
        };
        if documents.is_empty() || !may_show(DOCUMENT_ENTITY, "file") {
            return Ok(Vec::new());
        }
        let own_fields: Vec<String> = self
            .registry
            .get(DOCUMENT_ENTITY)
            .map(|meta| meta.attrs.iter().map(|a| a.logicalname.clone()).collect())
            .unwrap_or_default();

        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
            "SELECT d.id, d.entity_name::text, d.source_field::text, x.page, x.text, x.matched \
               FROM attome_document d JOIN document_text t ON t.file_key = d.file, ",
        );
        push_any_of_tsquery(&mut qb, &self.listing.wanted.words);
        qb.push(
            ", LATERAL ( ( SELECT c.page, c.text_display AS text, c.tsv @@ q.query AS matched, \
                                  ts_rank(c.tsv, q.query) AS rank, c.ordinal \
                             FROM record_chunk c \
                            WHERE c.source_id = d.id AND c.source_entity = ",
        );
        qb.push_bind(DOCUMENT_ENTITY);
        // The document's own long fields are passages of it as well. They are
        // read where they are written, like any record's.
        qb.push(" AND (c.page IS NOT NULL OR c.heading_path[1] <> ALL(");
        qb.push_bind(own_fields);
        qb.push("::text[]))");
        if !self.size.always {
            qb.push(" AND c.tsv @@ q.query");
        }
        qb.push(" ORDER BY rank DESC, c.ordinal LIMIT ");
        qb.push_bind(self.size.first.0 as i64);
        // A file as short as this has no passages: it is one.
        qb.push(
            " ) UNION ALL SELECT NULL::integer, t.content_text, false, 0::real, 0 \
                           WHERE length(replace(t.content_text, ",
        );
        qb.push_bind(PAGE_BREAK.to_string());
        qb.push("::text, '')) < ");
        qb.push_bind(MIN_FIELD_CHARS as i32);
        qb.push(" ) x WHERE d.is_active = true AND d.id = ANY(");
        qb.push_bind(documents);
        qb.push("::uuid[]) ORDER BY d.id, x.rank DESC, x.ordinal");
        let rows: Vec<FileRow> = qb.build_query_as().fetch_all(self.pool().await).await?;

        Ok(rows
            .into_iter()
            .filter_map(|(id, entity, uploaded_to, page, text, matched)| {
                let shown = may_show(
                    &entity.unwrap_or_default(),
                    &uploaded_to.unwrap_or_default(),
                );
                let place = self
                    .results
                    .iter()
                    .position(|r| r.record_id == id && r.entity == DOCUMENT_ENTITY)?;
                let source = Source {
                    passage: SearchPassage {
                        page: page.filter(|_| matched),
                        ..SearchPassage::default()
                    },
                    text,
                    ..Source::default()
                };
                shown.then_some((place, source))
            })
            .collect())
    }

    /// What was read, with the results it is about: the fields of the record in
    /// the order of its metadata, then the items, the best first.
    fn sources(&self, items: &[ItemRef], live: &[LiveText]) -> Vec<Vec<Source>> {
        let rows: HashMap<(&str, Uuid, &str), &LiveText> = live
            .iter()
            .map(|row| ((row.entity.as_str(), row.id, row.field.as_str()), row))
            .collect();
        let mut sources = vec![Vec::new(); self.results.len()];
        for (place, result) in self.results.iter().enumerate() {
            let Some(meta) = self.registry.get(result.entity) else {
                continue;
            };
            for field in self.fields_of(meta) {
                let name = field.logicalname.as_str();
                if let Some(row) = rows.get(&(result.entity, result.record_id, name)) {
                    sources[place].push(Source {
                        passage: SearchPassage {
                            field: Some(name.to_owned()),
                            ..SearchPassage::default()
                        },
                        heading: String::new(),
                        is_key: self.listing.wanted.is_key(name, &row.value),
                        text: corpus::index_value(field, row.value.clone()),
                    });
                }
            }
        }
        for (place, kind, id) in items {
            let Some(meta) = self.registry.get(kind) else {
                continue;
            };
            let result = &self.results[*place];
            // Moved to another record since it was indexed, it is that one's.
            let about = format!("{}/{}", result.entity, result.record_id);
            let prose = Prose::of(meta);
            let mut item: Option<&LiveText> = None;
            let mut read = |field: &AttrInfo| -> Option<String> {
                let row = rows
                    .get(&(kind.as_str(), *id, field.logicalname.as_str()))
                    .filter(|row| row.about.as_deref() == Some(about.as_str()))?;
                item = Some(*row);
                Some(readable(field, row.value.clone()))
            };
            let heading = prose.heading.and_then(&mut read).unwrap_or_default();
            let text: Vec<String> = prose.text.iter().filter_map(|field| read(field)).collect();
            if let Some(item) = item {
                sources[*place].push(Source {
                    passage: SearchPassage {
                        source_entity: Some(kind.clone()),
                        source_id: Some(*id),
                        source_kind: item.kind.clone(),
                        written_at: item.written_at,
                        ..SearchPassage::default()
                    },
                    heading,
                    text: text.join("\n"),
                    is_key: false,
                });
            }
        }
        sources
    }
}

/// A wanted word where it stands in a text: in bytes, and in characters for
/// how much there is between two of them.
#[derive(Debug, Clone, PartialEq, Eq)]
struct FoundWord {
    at: Range<usize>,
    chars: Range<usize>,
    /// Which of the wanted words it is.
    number: usize,
}

/// The wanted words of a text, in order.
fn found_words(text: &str, wanted: &Wanted) -> Vec<FoundWord> {
    let (mut byte, mut char) = (0, 0);
    let mut found = Vec::new();
    for at in written_words(text) {
        let Some(number) = wanted.number(&text[at.clone()]) else {
            continue;
        };
        char += text[byte..at.start].chars().count();
        let start = char;
        char += text[at.clone()].chars().count();
        byte = at.end;
        found.push(FoundWord {
            at,
            chars: start..char,
            number,
        });
    }
    found
}

/// A passage cut from a source, and what speaks for it.
#[derive(Debug)]
struct Cut {
    passage: SearchPassage,
    is_key: bool,
    /// The different wanted words in it, and how many of them the title lacks.
    words: usize,
    new_words: usize,
}

/// The passages to show of one result: at most `most`, of at most about `room`
/// characters each, the ones with the most of the wanted words first. Pure.
///
/// A person is shown nothing the title says already. A model (`always`) is, and
/// is shown how the longest text begins when no text has any of the words.
fn choose(
    sources: &[Source],
    wanted: &Wanted,
    in_title: &[usize],
    most: usize,
    room: usize,
    always: bool,
) -> Vec<SearchPassage> {
    let mut cuts: Vec<Cut> = sources
        .iter()
        .flat_map(|source| cuts_of(source, wanted, in_title, most, room))
        .filter(|cut| always || cut.is_key || cut.new_words > 0)
        .collect();
    // Stable, so that ones alike stay in the order of their sources.
    cuts.sort_by_key(|cut| Reverse((cut.is_key, cut.new_words, cut.words)));
    cuts.truncate(most);
    if cuts.is_empty() && always {
        return sources
            .iter()
            .max_by_key(|source| source.text.len())
            .map(|source| render(source, widen(&source.text, 0..0, room), &[], &[]))
            .filter(|passage| !passage.text.is_empty())
            .into_iter()
            .collect();
    }
    cuts.into_iter().map(|cut| cut.passage).collect()
}

/// The best passages of one source, no two of them the same words of it.
fn cuts_of(
    source: &Source,
    wanted: &Wanted,
    in_title: &[usize],
    most: usize,
    room: usize,
) -> Vec<Cut> {
    let whole = 0..source.text.len();
    if source.is_key {
        let start = whole.end - source.text.trim_start().len();
        let all = FoundWord {
            at: start..source.text.trim_end().len(),
            chars: 0..0,
            number: 0,
        };
        return vec![Cut {
            passage: render(source, whole, &[all], &[]),
            is_key: true,
            words: wanted.typed,
            new_words: wanted.typed,
        }];
    }
    let in_heading = found_words(&source.heading, wanted);
    let heading_chars = source.heading.chars().count().min(MAX_HEADING_CHARS);
    let room = room.saturating_sub(heading_chars).max(room / 2);
    let mut left = found_words(&source.text, wanted);
    let mut cuts = Vec::new();
    while cuts.len() < most {
        let window = match closest_together(&left, room) {
            Some(words) => widen(&source.text, words, room),
            // Its heading has some, and the text goes with it.
            None if cuts.is_empty() && !in_heading.is_empty() => widen(&source.text, 0..0, room),
            None => break,
        };
        let (inside, outside): (Vec<FoundWord>, Vec<FoundWord>) = left
            .into_iter()
            .partition(|word| window.start <= word.at.start && word.at.end <= window.end);
        left = outside;
        let mut numbers: Vec<usize> = inside.iter().chain(&in_heading).map(|w| w.number).collect();
        numbers.sort_unstable();
        numbers.dedup();
        cuts.push(Cut {
            passage: render(source, window, &inside, &in_heading),
            is_key: false,
            words: numbers.len(),
            new_words: numbers.iter().filter(|n| !in_title.contains(n)).count(),
        });
    }
    cuts
}

/// The stretch of a text, in bytes, of at most `room` characters that has the
/// most different ones of the `found` words, and of those the shortest: a
/// phrase stands closer together than its words do by chance.
fn closest_together(found: &[FoundWord], room: usize) -> Option<Range<usize>> {
    let mut best: Option<(Reverse<usize>, usize, Range<usize>)> = None;
    for (first, start) in found.iter().enumerate() {
        let mut seen: Vec<usize> = Vec::new();
        let mut end = start;
        for word in &found[first..] {
            if word.chars.end - start.chars.start > room {
                break;
            }
            if !seen.contains(&word.number) {
                seen.push(word.number);
                end = word;
            }
        }
        let length = end.chars.end - start.chars.start;
        if !seen.is_empty()
            && best.as_ref().is_none_or(|(most, shortest, _)| {
                (Reverse(seen.len()), length) < (*most, *shortest)
            })
        {
            best = Some((Reverse(seen.len()), length, start.at.start..end.at.end));
        }
    }
    best.map(|(.., at)| at)
}

/// A character that ends a sentence, when a space follows it.
fn ends_sentence(ch: char) -> bool {
    matches!(ch, '.' | '!' | '?' | '\u{2026}' | '\u{061F}' | '\u{06D4}')
}

/// Widens a stretch of a text to about `room` characters that read well: from
/// the beginning of the sentence when that is near and of a word when it is
/// not, to the end of a word.
fn widen(text: &str, words: Range<usize>, room: usize) -> Range<usize> {
    let spare = room.saturating_sub(text[words.clone()].chars().count());
    let mut start = words.start;
    let mut sentence = None;
    let mut after = None;
    for (steps, (at, ch)) in text[..words.start].char_indices().rev().enumerate() {
        let next = at + ch.len_utf8();
        if ch == '\n' || (ends_sentence(ch) && after.is_some_and(char::is_whitespace)) {
            sentence = Some(next);
            break;
        }
        // Up to two thirds of the room for the beginning of the sentence, or
        // one third of it.
        if steps >= spare * 2 / 3 {
            break;
        }
        if ch.is_whitespace() && steps < spare / 3 {
            start = next;
        }
        if at == 0 {
            sentence = Some(0);
        }
        after = Some(ch);
    }
    let start = sentence.unwrap_or(start);
    // The space after the sentence before it.
    let start = words.end - text[start..words.end].trim_start().len();

    let spare = room.saturating_sub(text[start..words.end].chars().count());
    let mut end = words.end;
    let mut chars = text[words.end..].char_indices();
    for (at, ch) in chars.by_ref().take(spare) {
        if ch.is_whitespace() {
            end = words.end + at;
        }
    }
    match chars.next() {
        None => end = text.len(),
        Some((at, ch)) if ch.is_whitespace() => end = words.end + at,
        // One word longer than the room.
        Some((at, _)) if end == start => end = words.end + at,
        Some(_) => {}
    }
    start..end
}

/// A passage being put together, on one line.
#[derive(Debug, Default)]
struct Line {
    text: String,
    /// The length of `text` as marks count it.
    units: u32,
    marks: Vec<PassageMark>,
}

impl Line {
    fn push(&mut self, ch: char) {
        let ch = if ch.is_whitespace() || ch.is_control() {
            ' '
        } else {
            ch
        };
        if ch == ' ' && (self.text.is_empty() || self.text.ends_with(' ')) {
            return;
        }
        self.text.push(ch);
        self.units += ch.len_utf16() as u32;
    }

    /// Adds the part `at` of `text`, the `found` words in it marked.
    fn push_part(&mut self, text: &str, at: Range<usize>, found: &[FoundWord]) {
        let mut found = found
            .iter()
            .filter(|word| at.start <= word.at.start && word.at.end <= at.end)
            .peekable();
        let mut start = 0;
        for (offset, ch) in text[at.clone()].char_indices() {
            let position = at.start + offset;
            if found.peek().is_some_and(|word| word.at.start == position) {
                start = self.units;
            }
            self.push(ch);
            let ended = found.next_if(|word| word.at.end == position + ch.len_utf8());
            if ended.is_some() {
                self.marks.push(PassageMark {
                    start,
                    length: self.units - start,
                });
            }
        }
    }
}

/// The part `window` of a source as it is shown: after its heading, unless it
/// begins with that itself, and with `…` where something was left out.
fn render(
    source: &Source,
    window: Range<usize>,
    found: &[FoundWord],
    in_heading: &[FoundWord],
) -> SearchPassage {
    let mut line = Line::default();
    let text = source.text.as_str();
    let is_said = window.start == 0 && repeats(&source.heading, text);
    if !source.heading.trim().is_empty() && !is_said {
        let heading = widen(&source.heading, 0..0, MAX_HEADING_CHARS);
        let cut = heading.end < source.heading.trim_end().len();
        line.push_part(&source.heading, heading, in_heading);
        if cut {
            line.push('\u{2026}');
        }
        if !text.trim().is_empty() {
            " \u{2014} ".chars().for_each(|ch| line.push(ch));
        }
    }
    if !text[..window.start].trim().is_empty() {
        line.push('\u{2026}');
    }
    let cut = !text[window.end..].trim().is_empty();
    line.push_part(text, window, found);
    if cut {
        line.push('\u{2026}');
    }
    line.text.truncate(line.text.trim_end().len());
    SearchPassage {
        text: line.text,
        marks: line.marks,
        ..source.passage.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(query: &str, synonyms: &[&str]) -> Wanted {
        let synonyms: Vec<String> = synonyms.iter().map(|s| index_text(s)).collect();
        Wanted::new(
            &QueryForms {
                text: query,
                normalized: &crate::normalize_ar(query),
                stemmed: &index_text(query),
                synonyms: &synonyms,
                phone: corpus::phone_query_key(query, "SA").as_deref(),
            },
            "SA",
        )
    }

    fn text(text: &str) -> Source {
        Source {
            text: text.to_owned(),
            ..Source::default()
        }
    }

    fn note(heading: &str, body: &str) -> Source {
        Source {
            heading: heading.to_owned(),
            ..text(body)
        }
    }

    /// What a person sees of a record with these texts, the words in brackets.
    fn seen(sources: &[Source], query: &str, title: &str, room: usize) -> Option<String> {
        let wanted = wanted(query, &[]);
        let in_title = wanted.in_title(title);
        choose(sources, &wanted, &in_title, 1, room, false)
            .first()
            .map(marked)
    }

    /// Reads the marks as a browser does, by UTF-16 units.
    fn marked(passage: &SearchPassage) -> String {
        let units: Vec<u16> = passage.text.encode_utf16().collect();
        let mut out = String::new();
        let mut at = 0;
        for mark in &passage.marks {
            let (start, end) = (mark.start as usize, (mark.start + mark.length) as usize);
            out.push_str(&String::from_utf16(&units[at..start]).expect("whole characters"));
            out.push('[');
            out.push_str(&String::from_utf16(&units[start..end]).expect("whole characters"));
            out.push(']');
            at = end;
        }
        out.push_str(&String::from_utf16(&units[at..]).expect("whole characters"));
        out
    }

    /// The words are marked as they are written, though they were found by
    /// their stems: another ending, another case, vowel signs, an emoji before
    /// them.
    #[test]
    fn the_words_that_were_found_are_marked_as_they_are_written() {
        assert_eq!(
            seen(
                &[text(
                    "🙂 The Zebra scanner's battery fails.\n\nScanners: 40."
                )],
                "which customer uses zebra scanners",
                "Gulf Falcon",
                240
            )
            .as_deref(),
            Some("🙂 The [Zebra] [scanner]'s battery fails. [Scanners]: 40.")
        );
        assert_eq!(
            seen(
                &[text("اتَّصَلَ المديرُ بشأن العقود القديمة")],
                "عقد المدير",
                "",
                240
            )
            .as_deref(),
            Some("اتَّصَلَ [المديرُ] بشأن العقود القديمة")
        );
    }

    /// Of a long text the part with the most of the words, and of two such
    /// parts the one where they stand closer together.
    #[test]
    fn the_part_with_the_most_words_is_shown() {
        let filler = "Nothing of interest was said here today. ".repeat(20);
        let long = format!(
            "The roof was inspected. {filler}The roof over the warehouse was \
             found to have leaked. {filler}The warehouse roof leaked again. {filler}"
        );
        assert_eq!(
            seen(&[text(&long)], "warehouse roof leaked", "", 60).as_deref(),
            Some("…The [warehouse] [roof] [leaked] again. Nothing of interest was…")
        );
        // Another text has more of them.
        assert_eq!(
            seen(
                &[text("The roof is new."), text("Roof of the warehouse")],
                "warehouse roof leaked",
                "",
                60
            )
            .as_deref(),
            Some("[Roof] of the [warehouse]")
        );
    }

    /// A passage begins where its sentence does, when that is near, and at a
    /// word when it is not.
    #[test]
    fn a_passage_begins_and_ends_at_a_word() {
        let long = "We met. After lunch the driver told us that the northern gate \
                    was shut and would stay shut until the inspection was over.";
        assert_eq!(
            seen(&[text(long)], "gate", "", 60).as_deref(),
            Some("…the northern [gate] was shut and would stay shut until the…")
        );
        assert_eq!(
            seen(&[text(long)], "gate", "", 90).as_deref(),
            Some(
                "…After lunch the driver told us that the northern [gate] was shut and would \
                 stay shut until…"
            )
        );
    }

    /// What the title says is not said again to a person: they are shown what
    /// it does not say, or nothing. A model is always told something.
    #[test]
    fn a_person_is_shown_only_what_the_title_does_not_say() {
        let texts = [text("Gulf Falcon ships by sea."), text("Penalty: 2% a day")];
        assert_eq!(
            seen(&texts, "gulf falcon", "Gulf Falcon Logistics", 240),
            None
        );
        assert_eq!(
            seen(&texts, "falcon penalty", "Gulf Falcon Logistics", 240).as_deref(),
            Some("[Penalty]: 2% a day")
        );

        let model = |query: &str| -> Vec<String> {
            let wanted = wanted(query, &[]);
            let in_title = wanted.in_title("Gulf Falcon Logistics");
            choose(&texts, &wanted, &in_title, 3, 500, true)
                .iter()
                .map(marked)
                .collect()
        };
        assert_eq!(model("gulf falcon"), ["[Gulf] [Falcon] ships by sea."]);
        assert_eq!(
            model("falcon penalty"),
            ["[Penalty]: 2% a day", "Gulf [Falcon] ships by sea."]
        );
        assert_eq!(
            model("roof"),
            ["Gulf Falcon ships by sea."],
            "how it begins"
        );
    }

    /// The title of a note comes with what it says, and once.
    #[test]
    fn a_note_is_shown_under_its_title() {
        assert_eq!(
            seen(&[note("Site visit", "The roof leaked.")], "roof", "", 240).as_deref(),
            Some("Site visit \u{2014} The [roof] leaked.")
        );
        // The match can be in the title alone, or all there is.
        assert_eq!(
            seen(&[note("Roof repair", "Call them.")], "roof", "", 240).as_deref(),
            Some("[Roof] repair \u{2014} Call them.")
        );
        assert_eq!(
            seen(&[note("Roof repair", "")], "roof", "", 240).as_deref(),
            Some("[Roof] repair")
        );
        // The notes panel names a note after its first line.
        assert_eq!(
            seen(
                &[note("The roof leaked", "The roof leaked\nCall them.")],
                "roof",
                "",
                240
            )
            .as_deref(),
            Some("The [roof] leaked Call them.")
        );
    }

    /// A number is found however it is written, and shown as it is.
    #[test]
    fn a_number_is_shown_as_it_is_written() {
        let phone = |name: &str, value: &str, query: &str| {
            let wanted = wanted(query, &[]);
            Source {
                is_key: wanted.is_key(name, value),
                ..text(value)
            }
        };
        let numbers = [
            phone("mobile_phone", "+966 50 123 4567", "0501234567"),
            text("Ask for Omar"),
        ];
        assert_eq!(
            seen(&numbers, "0501234567", "Omar", 240).as_deref(),
            Some("[+966 50 123 4567]")
        );
        assert!(phone("cr_number", "CR-90017-3", "cr900173").is_key);
        assert!(!phone("cr_number", "CR-90017-4", "cr900173").is_key);
    }

    /// Another name for what was typed is what was found.
    #[test]
    fn another_name_is_marked_too() {
        let wanted = wanted("KSA office", &["Saudi Arabia"]);
        let shown = choose(
            &[text("Based in Saudi Arabia.")],
            &wanted,
            &[],
            1,
            240,
            false,
        );
        assert_eq!(marked(&shown[0]), "Based in [Saudi] [Arabia].");
    }

    /// Several passages of one text are different parts of it.
    #[test]
    fn passages_of_one_text_do_not_repeat_each_other() {
        let long = "The roof leaked in May and was mended by the tenant. ".repeat(12);
        let wanted = wanted("roof", &[]);
        let shown = choose(&[text(&long)], &wanted, &[], 3, 100, true);
        assert_eq!(shown.len(), 3);
        for passage in &shown {
            assert!(!passage.marks.is_empty());
            assert!(passage.text.chars().count() <= 102, "{:?}", passage.text);
        }
    }

    /// A model hears something of every result before it hears more of the first.
    #[test]
    fn room_goes_to_the_best_passage_of_every_result_first() {
        let of = |lengths: &[usize]| -> Vec<SearchPassage> {
            lengths
                .iter()
                .map(|chars| SearchPassage {
                    text: "\u{0628}".repeat(*chars),
                    ..SearchPassage::default()
                })
                .collect()
        };
        let kept = |total: usize| -> Vec<usize> {
            let mut passages = vec![of(&[40, 40, 10]), of(&[40, 30]), of(&[]), of(&[20])];
            fit(&mut passages, total);
            passages.iter().map(Vec::len).collect()
        };
        assert_eq!(kept(usize::MAX), [3, 2, 0, 1]);
        assert_eq!(kept(170), [2, 2, 0, 1]);
        // The second of the first result does not fit, and its third, though
        // short enough, is not shown in place of a better one.
        assert_eq!(kept(130), [1, 2, 0, 1]);
        assert_eq!(kept(100), [1, 1, 0, 1]);
        assert_eq!(kept(50), [1, 0, 0, 0]);
        assert_eq!(kept(0), [0, 0, 0, 0]);
    }

    /// Of a long article a model gets the part that is about its question, with
    /// the lines as they are.
    #[test]
    fn a_long_text_is_cut_to_the_part_that_is_asked_about() {
        let steps = "Refunds:\n1. Ask for the receipt.\n2. Pay within 30 days.\n";
        assert!(matches!(
            best_part(steps, "refund", 200),
            Cow::Borrowed(whole) if whole == steps
        ));
        let filler = "Nothing about money is said here. ".repeat(40);
        let long = format!("{filler}\n\n{steps}\n{filler}");
        assert_eq!(
            best_part(&long, "how long do refunds take, in days", 70),
            "\u{2026}Refunds:\n1. Ask for the receipt.\n2. Pay within 30 days.\n\nNothing about\u{2026}"
        );
        // Of one that says nothing about it, the beginning.
        assert_eq!(
            best_part(&long, "parking", 40),
            "Nothing about money is said here.\u{2026}"
        );
    }

    /// Whatever is written and however little room there is, a passage is cut
    /// between characters, is no longer than it may be and marks whole words.
    #[test]
    fn any_text_can_be_cut_anywhere() {
        let mixed = "مُحَمَّد 🙂 roof\u{a0}السقف,roof.  Roof's\n\nx\t👩‍👩‍👧 cafe\u{301} السَّقْف roof…";
        for query in ["roof", "السقف roof", "cafe x", "nothing"] {
            let wanted = wanted(query, &[]);
            for from in (0..mixed.len()).filter(|at| mixed.is_char_boundary(*at)) {
                for room in [0, 1, 5, 17, 40, 500] {
                    assert!(best_part(&mixed[from..], query, room).chars().count() <= room + 20);
                    for source in [text(&mixed[from..]), note("Roof 🙂 السقف", &mixed[from..])]
                    {
                        for passage in choose(&[source], &wanted, &[], 3, room, true) {
                            let shown = marked(&passage);
                            let longest = room.max(20) + MAX_HEADING_CHARS + 5;
                            assert!(passage.text.chars().count() <= longest, "{shown:?}");
                            assert!(!passage.text.contains(['\n', '\t']), "{shown:?}");
                        }
                    }
                }
            }
        }
    }
}
