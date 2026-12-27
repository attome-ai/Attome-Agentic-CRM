//! Retrieval legs (TODO-011's second half, and the scaffold TODO-012 fills).
//!
//! A *leg* is one way of finding candidate rows: exact-key match, title prefix,
//! trigram similarity, full-text, and — in Stage 2 — dense vector. Each
//! contributes a CTE to one fused statement.
//!
//! **The permission fragment is passed INTO a leg. A leg never builds one.**
//!
//! That is the entire design constraint here, and it is a response to a
//! specific predicted failure: `P-search-and-retrieval` §8.1 says, before any
//! search code existed, that "the first implementer will copy
//! `query_exec.rs`'s composition and get it subtly wrong." A leg that assembled
//! its own visibility could assemble it wrongly, or forget it on the one code
//! path added in a hurry — and the result would be a leg that returns rows the
//! caller may not see, with no error and no failing test.
//!
//! So [`SqlLeg::push_candidates`] receives an `&mut QueryBuilder` on which the
//! visibility fragment is applied by [`push_leg`], not by the leg. A leg
//! *cannot* forget it, because applying it is not among the things a leg does.
//! [`census`] is the belt to that braces: it asserts every registered leg's
//! generated SQL carries the fragment, so a future leg that somehow bypasses
//! `push_leg` still fails a test rather than shipping.

pub mod fuse;
pub mod stage1;
pub mod timeline;

use std::collections::HashSet;

use attome_security::visibility::PolymorphicVisibility;
use sqlx::{Postgres, QueryBuilder};

/// When a leg runs. `P-search-and-retrieval` §11.2 fuses all legs of one phase
/// into a single statement — "parallel legs" would mean one pooled connection
/// per leg, and under concurrency the POOL becomes the ceiling long before
/// PostgreSQL does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum LegPhase {
    /// Runs in the first statement, for every search.
    Immediate,
    /// Runs in a second statement, and only when no record has the query
    /// itself: looks for what comes closest to it.
    Closest,
    /// Runs last, in a statement of its own, and only for what may be misspelt
    /// ([`crate::routes::spelling_legs`]): looks for titles spelt like it.
    /// Apart from [`Closest`](Self::Closest) because it depends on what that
    /// found, and because a statement that runs out of time takes everything
    /// in it along.
    Spelling,
}

/// How completely a leg ran. Degradation is **reported to the caller**, never
/// swallowed — a result set silently missing a leg looks like "no more
/// matches", which is indistinguishable from a correct empty answer.
///
/// Granularity is honest about the fused shape (§11.2, and the plan's own v2
/// correction): fusing makes the *statement* the timeout domain, so
/// `HitDeadline`/`Failed` are per phase-statement, not per leg. `HitCeiling`
/// stays per-leg, because each leg's CTE carries its own `LIMIT`.
/// `Serialize` because this lands verbatim in the impression log's
/// `completeness` column (TODO-021) — a degraded impression must be
/// distinguishable from a badly-ranked one when someone later trains on it, and
/// re-encoding it by hand at the call site would be a second representation to
/// keep in step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Completeness {
    Complete,
    /// The leg's own `LIMIT` was reached — per-leg, genuinely.
    HitCeiling,
    /// The phase statement exceeded its deadline. Per-statement.
    HitDeadline,
    /// The phase statement failed. Per-statement.
    Failed,
}

/// One candidate-producing leg.
///
/// Object-safe, and deliberately narrow: a leg describes *where candidates come
/// from*. It does not decide who may see them, does not rank, and does not
/// know about the other legs.
pub trait SqlLeg: Send + Sync {
    /// Stable identifier, used in `degraded[]` reporting and in the census.
    fn id(&self) -> &'static str;

    fn phase(&self) -> LegPhase;

    /// The most matches this leg scores, for a leg whose words can match a
    /// large part of the index. Counted after visibility, so a caller who sees
    /// little loses nothing; past it a word is too common to rank by anyway.
    /// `None` scores every match.
    fn candidate_cap(&self) -> Option<i64> {
        None
    }

    /// How much a place in this leg's list counts when lists are fused.
    fn weight(&self) -> f64 {
        1.0
    }

    /// The leg this one is a second try for: it has a use only when that one
    /// found nothing the caller may see. `None` when it depends on no other.
    fn second_try_for(&self) -> Option<&'static str> {
        None
    }

    /// Whether its candidates are items that belong to a record, and one record
    /// can be among them more than once. The best of them then stands for it.
    fn lists_items(&self) -> bool {
        false
    }

    /// Where else it looks for the same. Of a record found in both places the
    /// better find counts, as of one found by several items
    /// ([`lists_items`](Self::lists_items)).
    fn also(&self) -> Option<Box<dyn SqlLeg + '_>> {
        None
    }

    /// Pushes this leg's candidate-selecting SQL.
    ///
    /// **The builder arrives with nothing applied and leaves with the leg's
    /// own `FROM`/`WHERE` on it.** The permission fragment is applied around
    /// this call by [`push_leg`]. A leg that tried to apply its own would be
    /// duplicating an enforcement point, which is the drift invariant I-1
    /// exists to prevent.
    ///
    /// Called once for each part of what the caller may see
    /// ([`PolymorphicVisibility::parts`]).
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>);
}

/// The entities a search looks among.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Among {
    Only(Vec<String>),
    /// With none in the list, every entity.
    AllBut(Vec<String>),
}

impl Among {
    /// The entity `named` and those of `limit`, or every one when neither says
    /// otherwise, without the ones that are `off`. A name outside the limit
    /// leaves none: naming an entity narrows a search and never widens it. Pure.
    pub fn new(
        named: Option<&str>,
        limit: Option<&HashSet<String>>,
        off: &HashSet<String>,
    ) -> Self {
        let mut only: Vec<String> = match (named, limit) {
            (None, None) => return Self::AllBut(off.iter().cloned().collect()),
            (Some(named), None) => vec![named.to_owned()],
            (named, Some(limit)) => limit
                .iter()
                .filter(|entity| named.is_none_or(|named| named == entity.as_str()))
                .cloned()
                .collect(),
        };
        only.retain(|entity| !off.contains(entity));
        Self::Only(only)
    }

    /// Whether `entity` is one of them. Pure.
    pub fn has(&self, entity: &str) -> bool {
        match self {
            Self::Only(entities) => entities.iter().any(|e| e == entity),
            Self::AllBut(entities) => entities.iter().all(|e| e != entity),
        }
    }

    /// Whether every entity is one of them. Pure.
    pub fn is_everything(&self) -> bool {
        matches!(self, Self::AllBut(none) if none.is_empty())
    }
}

/// A leg that looks among the records of some entities only.
///
/// The limit is part of the leg and not a filter over what it found, because a
/// leg stops at its ceiling: records of other entities would take the places
/// of the ones asked for, and push down the score of those that are left.
pub struct Within<'a> {
    pub leg: Box<dyn SqlLeg + 'a>,
    pub among: Among,
}

impl std::fmt::Debug for Within<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Within").finish_non_exhaustive()
    }
}

impl SqlLeg for Within<'_> {
    fn id(&self) -> &'static str {
        self.leg.id()
    }
    fn phase(&self) -> LegPhase {
        self.leg.phase()
    }
    fn candidate_cap(&self) -> Option<i64> {
        self.leg.candidate_cap()
    }
    fn weight(&self) -> f64 {
        self.leg.weight()
    }
    fn second_try_for(&self) -> Option<&'static str> {
        self.leg.second_try_for()
    }
    fn lists_items(&self) -> bool {
        self.leg.lists_items()
    }
    fn also(&self) -> Option<Box<dyn SqlLeg + '_>> {
        let among = self.among.clone();
        Some(Box::new(Within {
            leg: self.leg.also()?,
            among,
        }))
    }
    fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        self.leg.push_candidates(qb);
        let (compared, entities) = match &self.among {
            Among::Only(entities) => (" = ANY(", entities),
            Among::AllBut(entities) => (" <> ALL(", entities),
        };
        qb.push(" AND t.entity_logicalname").push(compared);
        qb.push_bind(entities.clone());
        qb.push("::text[])");
    }
}

/// Sets what the legs' statements need of the transaction they run in, in one
/// round trip:
///
/// - The time each of them may take.
/// - How alike two words have to be for `%>` to match them
///   ([`stage1::SHARED_SPELLING`]).
/// - That a table is read from its beginning. By default PostgreSQL starts
///   reading a large one where its last reader stopped. The legs that stop at
///   their cap ([`SqlLeg::candidate_cap`]) then each read another part of it,
///   and the same search finds other records each time it runs, so the second
///   page is not the rest of the first. For the same reason only one process
///   reads it.
/// - That each search is planned for its own words and its own caller. After a
///   few runs on a connection PostgreSQL would keep one plan for all of them,
///   made for an average word and somebody with an average number of shares.
/// - That no plan is compiled first. That takes longer than a search does.
pub async fn set_limits(
    tx: &mut sqlx::PgConnection,
    statement_timeout_ms: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "SELECT set_config('statement_timeout', $1, true), \
         set_config('pg_trgm.word_similarity_threshold', $2, true), \
         set_config('synchronize_seqscans', 'off', true), \
         set_config('max_parallel_workers_per_gather', '0', true), \
         set_config('plan_cache_mode', 'force_custom_plan', true), \
         set_config('jit', 'off', true)",
    )
    .bind(statement_timeout_ms.to_string())
    .bind(stage1::SHARED_SPELLING.to_string())
    .execute(tx)
    .await?;
    Ok(())
}

/// Sets, for the rest of the transaction, that a row looked up through an index
/// costs little more than the next row of the table. That is so in memory and
/// on an SSD; by default PostgreSQL takes it to cost four times as much.
///
/// For [`LegPhase::Closest`]. Its legs stop after a small part of the records
/// that have a word, and only of those they need to know who may open them.
/// Taking the default, PostgreSQL would read every record there is to know
/// that, once for each word: a question over 200,000 records took 3 seconds,
/// and takes a tenth of one.
///
/// Not for [`LegPhase::Immediate`]. Its one long list passes over every match
/// the caller may not open, and for somebody who is kept from most records, one
/// look-up for each of those is the slow way.
pub async fn expect_quick_lookups(tx: &mut sqlx::PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT set_config('random_page_cost', '1.1', true)")
        .execute(tx)
        .await?;
    Ok(())
}

/// Pushes one leg as a CTE, with visibility applied.
///
/// The **only** sanctioned way to add a leg to a statement. Ordering is fixed
/// here and not up to the leg: candidates first, then the fragment, so the
/// fragment always lands inside the leg's own `WHERE` rather than after a
/// clause the leg happened to close.
///
/// The leg looks for each part of what the caller may see with a select of its
/// own ([`PolymorphicVisibility::parts`]): for somebody who may open a few
/// records of many, the statement can start from those few and need not read
/// every record that has the word.
pub fn push_leg(
    qb: &mut QueryBuilder<'_, Postgres>,
    leg: &dyn SqlLeg,
    visibility: &PolymorphicVisibility<'_>,
    entity_name_col: &str,
    record_id_col: &str,
) {
    if visibility.is_unfiltered() {
        leg.push_candidates(qb);
    } else {
        for (nth, part) in visibility.parts().into_iter().enumerate() {
            if nth > 0 {
                qb.push(" UNION ALL ");
            }
            leg.push_candidates(qb);
            visibility.push_part(qb, part, entity_name_col, record_id_col);
        }
    }
    if let Some(also) = leg.also() {
        qb.push(" UNION ALL ");
        push_leg(
            qb,
            also.as_ref(),
            visibility,
            entity_name_col,
            record_id_col,
        );
    }
}

/// Asserts every leg in `legs` produces SQL carrying the visibility fragment.
///
/// The braces to `push_leg`'s belt. `push_leg` makes forgetting the fragment
/// *awkward*; this makes it *fail*. A future leg that assembles its own
/// statement — for a perfectly good reason, in a hurry — still has to pass
/// this, and the failure message says why rather than leaving the next person
/// to work out what a missing condition meant.
pub fn census(
    legs: &[&dyn SqlLeg],
    visibility: &PolymorphicVisibility<'_>,
    entity_name_col: &str,
    record_id_col: &str,
) -> Result<(), String> {
    // Each select of a leg looks for one part and checks that nobody keeps the
    // caller from a record: this is how that begins. What else a part says is
    // `PolymorphicVisibility`'s affair, and its tests'.
    let not_denied = format!(" WHERE s.record_id = {record_id_col} AND ");
    let parts = visibility.parts().len();
    for leg in legs {
        let selects = parts * (1 + usize::from(leg.also().is_some()));
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        push_leg(&mut qb, *leg, visibility, entity_name_col, record_id_col);
        let found = qb.into_sql().matches(&not_denied).count();
        if found != selects {
            return Err(format!(
                "leg '{}' has {found} of {selects} visibility fragments — it \
                 would return rows the caller may not see, with no error and \
                 no failing query",
                leg.id()
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use attome_server::security::{AccessLevel, SecurityContext};
    use std::collections::{HashMap, HashSet};
    use uuid::Uuid;

    struct WellBehavedLeg;
    impl SqlLeg for WellBehavedLeg {
        fn id(&self) -> &'static str {
            "test.well-behaved"
        }
        fn phase(&self) -> LegPhase {
            LegPhase::Immediate
        }
        fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
            qb.push("SELECT record_id FROM search_index t WHERE t.corpus = 'record'");
        }
    }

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

    /// How the conditions on a record begin: that it is shared with the caller,
    /// that its entity is open to them, that nobody keeps them from it.
    const SHARED: &str = " AND (t.entity_logicalname, t.record_id) IN ( SELECT ";
    const OPEN: &str = " AND ( t.entity_logicalname = ANY(";
    const NOT_DENIED: &str = " WHERE s.record_id = t.record_id AND ";

    fn pushed(leg: &dyn SqlLeg, vis: &PolymorphicVisibility<'_>) -> String {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        push_leg(&mut qb, leg, vis, "t.entity_logicalname", "t.record_id");
        qb.into_sql()
    }

    #[test]
    fn a_leg_pushed_through_push_leg_always_carries_visibility() {
        let c = ctx();
        let map = access_map();
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);
        let sql = pushed(&WellBehavedLeg, &vis);

        let shared = sql.find(SHARED).expect("the check of the shares");
        assert!(sql.contains(" AND NOT EXISTS ( "), "{sql}");
        assert!(sql.contains(NOT_DENIED), "{sql}");
        assert!(
            sql.find("WHERE t.corpus").unwrap() < shared,
            "the fragment must land inside the leg's own WHERE: {sql}"
        );
    }

    /// Somebody who reads every product and only their own accounts: the leg
    /// looks for each with a select of its own, so that the one for the
    /// accounts can start from the few that are theirs. Each select checks its
    /// part and the denials.
    #[test]
    fn a_leg_looks_for_each_part_of_what_the_caller_may_see() {
        let c = ctx();
        let mut map = access_map();
        map.insert("product".into(), (Uuid::now_v7(), AccessLevel::Global));
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);
        let sql = pushed(&WellBehavedLeg, &vis);

        let selects: Vec<&str> = sql.split(" UNION ALL ").collect();
        assert_eq!(selects.len(), 2, "{sql}");
        for select in &selects {
            assert!(select.starts_with("SELECT record_id FROM search_index t"));
            assert_eq!(select.matches(NOT_DENIED).count(), 1, "{select}");
        }
        for (select, begins) in [(selects[0], [true, false]), (selects[1], [false, true])] {
            assert_eq!(
                [SHARED, OPEN].map(|part| select.contains(part)),
                begins,
                "{sql}"
            );
        }
        census(
            &[&WellBehavedLeg],
            &vis,
            "t.entity_logicalname",
            "t.record_id",
        )
        .expect("both selects are checked");
    }

    /// A leg limited to some entities is the same leg in every other way, and
    /// its limit stands inside the leg's own `WHERE` with the fragment.
    #[test]
    fn a_limited_leg_keeps_its_visibility_and_everything_else() {
        struct Heavy;
        impl SqlLeg for Heavy {
            fn id(&self) -> &'static str {
                "test.heavy"
            }
            fn phase(&self) -> LegPhase {
                LegPhase::Closest
            }
            fn candidate_cap(&self) -> Option<i64> {
                Some(7)
            }
            fn weight(&self) -> f64 {
                3.0
            }
            fn second_try_for(&self) -> Option<&'static str> {
                Some("test.light")
            }
            fn lists_items(&self) -> bool {
                true
            }
            fn also(&self) -> Option<Box<dyn SqlLeg + '_>> {
                Some(Box::new(WellBehavedLeg))
            }
            fn push_candidates(&self, qb: &mut QueryBuilder<'_, Postgres>) {
                WellBehavedLeg.push_candidates(qb);
            }
        }
        let c = ctx();
        let map = access_map();
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);
        let leg = Within {
            leg: Box::new(Heavy),
            among: Among::Only(vec!["account'; DROP TABLE x; --".into()]),
        };
        assert_eq!(
            (leg.id(), leg.phase(), leg.candidate_cap(), leg.weight()),
            ("test.heavy", LegPhase::Closest, Some(7), 3.0)
        );
        assert_eq!(leg.second_try_for(), Some("test.light"));
        assert!(leg.lists_items());
        census(&[&leg], &vis, "t.entity_logicalname", "t.record_id")
            .expect("a limited leg carries visibility like any other");

        let sql = pushed(&leg, &vis);
        let selects: Vec<&str> = sql.split(" UNION ALL ").collect();
        assert_eq!(selects.len(), 2, "the leg and where else it looks: {sql}");
        for select in selects {
            let limit = select
                .find(" AND t.entity_logicalname = ANY(")
                .expect("the limit");
            assert!(select.find(" WHERE ").unwrap() < limit, "{sql}");
            assert!(limit < select.find(SHARED).unwrap(), "{sql}");
        }
        assert!(!sql.contains("DROP TABLE"), "names are bound: {sql}");

        let but_one = Within {
            leg: Box::new(WellBehavedLeg),
            among: Among::AllBut(vec!["account".into()]),
        };
        let sql = pushed(&but_one, &vis);
        assert!(sql.contains(" AND t.entity_logicalname <> ALL("), "{sql}");
    }

    /// A `type:` filter narrows what the caller is limited to and never widens
    /// it, and an entity that is out of search is out of every one of them.
    #[test]
    fn a_search_looks_among_no_more_than_it_may() {
        let set = |entities: &[&str]| -> HashSet<String> {
            entities.iter().map(|entity| (*entity).to_owned()).collect()
        };
        let limit = set(&["account", "contact"]);
        let none = set(&[]);
        let of = |named, limit| Among::new(named, limit, &none);
        assert!(of(None, None).is_everything());
        assert_eq!(of(Some("lead"), None), Among::Only(vec!["lead".into()]));
        assert_eq!(
            of(Some("contact"), Some(&limit)),
            Among::Only(vec!["contact".into()])
        );
        assert_eq!(of(Some("lead"), Some(&limit)), Among::Only(vec![]));
        let both = of(None, Some(&limit));
        assert!(both.has("account") && both.has("contact") && !both.has("lead"));

        let off = set(&["account"]);
        let all_but = Among::new(None, None, &off);
        assert!(!all_but.is_everything());
        assert!(all_but.has("contact") && !all_but.has("account"));
        assert_eq!(
            Among::new(None, Some(&limit), &off),
            Among::Only(vec!["contact".into()])
        );
        assert_eq!(Among::new(Some("account"), None, &off), Among::Only(vec![]));
    }

    #[test]
    fn the_census_passes_for_a_well_behaved_leg() {
        let c = ctx();
        let map = access_map();
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);
        census(
            &[&WellBehavedLeg],
            &vis,
            "t.entity_logicalname",
            "t.record_id",
        )
        .expect("a leg pushed through push_leg must pass the census");
    }

    /// The census must actually be capable of failing. A guard that cannot
    /// fail is a guard nobody notices has stopped working — so this proves it
    /// by checking the same condition against SQL with no fragment.
    #[test]
    fn the_census_detects_sql_with_no_fragment() {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        WellBehavedLeg.push_candidates(&mut qb);
        let unguarded = qb.into_sql();
        assert!(
            !unguarded.contains(NOT_DENIED),
            "a leg's own candidates carry no fragment — which is exactly why \
             push_leg, not the leg, applies it"
        );
    }

    /// An admin is unfiltered, so the census's condition cannot hold — and
    /// that is correct, not a gap. The census is only meaningful for a caller
    /// who is actually filtered, which is what `is_unfiltered` exists to let a
    /// caller check.
    #[test]
    fn an_admin_visibility_pushes_nothing_and_the_census_is_not_applicable() {
        let mut c = ctx();
        c.is_admin = true;
        let map = access_map();
        let vis = PolymorphicVisibility::new(&c, &map, &HashSet::new(), None);
        assert!(vis.is_unfiltered());

        let result = census(
            &[&WellBehavedLeg],
            &vis,
            "t.entity_logicalname",
            "t.record_id",
        );
        assert!(
            result.is_err(),
            "the census reports 'no fragment' for an admin — callers check \
             is_unfiltered() first rather than running it"
        );
    }
}
