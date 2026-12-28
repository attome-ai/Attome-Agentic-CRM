//! The query surface (TODO-017), with the caps that keep it affordable
//! (TODO-018).
//!
//! ## Why `Total` is an enum
//!
//! The earlier plan mandated `PaginatedResponse` — which carries an exact
//! `total` — **and** a 500-row candidate ceiling. Both cannot hold. An exact
//! total is a second full pass with the whole permission predicate applied,
//! which on a 100k-row match is ~400 ms *by itself* — over the fast-read pool's
//! 500 ms `statement_timeout` before any of the actual work.
//!
//! So the contract says what is true: [`Total::Exact`] when the match set was
//! genuinely bounded, [`Total::AtLeast`] when it was cut off. A UI that renders
//! "about 500+" is honest; one that renders "500" because that is where the
//! ceiling fell is not, and users make decisions on that number.
//!
//! ## Why the caps are not optional
//!
//! Search is the most expensive endpoint in the product and typeahead fires
//! per keystroke. GIN cost is roughly linear in term count, so **a 500-term
//! `tsquery` is a cheap authenticated denial of service** — no exploit, just a
//! long paste into a search box. [`MAX_QUERY_BYTES`] and [`MAX_QUERY_TERMS`]
//! reject it before it reaches PostgreSQL, rather than after.

use std::sync::LazyLock;

use attome_core::EngineState;
use attome_server::authz::{Authorized, Privilege, SelfService, area};
use attome_server::security::{AccessLevel, SecurityContext};
use attome_types::{
    AppError, DEFAULT_PAGE_SIZE, ErrorResponse, OnePageQuery, PageBase, PageWindow,
    PaginatedResponse,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::{get, patch},
};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::access_cache::AccessMapCache;
use crate::knowledge::{DEFAULT_KNOWLEDGE_LIMIT, KnowledgeCitation, MAX_KNOWLEDGE_LIMIT};
use crate::legs::fuse::{any_leg_full, build_phase, interpret_counts};
use crate::legs::stage1::{
    ExactKeyLeg, FuzzyLeg, LexicalLeg, MAX_WORD_LEGS, PhoneKeyLeg, PrefixLeg, SynonymLeg,
    TranslitKeyLeg, word_legs,
};
use crate::legs::timeline::{TimelineAccess, in_timeline, looked_for, timeline_legs};
use crate::legs::{Among, Completeness, LegPhase, SqlLeg, Within};
use crate::passages::{Excerpt, Listed, Listing, SearchPassage, Wanted};
use crate::router::{Audience, Route};
use crate::telemetry::GapTopic;

/// An owner id and name as the facet read gives them.
type OwnerRow = (Option<Uuid>, Option<String>);

/// Process-local, keyed on `"{user_id}:{epoch}"`. A static rather than state on
/// `EngineState` because it holds nothing per-deployment and needs no wiring —
/// see `access_cache`'s header for why in-process is correct here.
static ACCESS_MAPS: LazyLock<AccessMapCache> = LazyLock::new(AccessMapCache::new);

/// The ranker that produced an ordering, recorded on every impression.
///
/// A log spanning a ranker change is otherwise one population pretending to be
/// two — every later comparison silently averages across a change nobody can
/// see in the data. Bump this whenever the ordering logic changes in a way
/// that could move results.
const RANKER_ID: &str = "rrf/v4";

/// Per-route statement timeout.
///
/// Tightened from the pool's 500 ms baseline rather than replacing it —
/// `pool.rs` records what removing that baseline cost last time. An identifier
/// is a few index probes; anything else reads the text of what it matches.
fn statement_timeout_ms(route: &Route) -> i64 {
    match route {
        Route::Exact => 250,
        _ => 500,
    }
}

/// A query in the forms its legs look it up in.
#[derive(Debug, Clone, Copy)]
pub struct QueryForms<'a> {
    /// What the caller typed, without the query syntax and the stop words.
    pub text: &'a str,
    /// [`crate::normalize_ar`] of it: how titles and keys are kept.
    pub normalized: &'a str,
    /// [`crate::project::index_text`] of it: how text is kept.
    pub stemmed: &'a str,
    /// Other names for what it names, in index form.
    pub synonyms: &'a [String],
    /// Its international form, when it is a phone number.
    pub phone: Option<&'a str>,
}

/// A query made ready to be looked up, and what its forms are kept in.
pub(crate) struct PreparedQuery {
    text: String,
    normalized: String,
    stemmed: String,
    synonyms: Vec<String>,
    phone: Option<String>,
    /// Where a phone number without its country's code is from.
    pub country: String,
}

impl PreparedQuery {
    /// `text` is a query without its syntax ([`crate::dsl`]).
    pub async fn new(
        state: &EngineState,
        controls: &crate::controls::Controls,
        text: &str,
    ) -> Self {
        let text = controls.without_stopwords(text);
        let normalized = crate::normalize_ar(&text);
        // C10-T1: glossary synonyms widen a full search. A glossary that
        // cannot be read widens nothing; the search itself goes ahead.
        let mut synonyms: Vec<String> = match crate::glossary::approved_terms(&state.base.db).await
        {
            Ok(terms) => crate::glossary::alternatives(&text, &terms)
                .iter()
                .map(|a| crate::project::index_text(a))
                .filter(|a| !a.trim().is_empty())
                .collect(),
            Err(error) => {
                tracing::warn!(?error, "search: glossary synonyms unavailable");
                Vec::new()
            }
        };
        // A25-T3: the search synonyms widen it the same way.
        for alternative in controls.alternatives(&normalized) {
            let stemmed_alt = crate::project::index_text(&alternative);
            if !stemmed_alt.trim().is_empty() && !synonyms.contains(&stemmed_alt) {
                synonyms.push(stemmed_alt);
            }
        }
        let country = attome_core::setting_registry()
            .get("core.default_country")
            .map(|d| state.settings.load().resolve(d, None, None).0)
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        Self {
            stemmed: crate::project::index_text(&text),
            phone: crate::corpus::phone_query_key(&text, &country),
            text,
            normalized,
            synonyms,
            country,
        }
    }

    pub fn forms(&self) -> QueryForms<'_> {
        QueryForms {
            text: &self.text,
            normalized: &self.normalized,
            stemmed: &self.stemmed,
            synonyms: &self.synonyms,
            phone: self.phone.as_deref(),
        }
    }
}

/// A25-T3: the administrator's synonyms, stop words, boosts and pins. A
/// snapshot that cannot be read leaves a search untuned.
pub(crate) async fn controls_or_none(
    state: &EngineState,
) -> std::sync::Arc<crate::controls::Controls> {
    match crate::controls::load(&state.base.db).await {
        Ok(controls) => controls,
        Err(error) => {
            tracing::warn!(?error, "search: ranking controls unavailable");
            std::sync::Arc::new(crate::controls::Controls::default())
        }
    }
}

/// What `ctx` may read: how far into each entity, and the entities whose
/// records are shared with them by default.
///
/// The first is from cache when this caller has one at this epoch. A
/// typeahead firing per keystroke must not rebuild it ten times for one name,
/// and the epoch in the key means a revoked caller cannot reach the entry they
/// had before the revocation (TODO-020).
pub(crate) async fn read_access(
    state: &EngineState,
    ctx: &SecurityContext,
) -> Result<
    (
        std::sync::Arc<crate::access_cache::AccessMap>,
        std::collections::HashSet<Uuid>,
    ),
    AppError,
> {
    let access_map = match ACCESS_MAPS.get(ctx).await {
        Some(cached) => cached,
        None => {
            let resolved = attome_security::resolve_all_entity_access_levels(
                &state.base.db,
                ctx.user_id,
                attome_security::RecordAction::Read,
            )
            .await?;
            ACCESS_MAPS.put(ctx, resolved).await
        }
    };
    let default_shares = attome_security::resolve_default_share_entities(
        &state.base.db,
        ctx.user_id,
        &ctx.team_ids,
        attome_security::RecordAction::Read
            .share_capability()
            .as_i16(),
    )
    .await?;
    Ok((access_map, default_shares))
}

/// The legs a route runs: those that look for the query itself, then those
/// that look for what comes closest when it is nowhere
/// ([`LegPhase::Closest`], [`LegPhase::Spelling`]).
///
/// Building them here, from the route, is what makes "the router selects among
/// strategies" concrete — a leg set assembled anywhere else would be a second
/// routing decision. The legs that look in what is written about the records
/// ([`timeline_legs`]) follow it. Public, with [`only_close`],
/// [`spelling_legs`] and [`add_closest`], for the retrieval tests, which score
/// what the route runs.
pub fn legs_for(route: &Route, query: &QueryForms<'_>) -> Vec<Box<dyn SqlLeg>> {
    // A user who quotes has said they mean these words in this order. Relaxing
    // that is the most irritating thing a search box does.
    if matches!(route, Route::Phrase) {
        return vec![Box::new(LexicalLeg::in_order(query.stemmed))];
    }
    let normalized = query.normalized;
    let mut legs: Vec<Box<dyn SqlLeg>> = vec![
        Box::new(ExactKeyLeg {
            normalized_query: normalized.to_owned(),
        }),
        Box::new(PrefixLeg {
            normalized_query: normalized.to_owned(),
        }),
    ];
    // A25-T2: a phone typed locally also finds its international key.
    if let Some(phone) = query.phone.filter(|p| *p != normalized) {
        legs.push(Box::new(PhoneKeyLeg {
            phone_key: phone.to_owned(),
        }));
    }
    // The parts of an identifier belong together, and one that is nowhere is
    // not a typo for another.
    if matches!(route, Route::Exact) {
        legs.push(Box::new(LexicalLeg::in_order(query.stemmed)));
        return legs;
    }
    legs.push(Box::new(LexicalLeg::all_words(query.stemmed)));
    // A25-T12: a name typed in the other script finds its record.
    if let Some(key) = crate::corpus::translit_query_key(normalized) {
        legs.push(Box::new(TranslitKeyLeg { key }));
    }
    // C10-T1, A25-T3: the other names for what the query names.
    if !query.synonyms.is_empty() {
        legs.push(Box::new(SynonymLeg {
            stemmed_alternatives: query.synonyms.to_vec(),
        }));
    }
    // With some of the words, or spelt alike.
    legs.extend(word_legs(query.text));
    legs.push(Box::new(FuzzyLeg {
        normalized_query: normalized.to_owned(),
        deferred: true,
        ..FuzzyLeg::default()
    }));
    legs
}

/// `legs`, each looking `among` those entities only.
fn within<'a>(legs: Vec<Box<dyn SqlLeg + 'a>>, among: &Among) -> Vec<Box<dyn SqlLeg + 'a>> {
    if among.is_everything() {
        return legs;
    }
    legs.into_iter()
        .map(|leg| -> Box<dyn SqlLeg + 'a> {
            Box::new(Within {
                leg,
                among: among.clone(),
            })
        })
        .collect()
}

/// Whether the legs that found a record only looked for what is close to the
/// query: by meaning, by spelling, or by one of its words. A pinned record is
/// an administrator's own answer, so it is not.
pub fn only_close(matched_legs: &[String]) -> bool {
    matched_legs
        .iter()
        .all(|leg| leg.starts_with("R4.") || leg.starts_with("R5."))
}

/// Which of `legs` look up the words of `text` one at a time. None when some of
/// its words have no leg: of very many only the longest are looked up.
fn word_by_word(text: &str, legs: &[&dyn SqlLeg]) -> Vec<&'static str> {
    if crate::project::content_terms(text).len() > MAX_WORD_LEGS {
        return Vec::new();
    }
    legs.iter()
        .map(|leg| leg.id())
        .filter(|id| id.starts_with("R4.word"))
        .collect()
}

/// Whether a record has every one of the words that `by_word` look up
/// ([`word_by_word`]), its own text and what is written about it taken
/// together: `gulf falcon roof leak` is a customer's name and what an email
/// from them is about. No leg for the query itself can find that, and it is no
/// less than what was asked.
fn has_every_word(matched_legs: &[String], by_word: &[&str]) -> bool {
    !by_word.is_empty()
        && by_word
            .iter()
            .all(|word| matched_legs.iter().any(|leg| looked_for(leg) == *word))
}

/// The [`LegPhase::Spelling`] legs worth running for a query, once its words
/// have been looked up. `found` is what the caller may see of the records that
/// have some of them.
///
/// A word nobody uses may be misspelt; one in use, in a record or in a note
/// about one, is not. A record the caller may not see does not count as use, or
/// what comes back would tell them that it exists.
///
/// The query as a whole is compared only when it has no such word: those of
/// `al ayn` are too short to look up one by one. It reads every title that is
/// somewhat like the query, and that takes too long when one of its words is
/// in very many records (`common_word`) or is a misspelling of such a word.
pub fn spelling_legs<'a>(
    legs: &[&'a dyn SqlLeg],
    found: &[crate::controls::FusedRow],
    common_word: bool,
) -> Vec<&'a dyn SqlLeg> {
    let in_use = |word: &str| {
        found
            .iter()
            .any(|row| row.3.iter().any(|leg| looked_for(leg) == word))
    };
    let mut words = Vec::new();
    let mut whole = Vec::new();
    for leg in legs.iter().copied() {
        match leg.second_try_for() {
            _ if leg.phase() != LegPhase::Spelling => {}
            Some(word) if in_use(word) => {}
            Some(_) => words.push(leg),
            None => whole.push(leg),
        }
    }
    if words.is_empty() && !common_word {
        whole
    } else {
        words
    }
}

/// Adds what a later statement found to what is found already, a record both
/// found counting for both, best first.
pub fn add_closest(
    fused: &mut Vec<crate::controls::FusedRow>,
    closest: Vec<crate::controls::FusedRow>,
) {
    for row in closest {
        match fused.iter_mut().find(|r| r.0 == row.0 && r.1 == row.1) {
            Some(known) => {
                known.2 += row.2;
                known.3.extend(row.3);
                if let (Some(counts), serde_json::Value::Object(more)) =
                    (known.4.as_object_mut(), row.4)
                {
                    counts.extend(more);
                }
            }
            None => fused.push(row),
        }
    }
    // Ties in the order the statements themselves put them.
    fused.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
}

/// Longest query accepted, in bytes.
pub const MAX_QUERY_BYTES: usize = 512;

/// Most terms accepted.
///
/// GIN cost is roughly linear in term count; past a few dozen the query is not
/// a search, it is a paste. Rejecting is strictly better than truncating —
/// silently dropping half a user's query and returning results for the rest is
/// the kind of behaviour nobody can debug from the outside.
pub const MAX_QUERY_TERMS: usize = 32;

/// Deep-paging cap, **documented rather than discovered**.
///
/// Past this the candidate ceiling means later pages are not meaningfully
/// ranked — the ordering is an artifact of where the cut fell. Returning
/// silently-empty pages instead would look like "no more results", which is a
/// different and wrong statement.
pub const MAX_PAGE: i64 = 50;

/// How many matches there are.
#[derive(Debug, Clone, Copy, Serialize, ToSchema, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Total {
    /// The match set was bounded, so this is the real number.
    Exact { value: u64 },
    /// The match set hit the candidate ceiling. There are at least this many;
    /// counting the rest would cost a second full-predicate pass.
    AtLeast { value: u64 },
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SearchParams {
    /// The query. Capped — see [`MAX_QUERY_BYTES`]/[`MAX_QUERY_TERMS`].
    pub q: String,
    /// One-based: page 1 is the first page.
    #[serde(default = "default_page")]
    #[param(minimum = 1)]
    pub page: i64,
    /// Rows per page.
    #[serde(default = "default_page_size")]
    pub page_size: i64,
    /// `human` (default) or `agent`. Selects tuning only, never the
    /// enforcement path — see `router`.
    #[serde(default)]
    pub audience: Option<String>,
    /// A25-T4: explain each result's score. Only administrators and holders
    /// of `metadata.read` get explanations; for anyone else this is ignored.
    #[serde(default)]
    pub explain: bool,
    /// A25-T9: also count the results by entity, owner and month changed.
    #[serde(default)]
    pub facets: bool,
    /// A25-T7: `ask` reads the query as words. It becomes a filter over one
    /// entity, shown in `ask.filter` and applied; a question also gets a
    /// direct answer from the top results. Page 1 only. Absent is a plain
    /// search.
    #[serde(default)]
    pub mode: Option<String>,
}

/// A25-T9: what a search computes beside its page, and what it may answer
/// with.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SearchOptions {
    /// Each hit's [`crate::explain::ScoreParts`] (the caller checked
    /// [`crate::explain::may_explain`]).
    pub explain: bool,
    /// The response's [`SearchFacets`].
    pub facets: bool,
    /// Only records of these entities, when set: an outside agent is shown
    /// less than its caller may read. Everything the response says (total,
    /// facets, whether something was found) is then about these alone.
    pub entities: Option<std::collections::HashSet<String>>,
}

/// One facet value and how many results have it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct FacetCount {
    pub value: String,
    pub count: i64,
}

/// A25-T9: the results counted by entity, owner (user id) and the month
/// they last changed (`YYYY-MM`), over every result the caller may see, not
/// only the page; the most common 20 of each.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, ToSchema)]
pub struct SearchFacets {
    pub entity: Vec<FacetCount>,
    pub owner: Vec<FacetCount>,
    pub modified_month: Vec<FacetCount>,
}

/// The most values one facet lists.
pub const MAX_FACET_VALUES: usize = 20;

/// Counts `values`, most common first (ties by value), at most
/// [`MAX_FACET_VALUES`]. Pure.
pub fn facet_counts<I: IntoIterator<Item = String>>(values: I) -> Vec<FacetCount> {
    let mut counts: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();
    for v in values {
        *counts.entry(v).or_default() += 1;
    }
    let mut out: Vec<FacetCount> = counts
        .into_iter()
        .map(|(value, count)| FacetCount { value, count })
        .collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.value.cmp(&b.value)));
    out.truncate(MAX_FACET_VALUES);
    out
}

fn default_page() -> i64 {
    1
}
fn default_page_size() -> i64 {
    25
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SearchHit {
    pub entity_logicalname: String,
    pub record_id: Uuid,
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub score: f64,
    /// Which legs matched this row. Useful to a human debugging relevance and
    /// to the impression log's feature vector.
    pub matched_legs: Vec<String>,
    /// A25-T4: how the score came about, when asked for and allowed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explain: Option<crate::explain::ScoreParts>,
    /// A25-T6: for a document, the page of its file (a PDF) the query best
    /// matches, one-based, so the file opens there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<i32>,
    /// What the record says that it was found by: from its fields, its file, or
    /// a note, an email or a task about it that the caller may open. For
    /// `human` at most one, and none when the title says it all. For `agent`
    /// up to three, longer, so that it can answer from them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub passages: Vec<SearchPassage>,
}

/// A25-T6: the most attached documents one search checks the parent record
/// of. Documents past it are left out of the results rather than shown
/// unchecked.
pub const MAX_DOCUMENT_PARENT_CHECKS: usize = 100;

/// A25-T6: which of `documents` the caller may see: those attached to a
/// record the caller can read (entity read privilege and record-level
/// security, as the record API decides for a document). An admin sees all.
/// At most [`MAX_DOCUMENT_PARENT_CHECKS`] documents are checked, each parent
/// once; a failed check hides the document.
pub async fn readable_documents(
    state: &EngineState,
    ctx: &SecurityContext,
    documents: &[Uuid],
) -> std::collections::HashSet<Uuid> {
    if ctx.is_admin {
        return documents.iter().copied().collect();
    }
    let ids: Vec<Uuid> = documents
        .iter()
        .copied()
        .take(MAX_DOCUMENT_PARENT_CHECKS)
        .collect();
    let mut readable = std::collections::HashSet::new();
    if ids.is_empty() {
        return readable;
    }
    let parents: Vec<(Uuid, Option<String>, Option<String>)> = match sqlx::query_as(
        "SELECT id, entity_name::text, record_id::text FROM attome_document \
          WHERE id = ANY($1) AND is_active = true",
    )
    .bind(&ids)
    .fetch_all(&state.base.db)
    .await
    {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(%error, "search: document parents unreadable; documents left out");
            return readable;
        }
    };
    let mut decided: std::collections::HashMap<(String, Uuid), bool> =
        std::collections::HashMap::new();
    for (document, entity, record) in parents {
        let (Some(entity), Some(record)) = (
            entity.filter(|e| !e.trim().is_empty()),
            record.and_then(|r| Uuid::parse_str(r.trim()).ok()),
        ) else {
            continue;
        };
        let key = (entity, record);
        let visible = match decided.get(&key) {
            Some(visible) => *visible,
            None => {
                let visible = attome_records::entity_crud::referenced_record_visible(
                    state, ctx, &key.0, key.1,
                )
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(?error, "search: a document's parent check failed; hidden");
                    false
                });
                decided.insert(key, visible);
                visible
            }
        };
        if visible {
            readable.insert(document);
        }
    }
    readable
}

/// A25-T6: drops the documents in `rows` whose parent record the caller
/// cannot read; every other row is kept.
async fn without_hidden_documents(
    state: &EngineState,
    ctx: &SecurityContext,
    rows: Vec<crate::controls::FusedRow>,
) -> Vec<crate::controls::FusedRow> {
    if ctx.is_admin {
        return rows;
    }
    let documents: Vec<Uuid> = rows
        .iter()
        .filter(|r| r.1 == crate::corpus::DOCUMENT_ENTITY)
        .map(|r| r.0)
        .collect();
    if documents.is_empty() {
        return rows;
    }
    let readable = readable_documents(state, ctx, &documents).await;
    rows.into_iter()
        .filter(|r| r.1 != crate::corpus::DOCUMENT_ENTITY || readable.contains(&r.0))
        .collect()
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SearchResponse {
    pub items: Vec<SearchHit>,
    pub total: Total,
    pub page: i64,
    pub page_size: i64,
    pub has_more: bool,
    /// Which route the query took. Exposed deliberately: "why did this query
    /// return that" is the single most common search support question, and the
    /// answer is almost always the route.
    pub route: String,
    /// Legs that did not run to completion. **Reported, never swallowed** — a
    /// result set silently missing a leg looks like "no more matches", which
    /// is indistinguishable from a correct empty answer.
    pub degraded: Vec<String>,
    /// Nothing found has every word of the query, not even with what is written
    /// about it, so these are only the closest: spelled alike, about the same
    /// thing, or with some of its words. Sent only when true.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub relaxed: bool,
    /// Set when the query asks for a count or a total, which a page of results
    /// answers badly: the tool that counts. The results are still here, because
    /// a name can hold a counting word.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_hint: Option<RouteHintDto>,
    /// The handle a later interaction is reported against (TODO-021). `None`
    /// when the impression could not be logged, which must not fail the
    /// search.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub impression_id: Option<Uuid>,
    /// AB5-T5: the index was down, so this is a short prefix match on each
    /// readable entity's title from the database (route `fallback`), not a
    /// ranked search. Sent only when true.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub limited: bool,
    /// A25-T9: the facets, when asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub facets: Option<SearchFacets>,
    /// A25-T7: what asking in words did, for `mode=ask`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<crate::ask::AskResult>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RouteHintDto {
    pub tool: String,
}

impl RouteHintDto {
    /// The hint `route` carries, if any.
    pub fn of(route: &Route) -> Option<Self> {
        match route {
            Route::Aggregation { hint } => Some(Self {
                tool: hint.tool.to_owned(),
            }),
            _ => None,
        }
    }
}

/// Validates and normalizes the caller's query.
///
/// Rejects rather than truncates, and says which limit was hit — a 422 naming
/// the cap is actionable; a silently shortened query is not.
pub fn validate_query(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("q must not be empty".into()));
    }
    if trimmed.len() > MAX_QUERY_BYTES {
        return Err(AppError::Validation(format!(
            "q must not exceed {MAX_QUERY_BYTES} bytes"
        )));
    }
    let terms = trimmed.split_whitespace().count();
    if terms > MAX_QUERY_TERMS {
        return Err(AppError::Validation(format!(
            "q must not exceed {MAX_QUERY_TERMS} terms"
        )));
    }
    Ok(trimmed.to_owned())
}

/// Validates pagination.
///
/// A page beyond [`MAX_PAGE`] is a 422 rather than an empty page: past the
/// candidate ceiling the ordering is an artifact of where the cut fell, so
/// "here is page 200" would be a confident presentation of noise.
pub fn validate_paging(page: i64, page_size: i64) -> Result<(), AppError> {
    if page < 1 {
        return Err(AppError::Validation("page must be at least 1".into()));
    }
    if page > MAX_PAGE {
        return Err(AppError::Validation(format!(
            "page must not exceed {MAX_PAGE}; narrow the query instead — \
             beyond this the candidate ceiling makes ordering arbitrary"
        )));
    }
    if !(1..=100).contains(&page_size) {
        return Err(AppError::Validation(
            "page_size must be between 1 and 100".into(),
        ));
    }
    Ok(())
}

pub fn parse_audience(raw: Option<&str>) -> Result<Audience, AppError> {
    match raw {
        None | Some("human") => Ok(Audience::Human),
        Some("agent") => Ok(Audience::Agent),
        Some(other) => Err(AppError::Validation(format!(
            "audience must be 'human' or 'agent', got {other:?}"
        ))),
    }
}

/// Decides whether a count is exact or a floor.
///
/// The rule is mechanical on purpose: if a statement was `cut` at its ceiling,
/// there may be more and we do not know how many, however few of what it
/// returned are left to show. Anything cleverer would be guessing, and a guess
/// presented as a total is worse than an honest floor.
pub fn total_for(found: u64, cut: bool) -> Total {
    if cut {
        Total::AtLeast { value: found }
    } else {
        Total::Exact { value: found }
    }
}

pub fn route_name(route: &Route) -> &'static str {
    match route {
        Route::Exact => "exact",
        Route::Phrase => "phrase",
        Route::NameLookup => "name_lookup",
        Route::Aggregation { .. } => "aggregation",
        Route::Hybrid => "hybrid",
    }
}

/// The search route.
///
/// Stage 1 mounts this as the only query surface. It is declared here with its
/// contract so the OpenAPI document and the Angular client exist before the
/// executor is wired to the fused statement — the handler currently validates,
/// routes, and reports, which is the half that has a testable contract.
#[utoipa::path(
    get,
    path = "/api/v1/search",
    tag = "search",
    params(SearchParams),
    responses(
        (status = 200, description = "A bounded page of results", body = SearchResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 422, description = "Query or pagination outside the documented caps, an unknown mode, or a page past 1 with mode=ask", body = ErrorResponse),
        (status = 503, description = "mode=ask on a deployment where asking in words is unavailable", body = ErrorResponse),
        (status = 504, description = "The search ran past its time limit", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn search(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(params): Query<SearchParams>,
) -> Result<Json<SearchResponse>, AppError> {
    let ctx = ctx.into_inner();
    let q = validate_query(&params.q)?;
    validate_paging(params.page, params.page_size)?;
    let audience = parse_audience(params.audience.as_deref())?;
    let ask = match params.mode.as_deref() {
        None => false,
        Some("ask") => true,
        Some(other) => {
            return Err(AppError::Validation(format!(
                "mode: {other} is not a search mode; the one mode is ask"
            )));
        }
    };

    // AB5-T5: with the index confirmed down, answer from the tables instead.
    if state
        .base
        .capabilities
        .state(attome_server::capability::Capability::SearchIndex)
        == attome_server::capability::CapabilityState::Unavailable
    {
        let response =
            crate::fallback::fallback_search(&state, &ctx, &q, params.page, params.page_size)
                .await?;
        return Ok(Json(response));
    }
    let options = SearchOptions {
        explain: params.explain && crate::explain::may_explain(&ctx),
        facets: params.facets,
        entities: None,
    };
    if ask {
        let response = crate::ask::ask_search(
            &state,
            ctx,
            &q,
            params.page,
            params.page_size,
            audience,
            options,
        )
        .await?;
        return Ok(Json(response));
    }
    let response = execute_search_with(
        &state,
        &ctx,
        &q,
        params.page,
        params.page_size,
        audience,
        options,
    )
    .await?;
    Ok(Json(response))
}

/// The search route's actual work, reusable by any caller that already holds
/// a validated query and a `SecurityContext` — the HTTP handler above, a
/// saved search's "run" action (`saved_search::run`), and the saved-search
/// alert sweep (`saved_search::sweep_alerts`), which re-runs a saved query
/// **as its owner** on a schedule, not on a request. All three must apply the
/// identical visibility composition (invariant I-1) — this is that one path,
/// not a second one with the same shape.
///
/// `q` must already have passed [`validate_query`]; `page`/`page_size` must
/// already have passed [`validate_paging`] — this function does not
/// re-validate, so every caller goes through those first, same as the HTTP
/// handler above.
pub async fn execute_search(
    state: &EngineState,
    ctx: &SecurityContext,
    q: &str,
    page: i64,
    page_size: i64,
    audience: Audience,
) -> Result<SearchResponse, AppError> {
    execute_search_with(
        state,
        ctx,
        q,
        page,
        page_size,
        audience,
        SearchOptions::default(),
    )
    .await
}

/// A25-T4, A25-T9: [`execute_search`] with explanations and facets as
/// `options` asks. Nothing is computed for either unless asked.
pub async fn execute_search_with(
    state: &EngineState,
    ctx: &SecurityContext,
    q: &str,
    page: i64,
    page_size: i64,
    audience: Audience,
    options: SearchOptions,
) -> Result<SearchResponse, AppError> {
    let explain = options.explain;
    let route = crate::router::route(q, audience);
    let started = std::time::Instant::now();
    let tuning = audience.tuning(&route);

    // The DSL layer (M11 gap list) — `field:value`, quotes, `-exclude`. Parses
    // to plain data (`dsl`'s module doc); `free_text` feeds the SAME
    // normalize/stem/route pipeline every other query goes through — an
    // ordinary query with no DSL syntax produces `free_text == q`, so this is
    // a no-op for every query that used to work. `route` above was computed
    // off the RAW `q`, deliberately: an all-DSL query (`"type:account"`, no
    // free text at all) still routes off real input rather than an empty
    // string.
    let parsed = crate::dsl::parse(q);
    let text_for_pipeline = if parsed.free_text.is_empty() {
        q
    } else {
        parsed.free_text.as_str()
    };
    let controls = controls_or_none(state).await;
    let query = PreparedQuery::new(state, &controls, text_for_pipeline).await;
    let forms = query.forms();
    let required = in_index_form(&parsed.required_phrases);
    let excluded = in_index_form(&parsed.excluded_terms);

    let (access_map, default_shares) = read_access(state, ctx).await?;
    // A note or an email is no result of its own. It finds the record it is
    // about, and only for a caller who may open both. A `type:` filter is about
    // that record.
    let limit = options.entities.as_ref();
    let timeline = TimelineAccess::new(
        ctx,
        &access_map,
        &default_shares,
        &Among::new(None, limit, controls.off()),
    );
    // U1: polymorphic child entities are never matchable, including rows an
    // earlier drain indexed before they stopped being indexed.
    let access_map = without_polymorphic_children(access_map);

    // The fast tier is available here and NOT on the audit paths, for the
    // reason D-357 records: the rows being filtered carry `organization_ref`
    // themselves. `t` is the index table's alias inside every leg.
    let visibility = attome_security::visibility::PolymorphicVisibility::new(
        ctx,
        &access_map,
        &default_shares,
        Some(attome_security::FastTierColumns {
            organization_ref: "t.organization_ref",
        }),
    );

    let mut owned_legs = legs_for(&route, &forms);
    let searched = Among::new(parsed.entity_filter.as_deref(), limit, controls.off());
    // N16-T1: a full search of entities set up for it also finds records by
    // meaning. The query is embedded here, before any transaction opens.
    if matches!(route, Route::Hybrid | Route::Aggregation { .. })
        && let Some(mut leg) = crate::record_vectors::query_leg(state, forms.text).await
    {
        // It takes the nearest few before anything filters them, so they have
        // to be of the right entities from the start.
        leg.entities.retain(|entity| searched.has(entity));
        owned_legs.push(Box::new(leg));
    }
    let owned_legs = within(owned_legs, &searched);
    let leg_refs: Vec<&dyn SqlLeg> = owned_legs.iter().map(|l| l.as_ref()).collect();

    let owned_timeline_legs = within(
        timeline_legs(&route, &forms, &excluded, &timeline),
        &searched,
    );
    let timeline_leg_refs: Vec<&dyn SqlLeg> =
        owned_timeline_legs.iter().map(|l| l.as_ref()).collect();

    let retrieval = Retrieval {
        state,
        ctx,
        visibility: &visibility,
        legs: &leg_refs,
        timeline: &timeline,
        timeline_legs: &timeline_leg_refs,
        route: &route,
        ceiling: tuning.ceiling,
        required: &required,
        excluded: &excluded,
        among: &searched,
    };
    let Found {
        rows: mut fused,
        per_leg,
        cut,
        ..
    } = retrieval.find().await?;
    let degraded: Vec<String> = per_leg
        .iter()
        .filter(|(_, c)| **c != Completeness::Complete)
        .map(|(id, _)| (*id).to_owned())
        .collect();

    // A25-T3: boosts and personal ranking re-order what the caller may see,
    // then the query's pins take their places (each one read through the
    // visibility fragment first when it was not already a result).
    let weights = personal_weights(state);
    let personal = if weights.is_off() {
        std::collections::HashMap::new()
    } else {
        personal_signals(state, ctx, &fused).await
    };
    // A25-T4: the fused scores before tuning, for an explanation.
    let fused_before: std::collections::HashMap<(String, Uuid), f64> = if explain {
        fused.iter().map(|r| ((r.1.clone(), r.0), r.2)).collect()
    } else {
        std::collections::HashMap::new()
    };
    crate::controls::rerank(&mut fused, &controls, weights, &personal);
    let pins = controls.pins_for(forms.normalized);
    if !pins.is_empty() {
        let missing: Vec<crate::controls::FusedRow> = pins
            .iter()
            .filter(|p| !fused.iter().any(|r| r.0 == p.record_id && r.1 == p.entity))
            .map(|p| {
                (
                    p.record_id,
                    p.entity.clone(),
                    0.0,
                    Vec::new(),
                    serde_json::Value::Null,
                )
            })
            .collect();
        let readable = fetch_display_text(state, ctx, &access_map, &default_shares, &missing).await;
        let readable: Vec<crate::controls::FusedRow> = missing
            .into_iter()
            .filter(|r| readable.contains_key(&(r.1.clone(), r.0)))
            .collect();
        // A pin brings back nothing that a search would leave out.
        let readable = retrieval.admitted(readable).await;
        let visible: std::collections::HashSet<(String, Uuid)> = fused
            .iter()
            .chain(&readable)
            .map(|r| (r.1.clone(), r.0))
            .collect();
        crate::controls::place_pins(&mut fused, pins, &visible);
    }

    let by_word = word_by_word(forms.text, &leg_refs);
    let relaxed = !fused.is_empty()
        && fused
            .iter()
            .all(|row| only_close(&row.3) && !has_every_word(&row.3, &by_word));
    let found = fused.len() as u64;
    let facets = if options.facets {
        Some(facets_of(state, &fused).await)
    } else {
        None
    };
    let offset = (page - 1) * page_size;
    let page_rows: Vec<_> = fused
        .into_iter()
        .skip(offset as usize)
        .take(page_size as usize)
        .collect();
    let has_more = found > (offset + page_size) as u64;

    // Display text for the page, in a second read.
    //
    // Not projected out of the fused statement: `title`/`subtitle` would ride
    // through every leg's CTE, the `UNION ALL`, and the `GROUP BY` for every
    // candidate up to the ceiling — hundreds of rows of text carried through a
    // fusion that then discards all but a page of it. This reads at most
    // `page_size` rows, by primary key.
    //
    // **The visibility fragment is applied again here**, even though these ids
    // came out of a filtered query moments ago. Re-filtering a page's worth of
    // rows costs nothing measurable, and the alternative establishes a pattern
    // — "these ids are already trusted" — that is correct exactly until someone
    // reuses this read from a path where they are not.
    let display = fetch_display_text(state, ctx, &access_map, &default_shares, &page_rows).await;
    let listed: Vec<Listed<'_>> = page_rows
        .iter()
        .filter_map(|(record_id, entity, _, matched_legs, _)| {
            let (title, _) = display.get(&(entity.clone(), *record_id))?;
            Some(Listed {
                entity,
                record_id: *record_id,
                title: title.as_deref().unwrap_or_default(),
                by_timeline: matched_legs.iter().any(|leg| in_timeline(leg)),
            })
        })
        .collect();
    let wanted = Wanted::new(&forms, &query.country).quoted(&required);
    let found_in = Listing {
        state,
        ctx,
        wanted: &wanted,
        timeline: &timeline,
        excluded: &excluded,
        audience,
    };
    let mut excerpts: std::collections::HashMap<(String, Uuid), Excerpt> = listed
        .iter()
        .map(|result| (result.entity.to_owned(), result.record_id))
        .zip(crate::passages::find(&found_in, &listed).await)
        .collect();

    let items: Vec<SearchHit> = page_rows
        .into_iter()
        .map(
            |(record_id, entity_logicalname, score, matched_legs, leg_values)| {
                let key = (entity_logicalname.clone(), record_id);
                let text = display.get(&key);
                let explain = explain.then(|| {
                    let pinned = matched_legs.iter().any(|l| l == "pin")
                        || controls
                            .pins_for(forms.normalized)
                            .iter()
                            .any(|p| p.record_id == record_id && p.entity == entity_logicalname);
                    let mut parts = crate::explain::parts(
                        fused_before.get(&key).copied().unwrap_or(0.0),
                        controls.boost(&entity_logicalname),
                        personal.get(&key),
                        weights,
                        pinned,
                        &matched_legs,
                        &leg_values,
                        forms.synonyms,
                    );
                    // A pin sets the place, not the score: report the score shown.
                    parts.score = score;
                    parts
                });
                let Excerpt { passages, page } = excerpts.remove(&key).unwrap_or_default();
                SearchHit {
                    entity_logicalname,
                    record_id,
                    title: text.and_then(|(t, _)| t.clone()),
                    subtitle: text.and_then(|(_, s)| s.clone()),
                    score,
                    matched_legs,
                    explain,
                    page,
                    passages,
                }
            },
        )
        .collect();

    let elapsed_ms = i32::try_from(started.elapsed().as_millis()).unwrap_or(i32::MAX);
    let impression_id = spawn_impression(
        state,
        ImpressionInputs {
            ctx,
            query: q,
            route: &route,
            audience,
            completeness: serde_json::to_value(&per_leg).unwrap_or_else(|_| serde_json::json!({})),
            latency_ms: elapsed_ms,
            hits: &items,
        },
    );

    tracing::debug!(
        route = route_name(&route),
        found,
        elapsed_ms = started.elapsed().as_millis() as u64,
        degraded = degraded.len(),
        "search served"
    );

    Ok(SearchResponse {
        total: total_for(found, cut),
        page,
        page_size,
        has_more,
        route: route_name(&route).to_owned(),
        degraded,
        relaxed,
        route_hint: RouteHintDto::of(&route),
        impression_id,
        limited: false,
        facets,
        ask: None,
        items,
    })
}

/// A25-T9: the facets of every result the caller may see (`fused` is
/// already permission-filtered). Owner and month come from the index rows; a
/// read that fails leaves those two empty and is logged.
async fn facets_of(state: &EngineState, fused: &[crate::controls::FusedRow]) -> SearchFacets {
    let entity = facet_counts(fused.iter().map(|r| r.1.clone()));
    if fused.is_empty() {
        return SearchFacets {
            entity,
            ..SearchFacets::default()
        };
    }
    let entities: Vec<String> = fused.iter().map(|r| r.1.clone()).collect();
    let ids: Vec<Uuid> = fused.iter().map(|r| r.0).collect();
    let rows: Result<Vec<OwnerRow>, sqlx::Error> = sqlx::query_as(
        "SELECT i.owner_id, to_char(date_trunc('month', i.source_modifiedon), 'YYYY-MM') \
           FROM search_index i \
           JOIN UNNEST($1::text[], $2::uuid[]) AS u(entity, id) \
             ON i.entity_logicalname = u.entity AND i.record_id = u.id \
          WHERE i.corpus = $3",
    )
    .bind(&entities)
    .bind(&ids)
    .bind(crate::drain::CORPUS_RECORD)
    .fetch_all(&state.base.db)
    .await;
    match rows {
        Ok(rows) => SearchFacets {
            entity,
            owner: facet_counts(rows.iter().filter_map(|(o, _)| o.map(|o| o.to_string()))),
            modified_month: facet_counts(rows.iter().filter_map(|(_, m)| m.clone())),
        },
        Err(error) => {
            tracing::warn!(%error, "search: owner and month facets unavailable");
            SearchFacets {
                entity,
                ..SearchFacets::default()
            }
        }
    }
}

/// A25-T3: `search.personal_weights`, all zero unless set.
fn personal_weights(state: &EngineState) -> crate::controls::PersonalWeights {
    attome_core::setting_registry()
        .get("search.personal_weights")
        .map(|d| state.settings.load().resolve(d, None, None).0)
        .map(|v| crate::controls::PersonalWeights::from_setting(&v))
        .unwrap_or_default()
}

/// A25-T3: for each candidate, whether the caller owns it, a team of theirs
/// owns it, or they opened it from a search in the last 30 days. Ranking
/// signals only: every candidate already passed the visibility filter. A
/// read that fails leaves the ranking unpersonalised.
async fn personal_signals(
    state: &EngineState,
    ctx: &SecurityContext,
    fused: &[crate::controls::FusedRow],
) -> std::collections::HashMap<(String, Uuid), crate::controls::Personal> {
    let mut out = std::collections::HashMap::new();
    if fused.is_empty() {
        return out;
    }
    let entities: Vec<String> = fused.iter().map(|r| r.1.clone()).collect();
    let ids: Vec<Uuid> = fused.iter().map(|r| r.0).collect();
    let pool = state.base.read_pool(ctx.user_id).await;
    let owners: Result<Vec<(String, Uuid, Option<Uuid>)>, sqlx::Error> = sqlx::query_as(
        "SELECT t.entity_logicalname, t.record_id, t.owner_id FROM search_index t \
           JOIN unnest($1::text[], $2::uuid[]) AS c(entity_logicalname, record_id) \
             ON c.entity_logicalname = t.entity_logicalname AND c.record_id = t.record_id",
    )
    .bind(&entities)
    .bind(&ids)
    .fetch_all(pool)
    .await;
    let opened: Result<Vec<(String, Uuid)>, sqlx::Error> = sqlx::query_as(
        "SELECT DISTINCT i.entity_logicalname, i.record_id FROM search_interaction i \
           JOIN search_impression m ON m.id = i.impression_ref \
           JOIN unnest($2::text[], $3::uuid[]) AS c(entity_logicalname, record_id) \
             ON c.entity_logicalname = i.entity_logicalname AND c.record_id = i.record_id \
          WHERE m.caller_ref = $1 AND i.created_at >= now() - interval '30 days'",
    )
    .bind(ctx.user_id)
    .bind(&entities)
    .bind(&ids)
    .fetch_all(pool)
    .await;
    match owners {
        Ok(rows) => {
            for (entity, id, owner) in rows {
                let entry: &mut crate::controls::Personal = out.entry((entity, id)).or_default();
                entry.owned = owner == Some(ctx.user_id);
                entry.team_owned = owner.is_some_and(|o| ctx.team_ids.contains(&o));
            }
        }
        Err(error) => tracing::warn!(?error, "search: owners for personal ranking unavailable"),
    }
    match opened {
        Ok(rows) => {
            for key in rows {
                out.entry(key).or_default().opened = true;
            }
        }
        Err(error) => tracing::warn!(
            ?error,
            "search: opened records for personal ranking unavailable"
        ),
    }
    out
}

/// `texts` of a query as the index has them. One with no letter or digit in it
/// asks for nothing.
fn in_index_form(texts: &[String]) -> Vec<String> {
    texts
        .iter()
        .map(|text| crate::project::index_text(text))
        .filter(|text| !text.is_empty())
        .collect()
}

/// What a search answers with when one of its statements failed. One that ran
/// out of time is no fault, and says so: whoever asked can ask for less.
pub fn statement_failed(error: sqlx::Error) -> AppError {
    // `query_canceled`: PostgreSQL's code for a statement over its time.
    let out_of_time = attome_db::sqlstate(&error).as_deref() == Some("57014");
    let classified = attome_db::classify(error);
    if out_of_time {
        AppError::QueryTimeout
    } else {
        classified
    }
}

/// One search's retrieval: the legs, the statements a phase of them runs in,
/// and every check a record they find has to pass.
struct Retrieval<'a> {
    state: &'a EngineState,
    ctx: &'a SecurityContext,
    visibility: &'a attome_security::visibility::PolymorphicVisibility<'a>,
    /// Those that look in the records.
    legs: &'a [&'a dyn SqlLeg],
    /// What the caller may open of what is written about them, and the legs
    /// that look in it.
    timeline: &'a TimelineAccess<'a>,
    timeline_legs: &'a [&'a dyn SqlLeg],
    route: &'a Route,
    ceiling: i64,
    /// The quoted phrases of the query, in index form.
    required: &'a [String],
    /// Its `-excluded` words, in index form.
    excluded: &'a [String],
    among: &'a Among,
}

/// What one phase found.
#[derive(Default)]
struct Found {
    /// Best first, and only what may be shown.
    rows: Vec<crate::controls::FusedRow>,
    per_leg: std::collections::BTreeMap<&'static str, Completeness>,
    /// A statement stopped at a ceiling or failed, so there may be more.
    cut: bool,
    /// A leg over the records found as many of them as a leg may list.
    leg_full: bool,
}

impl Found {
    /// Those of `legs` that are of `phase` could not be asked.
    fn failed(&mut self, legs: &[&dyn SqlLeg], phase: LegPhase) {
        for leg in legs.iter().filter(|leg| leg.phase() == phase) {
            self.per_leg.insert(leg.id(), Completeness::Failed);
            self.cut = true;
        }
    }
}

impl<'a> Retrieval<'a> {
    /// Looks for the query itself and, only when no record has it, for what
    /// comes closest to it: some of its words, then titles spelt like it
    /// (AA6-T1). A record found by meaning alone is no more than close, so it
    /// does not hold the rest back.
    async fn find(&self) -> Result<Found, AppError> {
        let mut open = None;
        let mut found = self.run(self.legs, LegPhase::Immediate, &mut open).await?;
        if found.rows.iter().all(|row| only_close(&row.3))
            && let Some(common_word) = self
                .add(self.legs, LegPhase::Closest, &mut found, &mut open)
                .await
        {
            let legs = spelling_legs(self.legs, &found.rows, common_word);
            self.add(&legs, LegPhase::Spelling, &mut found, &mut open)
                .await;
        }
        if let Some(tx) = open {
            attome_db::tx::commit(tx).await?;
        }
        Ok(found)
    }

    /// Adds what the `legs` of `phase` find to `found`, and answers whether one
    /// of them found all it may list. `None` when they failed, which is
    /// reported in `degraded` and takes nothing away that was found before.
    async fn add(
        &self,
        legs: &[&dyn SqlLeg],
        phase: LegPhase,
        found: &mut Found,
        open: &mut Option<attome_db::Tx<'a>>,
    ) -> Option<bool> {
        match self.run(legs, phase, open).await {
            Ok(more) => {
                add_closest(&mut found.rows, more.rows);
                found.per_leg.extend(more.per_leg);
                found.cut |= more.cut;
                Some(more.leg_full)
            }
            Err(error) => {
                tracing::warn!(
                    ?error,
                    ?phase,
                    "search: not all close matches were looked up"
                );
                found.failed(legs, phase);
                found.failed(self.timeline_legs, phase);
                None
            }
        }
    }

    /// Runs the `legs` of `phase` as one statement, and those that look in
    /// timelines as the next. None of them, and nothing is found.
    ///
    /// Every check that can take a record away is made here, before anyone
    /// asks whether something was found. A match the caller did not ask for or
    /// may not see is no answer, and one that kept the next phase from running
    /// would show that it exists.
    ///
    /// Statements that find nothing leave their transaction in `open` for the
    /// next phase, which most searches for a half-typed word go straight on to.
    /// When something is found it is ended first: the checks take a connection
    /// of their own, and waiting for a second one while holding the first is
    /// how a busy pool locks up.
    ///
    /// Timelines hold far more text than records do. When they take too long,
    /// what the records themselves say is still an answer, and the search says
    /// that it is not all of it (`degraded`).
    async fn run(
        &self,
        legs: &[&dyn SqlLeg],
        phase: LegPhase,
        open: &mut Option<attome_db::Tx<'a>>,
    ) -> Result<Found, AppError> {
        let mut found = Found::default();
        let Some(statement) = self.statement(legs, phase) else {
            return Ok(found);
        };
        let mut tx = match open.take() {
            Some(tx) => tx,
            None => self.begin().await?,
        };
        if phase == LegPhase::Closest {
            crate::legs::expect_quick_lookups(&mut tx)
                .await
                .map_err(AppError::internal)?;
        }
        let counts = self.fetch(&mut tx, statement, phase, &mut found).await?;
        found.leg_full = any_leg_full(&counts);
        found.per_leg = interpret_counts(legs, phase, &counts);

        let mut tx = Some(tx);
        if let Some(statement) = self.statement(self.timeline_legs, phase)
            && let Some(in_use) = &mut tx
        {
            match self.fetch(in_use, statement, phase, &mut found).await {
                Ok(counts) => {
                    found
                        .per_leg
                        .extend(interpret_counts(self.timeline_legs, phase, &counts));
                }
                Err(_) => {
                    found.failed(self.timeline_legs, phase);
                    // Nothing more can be asked in it.
                    tx = None;
                }
            }
        }

        if found.rows.is_empty() {
            *open = tx;
            return Ok(found);
        }
        if let Some(tx) = tx {
            attome_db::tx::commit(tx).await?;
        }
        let rows = self.admitted(std::mem::take(&mut found.rows)).await;
        found.rows = self.with_words(rows).await?;
        Ok(found)
    }

    /// The statement that runs those of `legs` that are of `phase`, if any.
    fn statement(
        &self,
        legs: &[&dyn SqlLeg],
        phase: LegPhase,
    ) -> Option<sqlx::QueryBuilder<'static, sqlx::Postgres>> {
        build_phase(
            legs,
            phase,
            self.visibility,
            "t.entity_logicalname",
            "t.record_id",
            self.ceiling,
        )
    }

    /// Runs one statement, adds what it lists to `found`, and answers with how
    /// many records each of its legs did.
    async fn fetch(
        &self,
        tx: &mut attome_db::Tx<'a>,
        mut statement: sqlx::QueryBuilder<'static, sqlx::Postgres>,
        phase: LegPhase,
        found: &mut Found,
    ) -> Result<serde_json::Value, AppError> {
        let rows: Vec<crate::controls::FusedRow> = statement
            .build_query_as()
            .fetch_all(&mut **tx)
            .await
            .map_err(|error| {
                tracing::warn!(
                    %error,
                    route = route_name(self.route),
                    ?phase,
                    "search query failed"
                );
                statement_failed(error)
            })?;
        // Every row carries the same counts.
        let counts = rows
            .first()
            .map_or_else(|| serde_json::json!({}), |row| row.4.clone());
        found.cut |= rows.len() as i64 >= self.ceiling || any_leg_full(&counts);
        add_closest(&mut found.rows, rows);
        Ok(counts)
    }

    /// Begins the transaction the statements run in, which is what keeps their
    /// limits to them ([`crate::legs::set_limits`]). Read-only, on the
    /// pinned-aware read pool: a caller who just wrote must not be sent to a
    /// replica that has not caught up.
    async fn begin(&self) -> Result<attome_db::Tx<'a>, AppError> {
        let pool = self.state.base.read_pool(self.ctx.user_id).await;
        let mut tx = attome_db::tx::begin(pool).await?;
        crate::legs::set_limits(&mut tx, statement_timeout_ms(self.route))
            .await
            .map_err(AppError::internal)?;
        Ok(tx)
    }

    /// Of `rows`, those of an entity this search is for that the caller may
    /// see. Their visibility is checked already, in the statement they came
    /// from; these are the checks it cannot make. (The legs look among the
    /// right entities themselves. A pinned record did not come from a leg.)
    async fn admitted(
        &self,
        mut rows: Vec<crate::controls::FusedRow>,
    ) -> Vec<crate::controls::FusedRow> {
        rows.retain(|(_, entity, ..)| self.among.has(entity));
        // A25-T6: a document is shown only to a caller who can read the record
        // it is attached to.
        let rows = without_hidden_documents(self.state, self.ctx, rows).await;
        // D-369: a hit on an entity whose read grant carries a condition stays
        // only when its record meets it (the index holds no record fields).
        crate::condition_filter::retain_admitted(self.state, self.ctx, rows, |row| {
            (row.1.as_str(), row.0)
        })
        .await
    }

    /// Of `rows`, those with every quoted phrase of the query and none of its
    /// `-excluded` words, in the title or anywhere in the text (`dsl`'s module
    /// doc). Both are matched as the search itself matches, by word and not by
    /// letters: a phrase is its words together and in order.
    ///
    /// A phrase can also be in something written about the record, as long as
    /// that has no excluded word. An excluded word in there is no reason to
    /// leave the record out: `-cancelled` is about the order, and not about one
    /// of the fifty emails on it.
    ///
    /// Reads the whole candidate set, not a page of it: a required phrase must
    /// be able to promote a row from beyond the page cut, and an excluded word
    /// must be able to remove one without leaving a page short. **The
    /// visibility fragment is applied again here**, same discipline as
    /// `fetch_display_text`: these ids came out of a filtered statement
    /// moments ago, but re-filtering is what keeps this from quietly becoming
    /// a second, unaudited way to ask what a record says.
    ///
    /// A failure is an error. Results that ignored the quotes would look like
    /// an answer to them.
    async fn with_words(
        &self,
        mut rows: Vec<crate::controls::FusedRow>,
    ) -> Result<Vec<crate::controls::FusedRow>, AppError> {
        if rows.is_empty() || (self.required.is_empty() && self.excluded.is_empty()) {
            return Ok(rows);
        }

        let ids: Vec<Uuid> = rows.iter().map(|(id, ..)| *id).collect();
        let mut qb: sqlx::QueryBuilder<sqlx::Postgres> = sqlx::QueryBuilder::new(
            "SELECT t.record_id, t.entity_logicalname FROM search_index t \
             WHERE t.corpus = 'record' AND t.record_id = ANY(",
        );
        qb.push_bind(ids);
        qb.push("::uuid[])");
        for phrase in self.required {
            qb.push(" AND ( ");
            push_says(&mut qb, phrase);
            if !self.timeline.is_empty() {
                qb.push(
                    " OR EXISTS ( SELECT 1 FROM record_chunk c \
                       WHERE c.entity_logicalname = t.entity_logicalname \
                         AND c.record_id = t.record_id \
                         AND c.tsv @@ phraseto_tsquery('attome_search', ",
                );
                qb.push_bind(phrase.clone());
                qb.push(")");
                self.timeline.push(&mut qb, self.excluded);
                qb.push(" )");
            }
            qb.push(" )");
        }
        for term in self.excluded {
            qb.push(" AND NOT ");
            push_says(&mut qb, term);
        }
        self.visibility
            .push(&mut qb, "t.entity_logicalname", "t.record_id");

        let kept: std::collections::HashSet<(Uuid, String)> = qb
            .build_query_as::<(Uuid, String)>()
            .fetch_all(&self.state.base.db)
            .await
            .map_err(|error| {
                tracing::warn!(%error, "search: quoted and excluded words were not checked");
                statement_failed(error)
            })?
            .into_iter()
            .collect();
        rows.retain(|row| kept.contains(&(row.0, row.1.clone())));
        Ok(rows)
    }
}

/// Pushes that the record `t` says `phrase` (in index form) in its title, its
/// text or its file. Its row knows every word of them, and which stand together
/// only near the beginning ([`crate::legs::stage1`]); its passages know the
/// rest.
fn push_says(qb: &mut sqlx::QueryBuilder<'_, sqlx::Postgres>, phrase: &str) {
    qb.push("( t.tsv @@ phraseto_tsquery('attome_search', ");
    qb.push_bind(phrase.to_owned());
    qb.push(")");
    if phrase.contains(' ') {
        qb.push(
            " OR EXISTS ( SELECT 1 FROM record_chunk c \
               WHERE c.source_entity = t.entity_logicalname AND c.source_id = t.record_id \
                 AND c.tsv @@ phraseto_tsquery('attome_search', ",
        );
        qb.push_bind(phrase.to_owned());
        qb.push(") )");
    }
    qb.push(" )");
}

/// Drops the polymorphic child entities (`corpus::POLYMORPHIC_CHILD_ENTITIES`)
/// from a caller's access map. An entity absent from the map excludes its rows
/// from `PolymorphicVisibility` outright. Clones only when there is something
/// to remove; the cached map itself is never mutated.
fn without_polymorphic_children(
    map: std::sync::Arc<crate::access_cache::AccessMap>,
) -> std::sync::Arc<crate::access_cache::AccessMap> {
    let children = crate::corpus::POLYMORPHIC_CHILD_ENTITIES;
    if !children.iter().any(|entity| map.contains_key(*entity)) {
        return map;
    }
    let mut filtered = (*map).clone();
    filtered.retain(|entity, _| !children.contains(&entity.as_str()));
    std::sync::Arc::new(filtered)
}

/// Fetches `title`/`subtitle` for one page of hits, re-applying visibility.
///
/// Keyed by `(entity_logicalname, record_id)` because `record_id` alone is not
/// unique in the index — the primary key is `(corpus, entity_logicalname,
/// record_id)`, and two entities can legitimately carry the same record id.
/// Keying on the id alone would occasionally show one record's title on
/// another's row, which is both wrong and unreproducible.
///
/// A failure here degrades to untitled rows rather than failing the search: the
/// hits, their order, and their identity are all correct without it, and a
/// results list that renders is strictly better than an error page.
async fn fetch_display_text(
    state: &EngineState,
    ctx: &SecurityContext,
    access_map: &std::collections::HashMap<String, (Uuid, AccessLevel)>,
    default_shares: &std::collections::HashSet<Uuid>,
    page: &[(Uuid, String, f64, Vec<String>, serde_json::Value)],
) -> std::collections::HashMap<(String, Uuid), (Option<String>, Option<String>)> {
    use std::collections::HashMap;
    if page.is_empty() {
        return HashMap::new();
    }

    let ids: Vec<Uuid> = page.iter().map(|(id, ..)| *id).collect();
    let entities: Vec<String> = page.iter().map(|(_, e, ..)| e.clone()).collect();

    let visibility = attome_security::visibility::PolymorphicVisibility::new(
        ctx,
        access_map,
        default_shares,
        Some(attome_security::FastTierColumns {
            organization_ref: "t.organization_ref",
        }),
    );

    let mut qb: sqlx::QueryBuilder<sqlx::Postgres> = sqlx::QueryBuilder::new(
        "SELECT t.entity_logicalname, t.record_id, t.title, t.subtitle \
         FROM search_index t \
         WHERE t.corpus = 'record' AND t.record_id = ANY(",
    );
    qb.push_bind(ids);
    qb.push("::uuid[]) AND t.entity_logicalname = ANY(");
    qb.push_bind(entities);
    qb.push("::text[])");
    visibility.push(&mut qb, "t.entity_logicalname", "t.record_id");

    match qb
        .build_query_as::<(String, Uuid, Option<String>, Option<String>)>()
        .fetch_all(&state.base.db)
        .await
    {
        Ok(rows) => rows
            .into_iter()
            .map(|(entity, id, title, subtitle)| ((entity, id), (title, subtitle)))
            .collect(),
        Err(e) => {
            tracing::warn!(error = %e, "search display projection failed; returning untitled hits");
            HashMap::new()
        }
    }
}

/// Records the impression **off the request path** (TODO-021).
///
/// Spawned, never awaited. A search must not be slower, and must not *fail*,
/// because a log table is busy — losing one data point is a bad day, failing a
/// user's search for telemetry is a worse product. The failure is logged at
/// `error` rather than swallowed, because a systematically failing write would
/// otherwise degrade the log invisibly, and the log is the one thing here that
/// cannot be reconstructed later.
///
/// Returns the id synchronously so the response can carry it: a caller
/// reporting a click needs the handle, and generating it here rather than in
/// the spawned task is what makes that possible without awaiting the write.
///
/// Takes a struct rather than eight positional arguments, for the reason
/// `RlsBinds` gives for the same choice: several of these are strings and
/// several are ids, and a transposed pair would produce a log that looks
/// entirely normal and describes the wrong search.
struct ImpressionInputs<'a> {
    ctx: &'a attome_server::security::SecurityContext,
    query: &'a str,
    route: &'a Route,
    audience: Audience,
    completeness: serde_json::Value,
    latency_ms: i32,
    hits: &'a [SearchHit],
}

fn spawn_impression(state: &EngineState, inputs: ImpressionInputs<'_>) -> Option<Uuid> {
    let ImpressionInputs {
        ctx,
        query,
        route,
        audience,
        completeness,
        latency_ms,
        hits,
    } = inputs;
    // Derived, not stored. See `telemetry::derive_fingerprint_key`.
    let secret = state.base.config.auth.jwt_secret.active()?;
    let key = crate::telemetry::derive_fingerprint_key(secret);
    let fingerprint = crate::telemetry::query_fingerprint(query, &key);

    let rows: Vec<crate::telemetry::ImpressionRow> = hits
        .iter()
        .enumerate()
        .map(|(i, hit)| crate::telemetry::ImpressionRow {
            rank: (i + 1) as i32,
            entity_logicalname: hit.entity_logicalname.clone(),
            record_id: hit.record_id,
            // The signals AS AT display time — recomputing them later would
            // describe a world that no longer exists.
            feature_vector: serde_json::json!({
                "rrf": hit.score,
                "matched_legs": hit.matched_legs,
            }),
        })
        .collect();

    // Generated here, not by the column default: the response must carry it
    // synchronously while the write is spawned.
    let impression_id = Uuid::now_v7();
    let db = state.base.db.clone();
    let route_name = route_name(route).to_owned();
    let audience_name = match audience {
        Audience::Human => "human",
        Audience::Agent => "agent",
    };
    let caller = ctx.user_id;

    tokio::spawn(async move {
        let impression = crate::telemetry::Impression {
            query_fingerprint: fingerprint,
            route: &route_name,
            ranker_id: RANKER_ID,
            audience: audience_name,
            completeness,
            caller_ref: Some(caller),
            organization_ref: None,
            latency_ms: Some(latency_ms),
            rows,
        };
        if let Err(e) =
            crate::telemetry::record_impression_with_id(&db, impression_id, &impression).await
        {
            tracing::error!(
                error = %e,
                "search impression was not recorded — this data point is unrecoverable"
            );
        }
    });

    Some(impression_id)
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct RelatedKnowledgeParams {
    /// The `content_page` id to find semantic neighbors for.
    page_id: Uuid,
    /// The most rows to return.
    #[serde(default)]
    limit: Option<i64>,
}

#[derive(Serialize, ToSchema)]
struct RelatedKnowledgeResponse {
    /// Neighbor page ids, nearest first. Empty on a deployment where no
    /// chunk has an embedding yet (D-452) — Stage 2's backfill is what
    /// populates `knowledge_chunk.embedding`; this route does not
    /// depend on anything else that is unbuilt.
    page_ids: Vec<Uuid>,
}

const MAX_RELATED_KNOWLEDGE_LIMIT: i64 = 20;

/// Suggest related knowledge pages
///
/// Pages semantically close to one page, for content authors to pick related pages from. AI
/// administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/search/knowledge/related",
    tag = "search",
    params(RelatedKnowledgeParams),
    responses(
        (status = 200, description = "Semantic neighbor pages, nearest first", body = RelatedKnowledgeResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn related_knowledge(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
    Query(params): Query<RelatedKnowledgeParams>,
) -> Result<Json<RelatedKnowledgeResponse>, AppError> {
    let limit = params
        .limit
        .unwrap_or(crate::knowledge::DEFAULT_SEMANTIC_NEIGHBOR_LIMIT)
        .clamp(1, MAX_RELATED_KNOWLEDGE_LIMIT);
    let page_ids =
        crate::knowledge::semantic_neighbors(&state.base.db, params.page_id, limit).await?;
    Ok(Json(RelatedKnowledgeResponse { page_ids }))
}

// ── Knowledge retrieval and the gap queue (D-489) ───────────────────────────

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct KnowledgeParams {
    /// The question or topic. Held to the same byte/term caps as `/search`:
    /// GIN cost is roughly linear in term count, so a long paste must be
    /// rejected before it reaches PostgreSQL.
    q: String,
    /// The most rows to return.
    #[serde(default)]
    limit: Option<i64>,
}

/// M37 (D-489) — passages from the published knowledge corpus, each with a
/// citation that resolves to the item and heading it came from.
///
/// `SelfService` rather than `Admin`: this is the reader surface the agent
/// action also calls, and its permission check is the same
/// `KnowledgeVisibility` fragment record search uses (I-1) — not a route-level
/// admin gate standing in for one.
#[utoipa::path(
    get,
    path = "/api/v1/search/knowledge",
    tag = "search",
    params(KnowledgeParams),
    responses(
        (status = 200, description = "Passages with citations, strongest first", body = PaginatedResponse<KnowledgeCitation>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
        (status = 422, description = "Query outside the documented caps", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn knowledge_search(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(params): Query<KnowledgeParams>,
) -> Result<Json<PaginatedResponse<KnowledgeCitation>>, AppError> {
    let q = validate_query(&params.q)?;
    let limit = params
        .limit
        .unwrap_or(DEFAULT_KNOWLEDGE_LIMIT)
        .clamp(1, MAX_KNOWLEDGE_LIMIT);
    // A direct search has no agent session, so no session knowledge scope.
    let hits =
        crate::knowledge::search_knowledge_recorded(&state.base.db, &ctx, &q, limit, None).await?;
    let items: Vec<KnowledgeCitation> = hits.into_iter().map(|hit| hit.citation).collect();
    let total = items.len() as i64;
    Ok(Json(PaginatedResponse::new(items, total, 0, limit)))
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
struct GapQuery {
    /// Filter to one triage state; omit for the whole queue.
    status: Option<String>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    page: Option<i64>,
    /// Rows per page.
    page_size: Option<i64>,
}

/// Explain a knowledge search
///
/// Why a question retrieves what it does: its terms, the words dropped, and each passage's matched
/// terms in rank order, under the administrator's own permissions; never recorded as demand or as a
/// gap. AI administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/knowledge/explain",
    tag = "search",
    params(KnowledgeParams),
    responses(
        (status = 200, description = "The question's terms and why each passage ranked", body = crate::knowledge::KnowledgeExplanation),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
        (status = 422, description = "Query outside the documented caps", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn explain_knowledge(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Ai>>,
    Query(params): Query<KnowledgeParams>,
) -> Result<Json<crate::knowledge::KnowledgeExplanation>, AppError> {
    let q = validate_query(&params.q)?;
    let limit = params
        .limit
        .unwrap_or(DEFAULT_KNOWLEDGE_LIMIT)
        .clamp(1, MAX_KNOWLEDGE_LIMIT);
    Ok(Json(
        crate::knowledge::explain(&state.base.db, &ctx, &q, limit).await?,
    ))
}

/// The authors' gap queue (M37 Phase 2, D-452; the front door added by D-489).
///
/// Admin-only: the phrases are classified `Personal` (D-452), so the queue has
/// no reader-scoped audience at all.
#[utoipa::path(
    get,
    path = "/api/v1/admin/knowledge/gaps",
    tag = "search",
    params(GapQuery),
    responses(
        (status = 200, description = "Gap topics, most recently seen first", body = PaginatedResponse<GapTopic>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
        (status = 422, description = "Unknown status filter", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_gaps(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
    Query(q): Query<GapQuery>,
) -> Result<Json<PaginatedResponse<GapTopic>>, AppError> {
    let PageWindow {
        page,
        page_size,
        offset,
    } = PageWindow::resolve(q.page, q.page_size, PageBase::One, DEFAULT_PAGE_SIZE);
    let (items, total) =
        crate::telemetry::list_gap_topics(&state.base.db, q.status.as_deref(), page_size, offset)
            .await?;
    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

#[derive(Deserialize, ToSchema)]
struct TriageGapBody {
    /// `open | addressed | dismissed`.
    status: String,
    /// The Knowledge Base item that answers this gap. Written only when
    /// `status = "addressed"`; ignored otherwise.
    #[serde(default)]
    addressed_item_ref: Option<Uuid>,
}

/// Triage a knowledge gap
///
/// Records an author's decision on a gap topic, never a delete, so the queue does not show a judged
/// topic again. AI administrators only. Audited.
#[utoipa::path(
    patch,
    path = "/api/v1/admin/knowledge/gaps/{id}",
    tag = "search",
    params(("id" = Uuid, Path, description = "The gap topic")),
    request_body = TriageGapBody,
    responses(
        (status = 200, description = "Success", body = GapTopic),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
        (status = 404, description = "Gap topic not found", body = ErrorResponse),
        (status = 422, description = "Unknown status", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update)])))),
)]
async fn triage_gap(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Ai>>,
    Path(id): Path<Uuid>,
    Json(body): Json<TriageGapBody>,
) -> Result<Json<GapTopic>, AppError> {
    let topic = crate::telemetry::triage_gap_topic(
        &state.base.db,
        id,
        &body.status,
        body.addressed_item_ref,
    )
    .await?
    .ok_or(AppError::NotFound)?;
    attome_audit::write_business_event(
        &state,
        "knowledge_gap_topic",
        id,
        attome_audit::AuditOperation::Update,
        "knowledge_gap.triage",
        ctx.user_id,
        None,
        None,
        format!("triaged to status \"{}\"", body.status),
    )
    .await;
    Ok(Json(topic))
}
/// Per-collection knowledge coverage for the operator (chatbot plan C8): live
/// items by lifecycle, retrievable chunks, the last index write, and the
/// embedding backlog against the configured model. See
/// [`crate::knowledge_coverage`] for what each number counts.
///
/// Admin-only, like the gap queue: it reads every collection.
#[utoipa::path(
    get,
    path = "/api/v1/admin/knowledge/coverage",
    tag = "search",
    params(OnePageQuery),
    responses(
        (status = 200, description = "Live collections by name, with their coverage", body = PaginatedResponse<crate::knowledge_coverage::CollectionCoverage>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn knowledge_coverage(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
    Query(q): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<crate::knowledge_coverage::CollectionCoverage>>, AppError> {
    let PageWindow {
        page,
        page_size,
        offset,
    } = q.window();
    let (items, total) = crate::knowledge_coverage::collection_coverage(
        &state.base.db,
        crate::scheduler::configured_embedding_model(&state),
        page_size,
        offset,
    )
    .await?;
    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

/// Read the knowledge indexer's state
///
/// When the search drain last advanced, and which embedding model chunk vectors are written with
/// (`null` when knowledge is lexical only). AI administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/knowledge/coverage/indexer",
    tag = "search",
    responses(
        (status = 200, description = "The indexer's state", body = crate::knowledge_coverage::IndexerStatus),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn knowledge_indexer_status(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
) -> Result<Json<crate::knowledge_coverage::IndexerStatus>, AppError> {
    let status = crate::knowledge_coverage::indexer_status(
        &state.base.db,
        crate::scheduler::configured_embedding_model(&state),
    )
    .await?;
    Ok(Json(status))
}

/// A25-T5: one entity's share of the search index, as last measured.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
pub struct IndexSize {
    pub entity_logicalname: String,
    pub row_count: i64,
    pub bytes: i64,
    pub measured_at: chrono::DateTime<chrono::Utc>,
}

/// A25-T5: how far the index is behind, and its size per entity.
#[derive(Debug, Serialize, ToSchema)]
pub struct SearchStatus {
    pub backlog: crate::drain::Backlog,
    /// Per entity, largest first, from the daily upkeep.
    pub sizes: Vec<IndexSize>,
}

/// Search index status
///
/// How far the search index is behind the change feed (unread events and the
/// age of the oldest) and its rows and bytes per entity from the daily
/// measurement. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/search/status",
    tag = "search",
    responses(
        (status = 200, description = "The index's backlog and size", body = SearchStatus),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege, or Search is not licensed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn search_status(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
) -> Result<Json<SearchStatus>, AppError> {
    let backlog = crate::drain::backlog(&state.base.db).await?;
    let sizes: Vec<IndexSize> = sqlx::query_as(
        "SELECT entity_logicalname, row_count, bytes, measured_at FROM search_index_size           ORDER BY bytes DESC, entity_logicalname LIMIT 500",
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(Json(SearchStatus { backlog, sizes }))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/search/status", get(search_status))
        .route("/api/v1/search", get(search))
        .route("/api/v1/search/knowledge", get(knowledge_search))
        .route("/api/v1/search/knowledge/related", get(related_knowledge))
        .route("/api/v1/admin/knowledge/explain", get(explain_knowledge))
        .route("/api/v1/admin/knowledge/gaps", get(list_gaps))
        .route("/api/v1/admin/knowledge/gaps/{id}", patch(triage_gap))
        .route("/api/v1/admin/knowledge/coverage", get(knowledge_coverage))
        .route(
            "/api/v1/admin/knowledge/coverage/indexer",
            get(knowledge_indexer_status),
        )
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document.
#[derive(utoipa::OpenApi)]
#[openapi(paths(
    search,
    knowledge_search,
    related_knowledge,
    explain_knowledge,
    list_gaps,
    triage_gap,
    knowledge_coverage,
    knowledge_indexer_status,
    search_status
))]
#[derive(Debug)]
pub struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn facet_counts_are_most_common_first_and_bounded() {
        let values = ["b", "a", "b", "c", "b", "a"]
            .iter()
            .map(|v| (*v).to_owned());
        let counts = facet_counts(values);
        assert_eq!(
            counts,
            vec![
                FacetCount {
                    value: "b".into(),
                    count: 3
                },
                FacetCount {
                    value: "a".into(),
                    count: 2
                },
                FacetCount {
                    value: "c".into(),
                    count: 1
                },
            ]
        );
        assert_eq!(
            facet_counts((0..50).map(|i| i.to_string())).len(),
            MAX_FACET_VALUES
        );
    }

    /// A long paste is rejected before it reaches PostgreSQL. GIN cost is
    /// roughly linear in term count, so a 500-term tsquery is a cheap
    /// authenticated denial of service — no exploit needed, just a paste.
    #[test]
    fn an_oversized_query_is_rejected_not_executed() {
        let many_terms = "term ".repeat(200);
        assert!(validate_query(&many_terms).is_err());

        let long = "x".repeat(MAX_QUERY_BYTES + 1);
        assert!(validate_query(&long).is_err());

        // And the boundary is inclusive on the accepting side.
        assert!(validate_query(&"x".repeat(MAX_QUERY_BYTES)).is_ok());
        assert!(validate_query(&"a ".repeat(MAX_QUERY_TERMS)).is_ok());
    }

    /// Rejected, never truncated. Silently dropping half a user's query and
    /// returning results for the rest is behaviour nobody can debug from
    /// outside.
    /// Rejected, never truncated — and the error names the cap that was hit.
    ///
    /// Note the input: `"a "` repeated, not `"term "`. Many short tokens stay
    /// under the byte cap and trip the TERM cap, which is the one being
    /// asserted. `"term "` repeated 200 times is 1000 bytes and trips the byte
    /// cap first — a detail that made this test pass for the wrong reason
    /// until it did not.
    #[test]
    fn an_oversized_query_names_the_limit_it_hit() {
        let many_short_terms = "a ".repeat(MAX_QUERY_TERMS + 20);
        assert!(many_short_terms.len() <= MAX_QUERY_BYTES);

        let err = validate_query(&many_short_terms).unwrap_err();
        let message = format!("{err:?}");
        assert!(
            message.contains("terms"),
            "the error must say which cap was hit: {message}"
        );

        let long = "x".repeat(MAX_QUERY_BYTES + 1);
        let err = validate_query(&long).unwrap_err();
        let message = format!("{err:?}");
        assert!(
            message.contains("bytes"),
            "the error must say which cap was hit: {message}"
        );
    }

    #[test]
    fn an_empty_query_is_rejected() {
        assert!(validate_query("").is_err());
        assert!(validate_query("   ").is_err());
    }

    /// Deep paging is a 422, not an empty page. Past the candidate ceiling the
    /// ordering is an artifact of where the cut fell, so "here is page 200"
    /// would present noise confidently.
    #[test]
    fn paging_beyond_the_cap_is_rejected_rather_than_silently_empty() {
        assert!(validate_paging(MAX_PAGE, 25).is_ok());
        assert!(validate_paging(MAX_PAGE + 1, 25).is_err());
        assert!(validate_paging(0, 25).is_err());
        assert!(validate_paging(1, 0).is_err());
        assert!(validate_paging(1, 101).is_err());
    }

    /// The contract the whole file exists for: a count that filled the ceiling
    /// is a FLOOR, not a total. A UI rendering "500" because that is where the
    /// cut fell is lying to someone making a decision on the number. So is one
    /// rendering "3" because a filter left three of the 500.
    #[test]
    fn a_count_at_the_ceiling_is_reported_as_a_floor() {
        assert_eq!(total_for(499, false), Total::Exact { value: 499 });
        assert_eq!(total_for(500, true), Total::AtLeast { value: 500 });
        assert_eq!(total_for(3, true), Total::AtLeast { value: 3 });
    }

    fn legs_of(route: &Route, query: &str) -> Vec<(&'static str, LegPhase)> {
        let normalized = crate::normalize_ar(query);
        let stemmed = crate::project::index_text(query);
        let legs = legs_for(
            route,
            &QueryForms {
                text: query,
                normalized: &normalized,
                stemmed: &stemmed,
                synonyms: &["depot".to_owned()],
                phone: None,
            },
        );
        legs.iter().map(|leg| (leg.id(), leg.phase())).collect()
    }

    /// Every query looks for itself first, in keys, titles and text. Only one
    /// that is neither quoted nor an identifier may fall back on what is close.
    #[test]
    fn each_route_looks_for_the_query_and_then_for_what_is_close() {
        use LegPhase::{Closest, Immediate, Spelling};
        assert_eq!(
            legs_of(&Route::Phrase, "annual review"),
            [("R3.lexical", Immediate)]
        );
        assert_eq!(
            legs_of(&Route::Exact, "CR-90017-3"),
            [
                ("R1.exact", Immediate),
                ("R2.prefix", Immediate),
                ("R3.lexical", Immediate),
            ]
        );
        let counting = crate::router::route("average falcon", Audience::Agent);
        assert!(matches!(counting, Route::Aggregation { .. }));
        for route in [Route::NameLookup, Route::Hybrid, counting] {
            assert_eq!(
                legs_of(&route, "average falcon"),
                [
                    ("R1.exact", Immediate),
                    ("R2.prefix", Immediate),
                    ("R3.lexical", Immediate),
                    ("R1.translit", Immediate),
                    ("R3.synonym", Immediate),
                    ("R4.word1", Closest),
                    ("R4.word2", Closest),
                    ("R5.word1", Spelling),
                    ("R5.word2", Spelling),
                    ("R5.fuzzy", Spelling),
                ],
                "{route:?}"
            );
        }
    }

    /// Close by meaning, by spelling or by one word is still only close. A
    /// record found any other way, or put there by an administrator, is not.
    #[test]
    fn a_record_is_only_close_when_every_leg_that_found_it_is() {
        let found = |legs: &[&str]| -> Vec<String> { legs.iter().map(|l| (*l).into()).collect() };
        assert!(only_close(&found(&["R5.fuzzy"])));
        assert!(only_close(&found(&["R4.vector", "R4.word1", "R5.word2"])));
        assert!(!only_close(&found(&["R3.lexical", "R4.vector"])));
        assert!(!only_close(&found(&["R1.exact"])));
        assert!(!only_close(&found(&["pin"])));
    }

    /// Titles are compared with the words nobody uses, and with the query as a
    /// whole when there is none and that is cheap. A question whose words are
    /// all in use, one of them everywhere, is not held up by any of it.
    #[test]
    fn only_a_word_nobody_uses_is_taken_for_a_typo() {
        let legs = word_legs("falcn customers");
        let mut legs: Vec<&dyn SqlLeg> = legs.iter().map(|leg| leg.as_ref()).collect();
        let whole = FuzzyLeg {
            deferred: true,
            ..FuzzyLeg::default()
        };
        legs.push(&whole);
        let compared = |found: &[&str], common_word: bool| -> Vec<&'static str> {
            let found: Vec<crate::controls::FusedRow> = found
                .iter()
                .map(|leg| {
                    let legs = vec![(*leg).to_owned()];
                    (
                        Uuid::now_v7(),
                        "account".into(),
                        0.5,
                        legs,
                        serde_json::Value::Null,
                    )
                })
                .collect();
            spelling_legs(&legs, &found, common_word)
                .iter()
                .map(|leg| leg.id())
                .collect()
        };
        assert_eq!(compared(&[], false), ["R5.word1", "R5.word2"]);
        assert_eq!(compared(&["R4.word2"], false), ["R5.word1"]);
        assert_eq!(compared(&["R4.word2"], true), ["R5.word1"]);
        // Found by meaning says nothing about how it is spelt.
        assert_eq!(compared(&["R4.vector", "R4.word2"], true), ["R5.word1"]);
        assert_eq!(compared(&["R4.word1", "R4.word2"], false), ["R5.fuzzy"]);
        assert!(compared(&["R4.word1", "R4.word2"], true).is_empty());
        // One used in a note is used.
        assert_eq!(compared(&["R4.word1.timeline"], false), ["R5.word2"]);
    }

    /// Every word of the query, some in the record and the others in what is
    /// written about it, is all that was asked for. Some of them are not, nor
    /// is a query of one word, which is looked up as a whole.
    #[test]
    fn a_record_and_its_notes_answer_a_query_together() {
        let has = |query: &str, matched: &[&str]| -> bool {
            let legs = word_legs(query);
            let legs: Vec<&dyn SqlLeg> = legs.iter().map(|leg| leg.as_ref()).collect();
            let matched: Vec<String> = matched.iter().map(|leg| (*leg).to_owned()).collect();
            has_every_word(&matched, &word_by_word(query, &legs))
        };
        assert!(has(
            "falcon roof leaks",
            &["R4.word1", "R4.word2.timeline", "R4.word3.timeline"]
        ));
        assert!(has("falcon roof", &["R4.word1", "R4.word2", "R4.vector"]));
        assert!(!has(
            "falcon roof leaks",
            &["R4.word1", "R4.word2.timeline"]
        ));
        // Spelt alike is not the same word.
        assert!(!has("falcon roof", &["R4.word1", "R5.word2"]));
        assert!(!has("falcon", &["R5.word1"]));
        assert!(!has("falcon", &[]));
        // The ninth word was not looked up, so nothing is known about it.
        let all = [
            "R4.word1", "R4.word2", "R4.word3", "R4.word4", "R4.word5", "R4.word6", "R4.word7",
            "R4.word8",
        ];
        let eight = "falcon roof leaks heron crane badger otter weasel";
        assert!(has(eight, &all));
        assert!(!has(&format!("{eight} stoat"), &all));
    }

    /// A record both statements found counts for both, and the list stays in
    /// order of score.
    #[test]
    fn what_comes_closest_joins_what_was_found_by_meaning() {
        let (a, b, c) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let row = |id: Uuid, score: f64, leg: &str| -> crate::controls::FusedRow {
            (
                id,
                "account".into(),
                score,
                vec![leg.into()],
                serde_json::Value::Null,
            )
        };
        let mut fused = vec![row(a, 0.5, "R4.vector"), row(b, 0.25, "R4.vector")];
        add_closest(
            &mut fused,
            vec![row(b, 0.5, "R4.word1"), row(c, 0.125, "R5.fuzzy")],
        );
        let order: Vec<(Uuid, f64)> = fused.iter().map(|r| (r.0, r.2)).collect();
        assert_eq!(order, [(b, 0.75), (a, 0.5), (c, 0.125)]);
        assert_eq!(fused[0].3, ["R4.vector", "R4.word1"]);
    }

    /// A record found by two statements has the leg counts of both, so that
    /// every leg it lists has its count.
    #[test]
    fn a_record_found_twice_keeps_the_counts_of_both() {
        let id = Uuid::now_v7();
        let row = |leg: &str, counts: serde_json::Value| -> crate::controls::FusedRow {
            (id, "account".into(), 0.5, vec![leg.into()], counts)
        };
        let mut fused = vec![row("R3.lexical", serde_json::json!({ "R3.lexical": 2 }))];
        add_closest(
            &mut fused,
            vec![row(
                "R3.lexical.timeline",
                serde_json::json!({ "R3.lexical.timeline": 1 }),
            )],
        );
        assert_eq!(fused.len(), 1);
        assert_eq!(
            fused[0].4,
            serde_json::json!({ "R3.lexical": 2, "R3.lexical.timeline": 1 })
        );
    }

    /// `Total` serialises as a tagged union, so a client cannot read a floor
    /// as an exact number by ignoring a sibling boolean it never noticed.
    #[test]
    fn total_serialises_with_its_kind() {
        let exact = serde_json::to_string(&Total::Exact { value: 7 }).unwrap();
        let at_least = serde_json::to_string(&Total::AtLeast { value: 500 }).unwrap();
        assert!(exact.contains("\"kind\":\"exact\""), "{exact}");
        assert!(at_least.contains("\"kind\":\"at_least\""), "{at_least}");
    }

    #[test]
    fn the_audience_parameter_is_validated() {
        assert_eq!(parse_audience(None).unwrap(), Audience::Human);
        assert_eq!(parse_audience(Some("human")).unwrap(), Audience::Human);
        assert_eq!(parse_audience(Some("agent")).unwrap(), Audience::Agent);
        assert!(parse_audience(Some("root")).is_err());
    }

    /// Every route has a stable wire name. These reach the impression log's
    /// `route` column, and a renamed value silently splits one population into
    /// two in every later analysis.
    #[test]
    fn route_names_are_stable() {
        assert_eq!(route_name(&Route::Exact), "exact");
        assert_eq!(route_name(&Route::Phrase), "phrase");
        assert_eq!(route_name(&Route::NameLookup), "name_lookup");
        assert_eq!(route_name(&Route::Hybrid), "hybrid");
        assert_eq!(
            route_name(&Route::Aggregation {
                hint: crate::router::RouteHint {
                    tool: "query.execute"
                }
            }),
            "aggregation"
        );
    }
}
