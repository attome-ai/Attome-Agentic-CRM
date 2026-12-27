//! Stage 1's legs: R1 exact, R2 prefix, R3 lexical, and the two that run only
//! when those find nothing, R4 one word and R5 fuzzy (TODO-012).
//!
//! None needs an embedding, so a phase's legs fuse into **one** statement.
//! `P-search-and-retrieval` §11.2 is emphatic about why: "parallel legs" would
//! mean one pooled connection per leg, and under concurrency the POOL becomes
//! the ceiling long before PostgreSQL does. Four legs at four connections
//! apiece is a connection-starvation incident waiting for a busy morning.
//!
//! Every leg here selects `(record_id, entity_logicalname, score)` and nothing
//! else. Ranking fuses them afterwards; a leg that tried to return display
//! columns would make the union wider for no benefit and would have to agree
//! with every other leg about the projection.

use sqlx::{Postgres, QueryBuilder};

use super::{LegPhase, SqlLeg};
use crate::corpus::timeline::NOT_OF_TIMELINE;

/// Per-leg candidate ceiling.
///
/// Each leg's CTE carries its own `LIMIT`, which is what makes
/// `Completeness::HitCeiling` a genuinely per-leg signal even though the
/// fused statement shares one timeout domain.
pub const LEG_CEILING: i64 = 500;

/// The most matches a full-text leg scores ([`SqlLeg::candidate_cap`]). A
/// person's search runs as they type, and a word like "invoice" can be in most
/// of a large index: ranking all of it would take seconds to say nothing.
pub const LEXICAL_CANDIDATE_CAP: i64 = 5_000;

/// The most matches a search scores for all its words together, when it looks
/// them up one at a time ([`WordLeg`]). A question can have several words that
/// are in every fourth record. To look through [`LEXICAL_CANDIDATE_CAP`] for
/// each takes as long as that many searches, and none of those words says which
/// record is meant. The word that does say it is a rare one, and gets nowhere
/// near its share.
pub const WORDS_CANDIDATE_CAP: i64 = 8_000;

/// What a place among the exact hits counts ([`SqlLeg::weight`]): more than
/// the first place in every other list together.
pub const EXACT_WEIGHT: f64 = 8.0;

/// R1 — exact key lookup.
///
/// Ranked above everything else, and deliberately: someone who pastes an
/// invoice number wants *that invoice*, not the best textual match for its
/// digits. Records that only mention the number come after it
/// ([`EXACT_WEIGHT`]).
///
/// The query is looked up as typed and as an identifier
/// ([`crate::corpus::identifier_key`]), so a number is found however it is
/// spaced or hyphenated.
pub struct ExactKeyLeg {
    pub normalized_query: String,
}

impl std::fmt::Debug for ExactKeyLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ExactKeyLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for ExactKeyLeg {
    fn id(&self) -> &'static str {
        "R1.exact"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    fn weight(&self) -> f64 {
        EXACT_WEIGHT
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, 1.0::real AS score \
             FROM search_index t WHERE t.corpus = 'record' AND t.exact_keys && ARRAY[",
        );
        qb.push_bind(self.normalized_query.clone());
        qb.push(", ");
        qb.push_bind(crate::corpus::identifier_key(&self.normalized_query));
        qb.push("]::text[]");
    }
}

/// R1, phone form (A25-T2): a query that is a phone number written locally
/// (`0501234567`) also looks up its international key (`+966501234567`), the
/// form a record's phone attribute is indexed under.
pub struct PhoneKeyLeg {
    pub phone_key: String,
}

impl std::fmt::Debug for PhoneKeyLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PhoneKeyLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for PhoneKeyLeg {
    fn id(&self) -> &'static str {
        "R1.phone"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    fn weight(&self) -> f64 {
        EXACT_WEIGHT
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, 1.0::real AS score \
             FROM search_index t WHERE t.corpus = 'record' AND t.exact_keys @> ARRAY[",
        );
        qb.push_bind(self.phone_key.clone());
        qb.push("]::text[]");
    }
}

/// R1, transliteration (A25-T12): a name typed in the other script
/// (`Abdullah` for `عبدالله`) finds the record through the transliteration
/// keys indexed with its title (`crate::corpus::translit_keys`). Scored just
/// under an exact key: a spelling match, not an identity.
pub struct TranslitKeyLeg {
    pub key: String,
}

impl std::fmt::Debug for TranslitKeyLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TranslitKeyLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for TranslitKeyLeg {
    fn id(&self) -> &'static str {
        "R1.translit"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, 0.9::real AS score \
             FROM search_index t WHERE t.corpus = 'record' AND t.exact_keys @> ARRAY[",
        );
        qb.push_bind(crate::normalize_ar(&self.key));
        qb.push("]::text[]");
    }
}

/// R2 — prefix / typeahead.
///
/// `title_norm ^@ query`, looked up in the `text_pattern_ops` btree. The query
/// is taken as it is, so a `%` or `_` that somebody types is that sign and no
/// pattern. As a `LIKE` it could also use the trigram index, and for a common
/// word PostgreSQL did, and read three times the titles that begin with it.
pub struct PrefixLeg {
    pub normalized_query: String,
}

impl std::fmt::Debug for PrefixLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PrefixLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for PrefixLeg {
    fn id(&self) -> &'static str {
        "R2.prefix"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    /// As many as it lists: they all score the same, so there are no better
    /// ones to look for.
    fn candidate_cap(&self) -> Option<i64> {
        Some(LEG_CEILING)
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, 0.9::real AS score \
             FROM search_index t WHERE t.corpus = 'record' AND t.title_norm ^@ ",
        );
        qb.push_bind(self.normalized_query.clone());
    }
}

/// Appends the platform's one full-text predicate:
/// `plainto_tsquery('attome_search', <stemmed_query>) AS q(query)`, every word
/// in any order.
///
/// Meant to be followed by `WHERE <alias>.tsv @@ q.query` and ranked by
/// `q.query`. Shared by every caller that ranks against a `tsvector` column —
/// these legs and `knowledge.rs`'s chunk retrieval — so the configuration name
/// and the query itself are bound in exactly one place rather than two copies
/// a future change has to find and keep in sync by hand.
pub fn push_lexical_tsquery(qb: &mut QueryBuilder<'_, Postgres>, stemmed_query: &str) {
    qb.push("plainto_tsquery('attome_search', ");
    qb.push_bind(stemmed_query.to_owned());
    qb.push(") AS q(query)");
}

/// [`push_lexical_tsquery`] for words that must stand together, in this order.
pub(crate) fn push_in_order_tsquery(qb: &mut QueryBuilder<'_, Postgres>, stemmed_query: &str) {
    qb.push("phraseto_tsquery('attome_search', ");
    qb.push_bind(stemmed_query.to_owned());
    qb.push(") AS q(query)");
}

/// R3 — lexical full-text over the `simple`-configuration tsvector: every word
/// of the query, in the title or the text.
///
/// `ts_rank_cd` with normalization flag 32 (`rank / (rank + 1)`), which bounds
/// the score into `[0,1)` so it is commensurable with the other legs' scores
/// when RRF fuses them. Without normalization a long document's raw rank is
/// unbounded and would dominate the fusion for reasons that have nothing to do
/// with relevance.
pub struct LexicalLeg {
    /// Already normalized AND stemmed by the caller, using the same
    /// `lang::` functions the drain used at index time. A leg that stemmed its
    /// own input would be a second stemming implementation — see `lang`'s
    /// module doc for why that is the failure this design exists to avoid.
    pub stemmed_query: String,
    /// The words must also stand together, in this order: a quoted query, or
    /// the parts of one identifier (`CR-90017-3`). Looked for in the passages
    /// of long texts too ([`InPassages`]).
    pub in_order: bool,
}

impl LexicalLeg {
    /// Every word, in any order.
    pub fn all_words(stemmed_query: &str) -> Self {
        Self {
            stemmed_query: stemmed_query.to_owned(),
            in_order: false,
        }
    }

    /// Every word, together and in this order.
    pub fn in_order(stemmed_query: &str) -> Self {
        Self {
            stemmed_query: stemmed_query.to_owned(),
            in_order: true,
        }
    }
}

impl std::fmt::Debug for LexicalLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LexicalLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for LexicalLeg {
    fn id(&self) -> &'static str {
        "R3.lexical"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    fn candidate_cap(&self) -> Option<i64> {
        Some(LEXICAL_CANDIDATE_CAP)
    }
    fn lists_items(&self) -> bool {
        self.also().is_some()
    }
    fn also(&self) -> Option<Box<dyn SqlLeg + '_>> {
        if !self.in_order || !self.stemmed_query.contains(' ') {
            return None;
        }
        Some(Box::new(InPassages(&self.stemmed_query)))
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, \
             ts_rank_cd(t.tsv, q.query, 32)::real AS score \
             FROM search_index t, ",
        );
        if self.in_order {
            push_in_order_tsquery(qb, &self.stemmed_query);
        } else {
            push_lexical_tsquery(qb, &self.stemmed_query);
        }
        qb.push(" WHERE t.corpus = 'record' AND t.tsv @@ q.query");
    }
}

/// Words that stand together in a passage of a record's own long text or of
/// its file. Of a text PostgreSQL keeps 256 places of one word, and none after
/// the 16,383rd of all: in a contract its row stops seeing which words stand
/// together after some ten pages, in a price list after 256 codes that begin
/// alike. A passage is short enough to see it.
///
/// Its words carry no weight, so a record whose row says it ranks above.
struct InPassages<'a>(&'a str);

impl SqlLeg for InPassages<'_> {
    fn id(&self) -> &'static str {
        "R3.lexical"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, \
             ts_rank_cd(c.tsv, q.query, 32)::real AS score \
             FROM record_chunk c JOIN search_index t ON t.corpus = 'record' \
              AND t.entity_logicalname = c.source_entity AND t.record_id = c.source_id, ",
        );
        push_in_order_tsquery(qb, self.0);
        qb.push(" WHERE c.tsv @@ q.query AND ")
            .push(NOT_OF_TIMELINE);
    }
}

/// The most words of one query that get a leg of their own.
pub const MAX_WORD_LEGS: usize = 8;

/// The ids of the legs that look up a word, by its number in the query. One
/// each, so that a record found says which of the words it has.
const WORD_LEG_IDS: [&str; MAX_WORD_LEGS] = [
    "R4.word1", "R4.word2", "R4.word3", "R4.word4", "R4.word5", "R4.word6", "R4.word7", "R4.word8",
];

/// The ids of the legs that look for what a word may be a misspelling of.
const MISSPELT_LEG_IDS: [&str; MAX_WORD_LEGS] = [
    "R5.word1", "R5.word2", "R5.word3", "R5.word4", "R5.word5", "R5.word6", "R5.word7", "R5.word8",
];

/// R4 — one word of a query no record has every word of.
///
/// Such a query gets one of these legs per word that says something
/// ([`word_legs`]), so a question ("which customer uses Zebra scanners")
/// still finds the record it is about. Separate lists, and not one "any of
/// these words" query, because fusing ranks is what tells a rare word from a
/// common one: the three records with `zebra` all have a place near the top of
/// its list, while the thousands with `customer` share out theirs, and a record
/// with two of the words has a place in both.
///
/// `ts_rank`, which weighs the title above the text, with flag 1, which marks
/// a long text down a little for the words it has by chance.
pub struct WordLeg {
    /// Which word of the query it is, from 0 and below [`MAX_WORD_LEGS`].
    pub number: usize,
    /// How many of them are looked up, this one included.
    pub of: usize,
    /// The word in index form. A hyphenated one is several words, and all of
    /// them must match.
    pub stemmed_word: String,
}

/// The most matches one of `words` words may score: its share of
/// [`WORDS_CANDIDATE_CAP`]. Pure.
pub(crate) fn word_candidate_cap(words: usize) -> i64 {
    let words = i64::try_from(words).unwrap_or(i64::MAX).max(1);
    (WORDS_CANDIDATE_CAP / words).clamp(LEG_CEILING, LEXICAL_CANDIDATE_CAP)
}

impl std::fmt::Debug for WordLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WordLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for WordLeg {
    fn id(&self) -> &'static str {
        WORD_LEG_IDS[self.number]
    }
    /// The second statement: a record with every word is a better answer, and
    /// when there is one these are only noise around it.
    fn phase(&self) -> LegPhase {
        LegPhase::Closest
    }
    fn candidate_cap(&self) -> Option<i64> {
        Some(word_candidate_cap(self.of))
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, \
             ts_rank(t.tsv, q.query, 1)::real AS score \
             FROM search_index t, ",
        );
        push_lexical_tsquery(qb, &self.stemmed_word);
        qb.push(" WHERE t.corpus = 'record' AND t.tsv @@ q.query");
    }
}

/// The words of `text` worth looking up one at a time
/// ([`crate::project::content_words`]), at most [`MAX_WORD_LEGS`]. Past that
/// the longest are kept, since a long word tends to say more. Pure.
fn looked_up_words(text: &str) -> Vec<crate::project::ContentWord> {
    let mut words = crate::project::content_words(text);
    if words.len() > MAX_WORD_LEGS {
        // Stable, so words of one length stay in the order they were typed.
        words.sort_by_key(|w| std::cmp::Reverse(w.stemmed.chars().count()));
        words.truncate(MAX_WORD_LEGS);
    }
    words
}

/// The words of `text` to look up one at a time as they are. None for a query
/// of one word: that would repeat the search for every word of it. Pure.
pub(crate) fn words_apart(text: &str) -> Vec<crate::project::ContentWord> {
    let words = looked_up_words(text);
    match words.as_slice() {
        [only] if only.stemmed == crate::project::index_text(text) => Vec::new(),
        _ => words,
    }
}

/// The legs that look up the words of `text` one at a time: each as it is
/// ([`words_apart`]), and then as what it may be a misspelling of. Pure.
pub fn word_legs(text: &str) -> Vec<Box<dyn SqlLeg>> {
    let mut legs: Vec<Box<dyn SqlLeg>> = Vec::new();
    let words = words_apart(text);
    let of = words.len();
    for (number, word) in words.into_iter().enumerate() {
        legs.push(Box::new(WordLeg {
            number,
            of,
            stemmed_word: word.stemmed,
        }));
    }
    for (number, word) in looked_up_words(text).into_iter().enumerate() {
        if MisspeltWordLeg::applies_to(&word.normalized) {
            legs.push(Box::new(MisspeltWordLeg {
                number,
                normalized_word: word.normalized,
            }));
        }
    }
    legs
}

/// C10-T1 — the query's glossary synonyms, full-text, as one leg: a record
/// that uses another name for what the query names. Scored a fifth below a
/// literal lexical hit, so the word the person typed still ranks first.
pub struct SynonymLeg {
    /// Each alternative already normalized and stemmed like the query.
    pub stemmed_alternatives: Vec<String>,
}

impl std::fmt::Debug for SynonymLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SynonymLeg").finish_non_exhaustive()
    }
}

impl SqlLeg for SynonymLeg {
    fn id(&self) -> &'static str {
        "R3.synonym"
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Immediate
    }
    fn candidate_cap(&self) -> Option<i64> {
        Some(LEXICAL_CANDIDATE_CAP)
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, \
             (ts_rank_cd(t.tsv, q.query, 32) * 0.8)::real AS score \
             FROM search_index t, ",
        );
        push_any_of_tsquery(qb, &self.stemmed_alternatives);
        qb.push(" WHERE t.corpus = 'record' AND t.tsv @@ q.query");
    }
}

/// Appends `(SELECT ...) AS q(query)`: all the words of any one of
/// `alternatives`, each in index form.
pub(crate) fn push_any_of_tsquery(qb: &mut QueryBuilder<'_, Postgres>, alternatives: &[String]) {
    qb.push("(SELECT ");
    for (i, alternative) in alternatives.iter().enumerate() {
        if i > 0 {
            qb.push(" || ");
        }
        qb.push("plainto_tsquery('attome_search', ");
        qb.push_bind(alternative.clone());
        qb.push(")");
    }
    if alternatives.is_empty() {
        qb.push("plainto_tsquery('attome_search', '')");
    }
    qb.push(") AS q(query)");
}

/// AA2-T1: the most trigram matches the fuzzy leg scores.
pub const FUZZY_CANDIDATE_CAP: i64 = 2_000;

/// R5 — fuzzy / typo tolerance.
///
/// **`title_norm` only, never the body.** Trigram similarity over a long body
/// is both slow and meaningless — every sufficiently long text is somewhat
/// similar to every query. Restricting it to titles is what keeps this a typo
/// corrector rather than a random-result generator.
pub struct FuzzyLeg {
    pub normalized_query: String,
    /// Below this, a trigram match is noise. 0.3 is `pg_trgm`'s own default
    /// threshold; it is named here rather than relying on the session GUC,
    /// which a pooled connection may carry over from another caller.
    pub threshold: f32,
    /// AA6-T1: wait for [`LegPhase::Spelling`] (a typo is the fallback, not a
    /// contender). Off by default, so a caller that fuses everything at once
    /// keeps doing so.
    pub deferred: bool,
}

impl std::fmt::Debug for FuzzyLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FuzzyLeg").finish_non_exhaustive()
    }
}

impl Default for FuzzyLeg {
    fn default() -> Self {
        Self {
            normalized_query: String::new(),
            threshold: 0.3,
            deferred: false,
        }
    }
}

impl SqlLeg for FuzzyLeg {
    fn id(&self) -> &'static str {
        "R5.fuzzy"
    }
    fn phase(&self) -> LegPhase {
        if self.deferred {
            LegPhase::Spelling
        } else {
            LegPhase::Immediate
        }
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        // AA6-T1: `%` is what the `search_index_title_trgm_idx` GIN index
        // answers (at the session's `pg_trgm.similarity_threshold`, 0.3
        // unless the caller set it); the explicit `similarity > threshold`
        // keeps the bar this leg names whatever the session says.
        //
        // AA2-T1: the `%` matches are capped at [`FUZZY_CANDIDATE_CAP`]
        // before anything is scored. Titles that share a pattern (a million
        // `INV-2026-000123`s, or the load test's `bulk-row-<n>`) all clear
        // 0.3 against such a query, and scoring and sorting every one took
        // seconds a search (scale run 50751008852). Past the cap the query
        // is too common for typo tolerance to rank anything useful. The
        // outer row keeps the alias `t` and every column the visibility
        // filter names: entity, record and the fast tier's organization.
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, \
             similarity(t.title_norm, ",
        );
        qb.push_bind(self.normalized_query.clone());
        qb.push(
            ")::real AS score FROM (SELECT s.record_id, s.entity_logicalname, s.organization_ref, s.title_norm \
             FROM search_index s WHERE s.title_norm % ",
        );
        qb.push_bind(self.normalized_query.clone());
        qb.push(" LIMIT ");
        qb.push_bind(FUZZY_CANDIDATE_CAP);
        qb.push(") t WHERE similarity(t.title_norm, ");
        qb.push_bind(self.normalized_query.clone());
        qb.push(") > ");
        qb.push_bind(self.threshold);
        qb.push("::real");
    }
}

/// How much of a word's spelling a title has to share before
/// [`MisspeltWordLeg`] compares them, from 0 to 1: the setting the `%>`
/// operator reads. PostgreSQL's own 0.6 misses `nortwind` for `northwind`.
/// Much lower, and the titles with some other very common word are all read for
/// the few letters they share.
pub const SHARED_SPELLING: f32 = 0.35;

/// How alike two words are, from 0 to 1, when one is taken for a misspelling of
/// the other although they are more than a letter apart. Lower, and `accordion`
/// finds `accommodation`; at 0.5, half as many words with two slips are found.
const ALIKE: f32 = 0.4;

/// The shortest word taken for a misspelling. One of three letters is a letter
/// away from too many others.
const LEAST_CORRECTED: usize = 4;

/// The longest word whose near misses are written out ([`near_misses`]). One
/// slip in a longer word leaves the two [`ALIKE`] in any case.
const LONGEST_WRITTEN_OUT: usize = 12;

/// The regular expression for a title with a word that begins with `word`,
/// which somebody may still be typing, or is one slip away from it: a letter
/// left out, wrong or too many, or two neighbours swapped. The `s` of a plural
/// is no slip, and an Arabic word may have another article there. Pure.
///
/// How alike two words are ([`ALIKE`]) does not tell this for short ones:
/// `tokyo` has more in common with `token` than `acne` has with `acme`.
fn near_misses(word: &str) -> String {
    let (article, word, ending) = if word.chars().any(crate::project::is_arabic) {
        (
            format!("(?:{})?", crate::lang::stem::ARABIC_ARTICLES.join("|")),
            crate::lang::stem::without_article(word),
            "",
        )
    } else {
        (String::new(), word, "s?")
    };
    // A letter stands for itself. Any other sign, such as the hyphen in
    // `al-khalifa`, stands for any sign, so nothing that somebody types is an
    // instruction here.
    let written = |text: &str| -> Vec<String> {
        text.chars()
            .map(|c| {
                if c.is_alphanumeric() {
                    c.to_string()
                } else {
                    r"\W".to_owned()
                }
            })
            .collect()
    };
    let mut ways = vec![written(word).concat()];
    let singular = word
        .strip_suffix('s')
        .filter(|one| one.chars().count() >= LEAST_CORRECTED && !one.ends_with('s'));
    let letters = written(singular.unwrap_or(word));
    if letters.len() <= LONGEST_WRITTEN_OUT {
        for at in 0..=letters.len() {
            let (before, after) = letters.split_at(at);
            let before = before.concat();
            ways.push(format!(r"{before}\w{}{ending}\M", after.concat()));
            if let [_, rest @ ..] = after {
                ways.push(format!(r"{before}\w?{}{ending}\M", rest.concat()));
            }
            if let [letter, next, rest @ ..] = after {
                ways.push(format!(
                    r"{before}{next}{letter}{}{ending}\M",
                    rest.concat()
                ));
            }
        }
    }
    format!(r"\m{article}(?:{})", ways.join("|"))
}

/// R5, for one word: titles with a word spelt nearly like it.
///
/// Comparing the whole query with a title ([`FuzzyLeg`]) says little when one
/// of its words is common. `falcn customers` is closer to every title with
/// `customer` in it than to `Gulf Falcon Logistics`, and a large index has tens
/// of thousands of those to compare. The one wrong word finds its title, and
/// only the few titles that share enough of its letters are read for it.
///
/// Most words that nobody uses are not misspelt: they are about something that
/// is not there, and `tokyo` should not bring back `Bearer Token`. So the
/// letters only pick the titles to look at. What counts is that a word there
/// begins with this one or is one slip away from it ([`near_misses`]), or that
/// the two are [`ALIKE`] all the same, as long words with two slips are.
pub struct MisspeltWordLeg {
    /// Which word of the query it is, as in [`WordLeg::number`].
    pub number: usize,
    /// The word in the form titles are kept in, not stemmed: a title keeps the
    /// article of an Arabic word, and most of a short word is its ending.
    pub normalized_word: String,
}

impl std::fmt::Debug for MisspeltWordLeg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MisspeltWordLeg").finish_non_exhaustive()
    }
}

impl MisspeltWordLeg {
    /// A number that is nowhere is not a typo for another.
    fn applies_to(word: &str) -> bool {
        word.chars().count() >= LEAST_CORRECTED && !word.chars().any(char::is_numeric)
    }
}

impl SqlLeg for MisspeltWordLeg {
    fn id(&self) -> &'static str {
        MISSPELT_LEG_IDS[self.number]
    }
    fn phase(&self) -> LegPhase {
        LegPhase::Spelling
    }
    fn candidate_cap(&self) -> Option<i64> {
        Some(FUZZY_CANDIDATE_CAP)
    }
    /// A word that somebody uses is not misspelt.
    fn second_try_for(&self) -> Option<&'static str> {
        Some(WORD_LEG_IDS[self.number])
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(
            "SELECT t.record_id, t.entity_logicalname, \
             strict_word_similarity(",
        );
        qb.push_bind(self.normalized_word.clone());
        qb.push(
            ", t.title_norm)::real AS score \
             FROM search_index t WHERE t.corpus = 'record' AND t.title_norm %> ",
        );
        qb.push_bind(self.normalized_word.clone());
        qb.push(" AND (t.title_norm ~ ");
        qb.push_bind(near_misses(&self.normalized_word));
        qb.push(" OR strict_word_similarity(");
        qb.push_bind(self.normalized_word.clone());
        qb.push(", t.title_norm) >= ");
        qb.push_bind(ALIKE);
        qb.push("::real)");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::legs::{census, push_leg};
    use attome_security::visibility::PolymorphicVisibility;
    use attome_server::security::{AccessLevel, SecurityContext};
    use std::collections::{HashMap, HashSet};
    use uuid::Uuid;

    fn ctx() -> SecurityContext {
        let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
        built.accessible_org_ids = vec![Uuid::now_v7()];
        built.team_ids = vec![Uuid::now_v7()];
        built.role_ids = None;
        built
    }

    fn access_map() -> HashMap<String, (Uuid, AccessLevel)> {
        let mut m = HashMap::new();
        m.insert("account".to_string(), (Uuid::now_v7(), AccessLevel::Team));
        m
    }

    fn all_legs() -> Vec<Box<dyn SqlLeg>> {
        vec![
            Box::new(ExactKeyLeg {
                normalized_query: "inv-123".into(),
            }),
            Box::new(PrefixLeg {
                normalized_query: "acme".into(),
            }),
            Box::new(LexicalLeg::all_words("acme invoic")),
            Box::new(FuzzyLeg {
                normalized_query: "acme".into(),
                ..FuzzyLeg::default()
            }),
            Box::new(WordLeg {
                number: 0,
                of: 1,
                stemmed_word: "acme".into(),
            }),
            Box::new(MisspeltWordLeg {
                number: 0,
                normalized_word: "acne".into(),
            }),
        ]
    }

    fn sql_of(leg: &dyn SqlLeg) -> String {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        leg.push_candidates(&mut qb);
        qb.into_sql()
    }

    /// The index has records only, and yet each leg says that it wants those:
    /// the key of the table begins with it. When PostgreSQL knows nothing about
    /// the tables yet, as right after an import, it takes somebody to have one
    /// record shared with them, and starts from that. With the whole key it
    /// then looks up each of the 2,000 they do have. Without, it read every
    /// title again for each of them, for 20 seconds.
    #[test]
    fn a_shared_record_can_be_looked_up_by_its_whole_key() {
        let by_key: [Box<dyn SqlLeg>; 3] = [
            Box::new(PhoneKeyLeg {
                phone_key: "12025550142".into(),
            }),
            Box::new(TranslitKeyLeg { key: "acme".into() }),
            Box::new(SynonymLeg {
                stemmed_alternatives: vec!["depot".into()],
            }),
        ];
        for leg in all_legs().into_iter().chain(by_key) {
            let sql = sql_of(leg.as_ref());
            assert_eq!(
                sql.contains("FROM search_index t"),
                sql.contains("t.corpus = 'record'"),
                "{}: {sql}",
                leg.id()
            );
        }
    }

    /// **The** test for this file. Every Stage 1 leg, pushed the sanctioned
    /// way, carries the visibility fragment and the deny check. A leg added
    /// later that forgets either fails here with a message saying what it
    /// would have leaked.
    #[test]
    fn every_stage_one_leg_passes_the_visibility_census() {
        let c = ctx();
        let map = access_map();
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);

        let legs = all_legs();
        let quoted = LexicalLeg::in_order("acme invoic");
        let mut refs: Vec<&dyn SqlLeg> = legs.iter().map(|l| l.as_ref()).collect();
        refs.push(&quoted);
        census(&refs, &vis, "t.entity_logicalname", "t.record_id")
            .expect("every Stage 1 leg must carry visibility");
    }

    /// Only the one-word legs wait: a leg in the wrong phase would silently
    /// move to a later round trip and be absent from the first page of
    /// results.
    #[test]
    fn every_leg_but_one_word_is_immediate() {
        for leg in all_legs() {
            let expected = match leg.id() {
                "R4.word1" => LegPhase::Closest,
                "R5.word1" => LegPhase::Spelling,
                _ => LegPhase::Immediate,
            };
            assert_eq!(leg.phase(), expected, "{}", leg.id());
        }
    }

    /// Someone who pastes a number wants that record, so one exact hit counts
    /// more than the first place in every other list of its statement, and no
    /// other list counts more than another.
    #[test]
    fn an_exact_hit_outranks_a_first_place_everywhere_else() {
        let others: f64 = all_legs()
            .iter()
            .filter(|leg| leg.id() != "R1.exact")
            .map(|leg| {
                assert_eq!(leg.weight(), 1.0, "{}", leg.id());
                leg.weight()
            })
            .sum();
        let phone = PhoneKeyLeg {
            phone_key: "+12025550142".into(),
        };
        assert!(EXACT_WEIGHT > others);
        assert_eq!(phone.weight(), EXACT_WEIGHT);
    }

    /// Quoted words and the parts of one identifier must stand together; the
    /// words of an ordinary query may stand anywhere.
    #[test]
    fn a_quoted_query_keeps_its_order() {
        let quoted = LexicalLeg::in_order("compressor trip");
        let in_passages = quoted.also().expect("passages are looked in too");
        assert!(quoted.lists_items(), "one record can be found in both");
        for sql in [sql_of(&quoted), sql_of(in_passages.as_ref())] {
            assert!(sql.contains("phraseto_tsquery('attome_search'"), "{sql}");
        }
        let plain = LexicalLeg::all_words("compressor trip");
        for leg in [&plain, &LexicalLeg::in_order("90017")] {
            assert!(leg.also().is_none() && !leg.lists_items());
        }
        let plain = sql_of(&plain);
        assert!(plain.contains("plainto_tsquery('attome_search'"), "{plain}");
    }

    /// What a question is about gets looked up a word at a time.
    #[test]
    fn a_question_is_looked_up_by_the_words_that_say_something() {
        let words = |text: &str| -> Vec<String> {
            looked_up_words(text)
                .into_iter()
                .map(|word| word.stemmed)
                .collect()
        };
        assert_eq!(
            words("Which customer uses Zebra scanners?"),
            ["customer", "use", "zebra", "scanner"]
        );
        // A code is one thing, and all of it must match.
        assert_eq!(words("status of BH-204"), ["status", "bh 204"]);
        assert!(words("what is the").is_empty());
        let long = "one three fourteen seventeen a1 b2 c3 d4 e5 f6 g7 h8";
        let kept = words(long);
        assert_eq!(kept.len(), MAX_WORD_LEGS);
        assert_eq!(kept[0], "seventeen", "the longest are kept: {kept:?}");
    }

    /// However long the question, looking up its words takes no longer than
    /// two searches do. Each may still fill its list.
    #[test]
    fn the_words_of_a_question_share_what_is_looked_through() {
        let caps = |text: &str| -> Vec<i64> {
            word_legs(text)
                .iter()
                .filter(|leg| leg.phase() == LegPhase::Closest)
                .filter_map(|leg| leg.candidate_cap())
                .collect()
        };
        assert_eq!(caps("who is Falcon"), [LEXICAL_CANDIDATE_CAP]);
        assert_eq!(caps("falcon logistics"), [4_000; 2]);
        assert_eq!(caps("which customer uses Zebra scanners"), [2_000; 4]);
        assert_eq!(
            caps("one three fourteen seventeen a1 b2 c3 d4 e5 f6 g7 h8"),
            [1_000; MAX_WORD_LEGS]
        );
        assert!(word_candidate_cap(1_000) >= LEG_CEILING);
        assert_eq!(word_candidate_cap(0), LEXICAL_CANDIDATE_CAP);
    }

    /// Every word is looked up as it is, and one that may be a typo as what it
    /// may be a typo of as well.
    #[test]
    fn each_word_gets_the_legs_that_can_find_it() {
        let ids = |text: &str| -> Vec<&'static str> {
            word_legs(text).iter().map(|leg| leg.id()).collect()
        };
        // Three letters or a number are not taken for a typo.
        assert_eq!(
            ids("Falcn visit BH-204 hub"),
            [
                "R4.word1", "R4.word2", "R4.word3", "R4.word4", "R5.word1", "R5.word2"
            ]
        );
        // One word left of several is still worth a look.
        assert_eq!(ids("who is Falcon"), ["R4.word1", "R5.word1"]);
        // One word alone was looked for already, and may still be a typo.
        assert_eq!(ids("Falcn"), ["R5.word1"]);
        assert!(ids("90017").is_empty());
        assert!(ids("what is the").is_empty());
        let numbers: Vec<Option<&str>> = word_legs("Falcn visit")
            .iter()
            .map(|leg| leg.second_try_for())
            .collect();
        assert_eq!(
            numbers,
            [None, None, Some("R4.word1"), Some("R4.word2")],
            "a word is only a typo when its own leg finds nothing"
        );
    }

    /// The title index answers `%>`, and the score is how alike the words are.
    #[test]
    fn a_misspelt_word_is_compared_with_titles_through_the_index() {
        let leg = |word: &str| MisspeltWordLeg {
            number: 0,
            normalized_word: word.into(),
        };
        let sql = sql_of(&leg("falcn"));
        assert!(sql.contains("t.title_norm %> "), "{sql}");
        assert!(sql.contains("strict_word_similarity("), "{sql}");
        assert!(!sql.contains("body"), "{sql}");
        assert_eq!(leg("falcn").candidate_cap(), Some(FUZZY_CANDIDATE_CAP));
    }

    /// Every slip of one letter, whatever somebody types, and no more text than
    /// a long word needs. What it finds is tested against a database
    /// (`tests/legs_execute.rs`).
    #[test]
    fn near_misses_are_written_out_for_short_words_only() {
        assert_eq!(
            near_misses("abc"),
            r"\m(?:abc|\wabcs?\M|\w?bcs?\M|bacs?\M|a\wbcs?\M|a\w?cs?\M|acbs?\M|ab\wcs?\M|ab\w?s?\M|abc\ws?\M)"
        );
        // A plural is written out as the word it is one of, and still finds
        // what begins with it whole.
        let singular = near_misses("custmer");
        let slips = singular
            .strip_prefix(r"\m(?:custmer")
            .expect("the word first");
        assert_eq!(near_misses("custmers"), format!(r"\m(?:custmers{slips}"));
        assert_eq!(
            near_misses("internationalisation"),
            r"\m(?:internationalisation)"
        );
        for typed in ["o'(b.*", r"a\\m[b", "x{9}|y?"] {
            let pattern = near_misses(typed);
            for sign in ["(b", ".*", "[", "{", "}", "|y", "'"] {
                assert!(!pattern.contains(sign), "{typed:?} gives {pattern}");
            }
        }
        let arabic = near_misses("المقاولت");
        assert!(
            arabic.starts_with(r"\m(?:وال|بال|كال|فال|ال|لل)?(?:مقاولت|"),
            "{arabic}"
        );
    }

    #[test]
    fn leg_ids_are_unique() {
        let legs = all_legs();
        let mut ids: Vec<&str> = legs.iter().map(|l| l.id()).collect();
        ids.sort_unstable();
        let before = ids.len();
        ids.dedup();
        assert_eq!(before, ids.len(), "duplicate leg id: {ids:?}");
    }

    /// The prefix leg asks for the beginning of a title with the operator for
    /// it and not with a pattern: a query containing `%` would otherwise be a
    /// leading-wildcard scan of the whole table, which any user can start by
    /// typing a percent sign.
    #[test]
    fn the_prefix_leg_takes_the_query_for_no_pattern() {
        let leg = PrefixLeg {
            normalized_query: "50%".into(),
        };
        let sql = sql_of(&leg);
        assert!(
            sql.ends_with(" WHERE t.corpus = 'record' AND t.title_norm ^@ $1"),
            "{sql}"
        );
        assert!(
            !sql.contains("50%"),
            "the query value must be BOUND, never inlined: {sql}"
        );
        assert_eq!(leg.candidate_cap(), Some(LEG_CEILING));
    }

    /// Fuzzy matching runs on titles only. Trigram similarity over a long body
    /// is slow and meaningless — every long text is somewhat similar to every
    /// query — so this would turn a typo corrector into a random-result
    /// generator.
    /// AA6-T1: the fuzzy leg filters with the indexed `%` operator, and a
    /// deferred one waits for a statement of its own.
    #[test]
    fn the_fuzzy_leg_uses_the_trigram_index_and_can_wait() {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        FuzzyLeg::default().push_candidates(&mut qb);
        let sql = qb.into_sql();
        assert!(sql.contains("s.title_norm % "), "{sql}");
        // AA2-T1: the matches are capped before they are scored.
        assert!(sql.contains(" LIMIT "), "{sql}");
        assert!(sql.contains(") t WHERE similarity(t.title_norm"), "{sql}");
        // The visibility filter appended after the leg reads these off `t`
        // (release-check 50813927033: "column t.organization_ref does not
        // exist").
        assert!(sql.contains("s.organization_ref"), "{sql}");
        assert_eq!(FuzzyLeg::default().phase(), LegPhase::Immediate);
        let deferred = FuzzyLeg {
            deferred: true,
            ..FuzzyLeg::default()
        };
        assert_eq!(deferred.phase(), LegPhase::Spelling);
    }

    #[test]
    fn the_fuzzy_leg_never_touches_the_body() {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        FuzzyLeg {
            normalized_query: "acme".into(),
            ..FuzzyLeg::default()
        }
        .push_candidates(&mut qb);
        let sql = qb.into_sql();
        assert!(sql.contains("title_norm"), "{sql}");
        assert!(!sql.contains("body_indexed"), "{sql}");
        assert!(!sql.contains("body_display"), "{sql}");
    }

    /// The lexical leg bounds its score into `[0,1)` with normalization flag
    /// 32. An unbounded raw `ts_rank_cd` would let a long document dominate
    /// RRF fusion for reasons unrelated to relevance.
    #[test]
    fn the_lexical_leg_normalizes_its_rank() {
        let sql = sql_of(&LexicalLeg::all_words("acme"));
        assert!(sql.contains("ts_rank_cd"), "{sql}");
        assert!(
            sql.contains(", 32)"),
            "rank must be normalized so scores are commensurable: {sql}"
        );
        assert!(
            sql.contains("'attome_search'"),
            "must use the platform's own configuration, not the default: {sql}"
        );
    }

    /// No leg inlines a query value. Every one goes through `push_bind` —
    /// guidelines §4: bind every runtime value, never interpolate request data
    /// into SQL.
    #[test]
    fn no_leg_inlines_a_query_value() {
        let marker = "'; DROP TABLE search_index; --";
        for leg in [
            Box::new(ExactKeyLeg {
                normalized_query: marker.into(),
            }) as Box<dyn SqlLeg>,
            Box::new(PrefixLeg {
                normalized_query: marker.into(),
            }),
            Box::new(LexicalLeg::all_words(marker)),
            Box::new(LexicalLeg::in_order(marker)),
            Box::new(WordLeg {
                number: 0,
                of: 1,
                stemmed_word: marker.into(),
            }),
            Box::new(MisspeltWordLeg {
                number: 0,
                normalized_word: marker.into(),
            }),
            Box::new(FuzzyLeg {
                normalized_query: marker.into(),
                ..FuzzyLeg::default()
            }),
        ] {
            let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
            leg.push_candidates(&mut qb);
            if let Some(also) = leg.also() {
                also.push_candidates(&mut qb);
            }
            let sql = qb.into_sql();
            assert!(
                !sql.contains("DROP TABLE"),
                "{} inlined a query value: {sql}",
                leg.id()
            );
        }
    }

    /// The fragment lands inside each leg's own `WHERE`, not after a clause the
    /// leg happened to close — which is what `push_leg`'s fixed ordering
    /// guarantees and what a leg assembling its own statement could get wrong.
    #[test]
    fn the_fragment_lands_inside_each_legs_where_clause() {
        let c = ctx();
        let map = access_map();
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);

        for leg in all_legs() {
            let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
            push_leg(
                &mut qb,
                leg.as_ref(),
                &vis,
                "t.entity_logicalname",
                "t.record_id",
            );
            let sql = qb.into_sql();
            let where_pos = sql.find(" WHERE ").expect("each leg has a WHERE");
            let fragment = sql
                .find(" AND (t.entity_logicalname, t.record_id) IN (")
                .expect("fragment present");
            assert!(
                where_pos < fragment,
                "{}: the fragment must extend the leg's WHERE: {sql}",
                leg.id()
            );
        }
    }
}
