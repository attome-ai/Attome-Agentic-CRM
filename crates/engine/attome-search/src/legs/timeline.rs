//! Finding a record by what is written about it: its notes, its emails, calls
//! and messages, its tasks ([`crate::corpus::timeline`]).
//!
//! These legs look in the items and list the records the items are about. They
//! run in a statement of their own, after the one that looks in the records
//! themselves: one that takes too long then costs its own matches and not
//! those of the records.
//!
//! **An item somebody may not open finds nothing for them**, whether or not
//! they may open its record. The record is checked by whoever pushes the leg,
//! as for any other ([`push_leg`](super::push_leg)). The item is checked here,
//! by [`TimelineAccess`], and a leg cannot be made without one.

use std::collections::{HashMap, HashSet};

use attome_security::FastTierColumns;
use attome_security::visibility::PolymorphicVisibility;
use attome_server::security::{AccessLevel, SecurityContext};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

use super::stage1::{
    LEXICAL_CANDIDATE_CAP, MAX_WORD_LEGS, push_lexical_tsquery, word_candidate_cap, words_apart,
};
use super::{Among, LegPhase, SqlLeg};
use crate::corpus::timeline::TIMELINE_KINDS;
use crate::router::Route;
use crate::routes::QueryForms;

/// What the ids of these legs end in. The part before it is the id of the leg
/// that looks for the same in the records themselves.
const SUFFIX: &str = ".timeline";

/// How much a place among the records found by an item counts. Below 1: a
/// record that says something itself is a better answer than one somebody
/// wrote it about.
pub const TIMELINE_WEIGHT: f64 = 0.8;

const WORD_IDS: [&str; MAX_WORD_LEGS] = [
    "R4.word1.timeline",
    "R4.word2.timeline",
    "R4.word3.timeline",
    "R4.word4.timeline",
    "R4.word5.timeline",
    "R4.word6.timeline",
    "R4.word7.timeline",
    "R4.word8.timeline",
];

/// Whether the leg of this id looks in timelines.
pub fn in_timeline(leg: &str) -> bool {
    leg.ends_with(SUFFIX)
}

/// What a leg looks for, wherever it looks: the id without the part that says
/// it looks in timelines.
pub fn looked_for(leg: &str) -> &str {
    leg.strip_suffix(SUFFIX).unwrap_or(leg)
}

/// Which items of the timelines one caller may open, as part of a statement.
pub struct TimelineAccess<'a> {
    kinds: Vec<String>,
    visibility: PolymorphicVisibility<'a>,
}

impl std::fmt::Debug for TimelineAccess<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TimelineAccess")
            .field("kinds", &self.kinds)
            .finish_non_exhaustive()
    }
}

impl<'a> TimelineAccess<'a> {
    /// `access_by_entity` is everything the caller may read, the items
    /// included. A kind that is not `among` what is searched is left out.
    ///
    /// So is one the caller reads on a condition (D-369): the index does not
    /// hold the fields a condition is about.
    pub fn new(
        ctx: &'a SecurityContext,
        access_by_entity: &HashMap<String, (Uuid, AccessLevel)>,
        default_share_entities: &HashSet<Uuid>,
        among: &Among,
    ) -> Self {
        let kinds: Vec<String> = TIMELINE_KINDS
            .into_iter()
            .filter(|kind| among.has(kind))
            .filter(|kind| {
                ctx.is_admin
                    || (access_by_entity.contains_key(*kind)
                        && !ctx.condition_grants.contains_key(&format!("{kind}.read")))
            })
            .map(str::to_owned)
            .collect();
        let of_kinds: HashMap<String, (Uuid, AccessLevel)> = access_by_entity
            .iter()
            .filter(|(entity, _)| kinds.contains(entity))
            .map(|(entity, access)| (entity.clone(), *access))
            .collect();
        Self {
            kinds,
            visibility: PolymorphicVisibility::new(
                ctx,
                &of_kinds,
                default_share_entities,
                Some(FastTierColumns {
                    organization_ref: "c.source_organization",
                }),
            ),
        }
    }

    /// Whether the caller may open no kind of item at all.
    pub fn is_empty(&self) -> bool {
        self.kinds.is_empty()
    }

    /// Pushes ` AND ...`: that the passage `c` of `record_chunk` is from an
    /// item the caller may open, and has none of the words `without` (each in
    /// index form). For the passages of a few records.
    pub fn push(&self, qb: &mut QueryBuilder<'_, Postgres>, without: &[String]) {
        self.push_asked_for(qb, without);
        self.visibility.push(qb, "c.source_entity", "c.source_id");
    }

    /// [`push`](Self::push) for a statement that looks in every passage there
    /// is, and so must not check them one by one
    /// ([`PolymorphicVisibility::parts`]).
    fn push_for_all(&self, qb: &mut QueryBuilder<'_, Postgres>, without: &[String]) {
        self.push_asked_for(qb, without);
        self.visibility
            .push_any_part(qb, "c.source_entity", "c.source_id");
    }

    /// Of the kinds to look in, and without an excluded word.
    fn push_asked_for(&self, qb: &mut QueryBuilder<'_, Postgres>, without: &[String]) {
        qb.push(" AND c.source_entity = ANY(");
        qb.push_bind(self.kinds.clone());
        qb.push("::text[])");
        for excluded in without {
            qb.push(" AND NOT c.tsv @@ phraseto_tsquery('attome_search', ");
            qb.push_bind(excluded.clone());
            qb.push(")");
        }
    }
}

/// What a [`TimelineLeg`] looks for, in index form.
#[derive(Debug, Clone, PartialEq, Eq)]
enum LookFor {
    /// Every word of the query, in one item.
    AllWords(String),
    /// Every word, together and in this order.
    InOrder(String),
    /// One of the other names of what the query names.
    OtherNames(Vec<String>),
    /// One word of the query, by its number.
    Word {
        number: usize,
        /// How many of them are looked for.
        of: usize,
        word: String,
    },
}

/// Records found by an item of their timeline. Of the items that match, the
/// best one gives the record its place.
pub struct TimelineLeg<'a> {
    access: &'a TimelineAccess<'a>,
    look_for: LookFor,
    without: Vec<String>,
}

impl std::fmt::Debug for TimelineLeg<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TimelineLeg").finish_non_exhaustive()
    }
}

/// The legs that look in timelines for a query, as [`crate::routes::legs_for`]
/// has those that look in the records: for the query itself, then for each of
/// its words. An item with one of the `excluded` words is passed over.
///
/// None looks for keys, for the beginning of a title or for a misspelt word:
/// an item has no title anybody would look it up by.
pub fn timeline_legs<'a>(
    route: &Route,
    query: &QueryForms<'_>,
    excluded: &[String],
    access: &'a TimelineAccess<'a>,
) -> Vec<Box<dyn SqlLeg + 'a>> {
    if access.is_empty() {
        return Vec::new();
    }
    let mut look_for = Vec::new();
    if matches!(route, Route::Phrase | Route::Exact) {
        look_for.push(LookFor::InOrder(query.stemmed.to_owned()));
    } else {
        look_for.push(LookFor::AllWords(query.stemmed.to_owned()));
        if !query.synonyms.is_empty() {
            look_for.push(LookFor::OtherNames(query.synonyms.to_vec()));
        }
        let words = words_apart(query.text);
        let of = words.len();
        look_for.extend(
            words
                .into_iter()
                .enumerate()
                .map(|(number, word)| LookFor::Word {
                    number,
                    of,
                    word: word.stemmed,
                }),
        );
    }
    look_for
        .into_iter()
        .map(|look_for| -> Box<dyn SqlLeg + 'a> {
            Box::new(TimelineLeg {
                access,
                look_for,
                without: excluded.to_vec(),
            })
        })
        .collect()
}

impl SqlLeg for TimelineLeg<'_> {
    fn id(&self) -> &'static str {
        match self.look_for {
            LookFor::AllWords(_) | LookFor::InOrder(_) => "R3.lexical.timeline",
            LookFor::OtherNames(_) => "R3.synonym.timeline",
            LookFor::Word { number, .. } => WORD_IDS[number],
        }
    }
    fn phase(&self) -> LegPhase {
        match self.look_for {
            LookFor::Word { .. } => LegPhase::Closest,
            _ => LegPhase::Immediate,
        }
    }
    fn candidate_cap(&self) -> Option<i64> {
        Some(match self.look_for {
            LookFor::Word { of, .. } => word_candidate_cap(of),
            _ => LEXICAL_CANDIDATE_CAP,
        })
    }
    fn weight(&self) -> f64 {
        TIMELINE_WEIGHT
    }
    fn lists_items(&self) -> bool {
        true
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        // Ranked as the same query is among the records themselves.
        qb.push("SELECT t.record_id, t.entity_logicalname, ");
        qb.push(match self.look_for {
            LookFor::AllWords(_) | LookFor::InOrder(_) => "ts_rank_cd(c.tsv, q.query, 32)::real",
            LookFor::OtherNames(_) => "(ts_rank_cd(c.tsv, q.query, 32) * 0.8)::real",
            LookFor::Word { .. } => "ts_rank(c.tsv, q.query, 1)::real",
        });
        qb.push(
            " AS score FROM record_chunk c \
               JOIN search_index t ON t.corpus = 'record' \
                AND t.entity_logicalname = c.entity_logicalname AND t.record_id = c.record_id, ",
        );
        match &self.look_for {
            LookFor::AllWords(words) | LookFor::Word { word: words, .. } => {
                push_lexical_tsquery(qb, words);
            }
            LookFor::InOrder(words) => {
                qb.push("phraseto_tsquery('attome_search', ");
                qb.push_bind(words.clone());
                qb.push(") AS q(query)");
            }
            LookFor::OtherNames(names) => super::stage1::push_any_of_tsquery(qb, names),
        }
        qb.push(" WHERE c.tsv @@ q.query");
        self.access.push_for_all(qb, &self.without);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::legs::fuse::build_phase;
    use crate::legs::stage1::word_legs;
    use crate::legs::{census, push_leg};
    use crate::router::Audience;

    fn ctx() -> SecurityContext {
        let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
        built.accessible_org_ids = vec![Uuid::now_v7()];
        built.team_ids = vec![Uuid::now_v7()];
        built.role_ids = None;
        built
    }

    fn may_read(entities: &[&str]) -> HashMap<String, (Uuid, AccessLevel)> {
        entities
            .iter()
            .map(|entity| ((*entity).to_owned(), (Uuid::now_v7(), AccessLevel::Team)))
            .collect()
    }

    /// What a caller who may read `entities` finds things by.
    fn access<'a>(ctx: &'a SecurityContext, entities: &[&str]) -> TimelineAccess<'a> {
        TimelineAccess::new(
            ctx,
            &may_read(entities),
            &HashSet::new(),
            &Among::AllBut(vec![]),
        )
    }

    fn legs<'a>(query: &str, access: &'a TimelineAccess<'a>) -> Vec<Box<dyn SqlLeg + 'a>> {
        timeline_legs(
            &crate::router::route(query, Audience::Human),
            &QueryForms {
                text: query,
                normalized: &crate::normalize_ar(query),
                stemmed: &crate::project::index_text(query),
                synonyms: &["depot".to_owned()],
                phone: None,
            },
            &["pump".to_owned()],
            access,
        )
    }

    fn sql_of(leg: &dyn SqlLeg, visibility: &PolymorphicVisibility<'_>) -> String {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        push_leg(
            &mut qb,
            leg,
            visibility,
            "t.entity_logicalname",
            "t.record_id",
        );
        qb.into_sql()
    }

    /// The one that matters: every select of every leg asks both whether the
    /// caller may open the item and whether they may open the record.
    #[test]
    fn both_the_item_and_its_record_are_checked() {
        let c = ctx();
        let records = may_read(&["account"]);
        let of_records = PolymorphicVisibility::new(&c, &records, &HashSet::new(), None);
        let access = access(&c, &["note"]);
        let legs = legs("refrigerated warehouse roof", &access);
        let refs: Vec<&dyn SqlLeg> = legs.iter().map(|leg| leg.as_ref()).collect();
        assert_eq!(refs.len(), 5);
        census(&refs, &of_records, "t.entity_logicalname", "t.record_id")
            .expect("a leg over timelines checks the record like any other");

        // Some records are open to this one without a share: two selects.
        let mut mixed = records.clone();
        mixed.insert("lead".to_owned(), (Uuid::now_v7(), AccessLevel::Global));
        let of_mixed = PolymorphicVisibility::new(&c, &mixed, &HashSet::new(), None);
        for (records, selects) in [(&of_records, 1), (&of_mixed, 2)] {
            for leg in &refs {
                let sql = sql_of(*leg, records);
                let times = |part: &str| sql.matches(part).count();
                assert_eq!(times("FROM record_chunk c"), selects, "{}: {sql}", leg.id());
                for check in [
                    " AND c.source_entity = ANY(",
                    " AND (c.source_entity, c.source_id) IN ( SELECT ",
                    // Nobody keeps the caller from the item, nor from its
                    // record.
                    " WHERE s.record_id = c.source_id AND ",
                    " WHERE s.record_id = t.record_id AND ",
                ] {
                    assert_eq!(times(check), selects, "{}: {sql}", leg.id());
                }
                assert_eq!(
                    times(" AND (t.entity_logicalname, t.record_id) IN ( SELECT "),
                    1,
                    "{}: {sql}",
                    leg.id()
                );
                assert_eq!(
                    times(" AND ( t.entity_logicalname = ANY("),
                    selects - 1,
                    "{}: {sql}",
                    leg.id()
                );
            }
        }
    }

    /// Only the kinds a caller may open, that their search may answer with, and
    /// that no condition hides some of. With none left, nothing is looked at.
    #[test]
    fn a_kind_the_caller_may_not_open_is_not_looked_in() {
        let mut c = ctx();
        let may = may_read(&["account", "note", "activity", "follow"]);
        let kinds = |c: &SecurityContext, among: &Among| -> Vec<String> {
            TimelineAccess::new(c, &may, &HashSet::new(), among).kinds
        };
        let everything = Among::AllBut(vec![]);
        let only = |entities: &[&str]| {
            Among::Only(entities.iter().map(|entity| (*entity).to_owned()).collect())
        };
        assert_eq!(kinds(&c, &everything), ["note", "activity"]);
        assert_eq!(kinds(&c, &only(&["account", "note"])), ["note"]);
        assert!(kinds(&c, &only(&["account"])).is_empty());
        assert_eq!(kinds(&c, &Among::AllBut(vec!["note".into()])), ["activity"]);

        c.condition_grants =
            std::iter::once(("note.read".to_owned(), Default::default())).collect();
        assert_eq!(
            kinds(&c, &everything),
            ["activity"],
            "some notes are hidden"
        );
        c.is_admin = true;
        assert_eq!(kinds(&c, &everything), TIMELINE_KINDS);

        let c = ctx();
        let access = access(&c, &["account"]);
        assert!(access.is_empty());
        assert!(legs("roof repair", &access).is_empty());
    }

    /// Each looks for what a leg over the records looks for, and says so: the
    /// second word of a query is the second word of both.
    #[test]
    fn a_timeline_is_searched_for_the_same_words_as_a_record() {
        let c = ctx();
        let access = access(&c, &["note"]);
        let ids = |query: &str| -> Vec<&'static str> {
            legs(query, &access).iter().map(|leg| leg.id()).collect()
        };
        let query = "which customer has a roof leak";
        // And looks through as much of it.
        let words = |legs: Vec<Box<dyn SqlLeg + '_>>| -> Vec<(&'static str, Option<i64>)> {
            legs.iter()
                .filter(|leg| leg.phase() == LegPhase::Closest)
                .map(|leg| (looked_for(leg.id()), leg.candidate_cap()))
                .collect()
        };
        assert_eq!(words(legs(query, &access)).len(), 3);
        assert_eq!(words(legs(query, &access)), words(word_legs(query)));
        assert_eq!(ids("\"roof leak\""), ["R3.lexical.timeline"]);
        assert_eq!(ids("CR-90017-3"), ["R3.lexical.timeline"]);
        assert!(ids(query).into_iter().all(in_timeline));
        assert!(!in_timeline("R3.lexical"));
        assert_eq!(looked_for("R5.fuzzy"), "R5.fuzzy");
    }

    /// A record with ten notes about a roof is found once, by the best of them,
    /// and nothing typed becomes part of the statement.
    #[test]
    fn a_record_is_found_once_by_its_best_item() {
        let c = ctx();
        let access = access(&c, &["note"]);
        let records = may_read(&["account"]);
        let of_records = PolymorphicVisibility::new(&c, &records, &HashSet::new(), None);
        let legs = legs("roof'; DROP TABLE x; --", &access);
        let refs: Vec<&dyn SqlLeg> = legs.iter().map(|leg| leg.as_ref()).collect();
        let sql = build_phase(
            &refs,
            LegPhase::Immediate,
            &of_records,
            "t.entity_logicalname",
            "t.record_id",
            50,
        )
        .expect("two legs look for the query itself")
        .into_sql();
        assert_eq!(sql.matches("max(score) AS score").count(), 2, "{sql}");
        assert_eq!(
            sql.matches(") AS capped GROUP BY record_id, entity_logicalname ORDER BY score DESC")
                .count(),
            2,
            "{sql}"
        );
        assert_eq!(sql.matches("AND NOT c.tsv @@").count(), 2, "{sql}");
        assert!(!sql.contains("DROP TABLE"), "{sql}");
        let depth = sql.chars().fold(0i32, |depth, ch| match ch {
            '(' => depth + 1,
            ')' => depth - 1,
            _ => depth,
        });
        assert_eq!(depth, 0, "{sql}");
    }
}
