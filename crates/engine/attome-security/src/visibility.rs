//! The visibility fragment as a *pushed* thing, not a formatted string
//! (TODO-011).
//!
//! **The problem this replaces.** [`crate::rls::polymorphic_audit_predicate`]
//! takes a `first_placeholder: usize`, returns a `String` full of `$7`, `$8`,
//! `$9`, and hands back a bind struct the caller must then splice into its own
//! parameter vector *in exactly the right order*. It works, it is tested, and
//! `P-search-and-retrieval` §8.1 says of it — before any search code existed —
//! that "the first implementer will copy `query_exec.rs`'s composition and get
//! it subtly wrong."
//!
//! That prediction is worth taking literally. Getting it wrong does not
//! produce a type error or a SQL syntax error. It produces a query where one
//! caller's UUID lands in the slot meant for another's, and the result is a
//! *permission filter that filters by the wrong principal*. Silent, plausible,
//! and wrong in the direction that leaks.
//!
//! **The fix is not a better comment.** [`PolymorphicVisibility::push`] writes
//! straight into a `sqlx::QueryBuilder`, where `push_bind` assigns every
//! placeholder itself. There is no offset to pass, no bind vector to keep in
//! step, and no way to interleave two fragments incorrectly — the arithmetic
//! that could be got wrong no longer exists in the caller.
//!
//! **And the fragment is passed INTO each leg, never built by one.** A leg
//! receives an already-pushed builder. It cannot forget to apply visibility,
//! because applying it is not among the things a leg does.

use attome_server::security::{AccessLevel, SecurityContext};
use sqlx::{Postgres, QueryBuilder};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::rls::FastTierColumns;
use crate::rls_fragment::{push_deny_clause, push_principal_disjunction};

/// Everything needed to filter a set of rows by what one caller may see,
/// resolved once per request.
///
/// Built from the same inputs [`crate::rls::polymorphic_audit_predicate`]
/// takes, and generating the same shape — this is a second *interface* to one
/// enforcement rule, not a second rule. `generated_sql_matches_the_string_api`
/// pins that.
pub struct PolymorphicVisibility<'a> {
    ctx: &'a SecurityContext,
    /// Parallel arrays, in one traversal order. Built here rather than by the
    /// caller so the four can never be assembled from different iterations of
    /// the same map — which would mis-index a permission decision.
    logicalnames: Vec<String>,
    entity_refs: Vec<Uuid>,
    access_levels: Vec<i16>,
    default_shares: Vec<bool>,
    fast_tier: Option<FastTierColumns<'a>>,
}

impl std::fmt::Debug for PolymorphicVisibility<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PolymorphicVisibility")
            .finish_non_exhaustive()
    }
}

impl<'a> PolymorphicVisibility<'a> {
    pub fn new(
        ctx: &'a SecurityContext,
        access_by_entity: &HashMap<String, (Uuid, AccessLevel)>,
        default_share_entities: &HashSet<Uuid>,
        fast_tier: Option<FastTierColumns<'a>>,
    ) -> Self {
        let mut logicalnames = Vec::with_capacity(access_by_entity.len());
        let mut entity_refs = Vec::with_capacity(access_by_entity.len());
        let mut access_levels = Vec::with_capacity(access_by_entity.len());
        let mut default_shares = Vec::with_capacity(access_by_entity.len());
        for (logicalname, (entity_ref, level)) in access_by_entity {
            logicalnames.push(logicalname.clone());
            entity_refs.push(*entity_ref);
            access_levels.push(crate::rls::polymorphic_level(ctx, *entity_ref, *level));
            default_shares.push(default_share_entities.contains(entity_ref));
        }
        Self {
            ctx,
            logicalnames,
            entity_refs,
            access_levels,
            default_shares,
            fast_tier,
        }
    }

    /// Whether this caller is filtered at all.
    ///
    /// An admin sees everything, so pushing a fragment for one would be dead
    /// SQL the planner still has to consider. Callers check this and skip.
    pub fn is_unfiltered(&self) -> bool {
        self.ctx.is_admin
    }

    /// Pushes `AND EXISTS (...)` into `qb`, binding every value as it goes.
    ///
    /// `entity_name_col` and `record_id_col` are SQL expressions chosen by the
    /// calling code — a column name, or a correlated subquery for a shape that
    /// does not carry them directly. They are **spliced, not bound**, so they
    /// must never come from request data. Every *value* below goes through
    /// `push_bind`.
    pub fn push(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        entity_name_col: &str,
        record_id_col: &str,
    ) {
        if self.is_unfiltered() {
            return;
        }

        qb.push(" AND EXISTS ( SELECT 1 FROM ( SELECT array_position(");
        qb.push_bind(self.logicalnames.clone());
        qb.push("::text[], ");
        qb.push(entity_name_col);
        qb.push("::text) AS pos, ");
        qb.push(record_id_col);
        qb.push(" AS rid ) m WHERE m.pos IS NOT NULL AND ( (");
        qb.push_bind(self.access_levels.clone());
        qb.push("::smallint[])[m.pos] = 3 OR ( (");

        // The opt-in BusinessUnit fast tier (TODO-003), inside the map guard
        // and — see the closing of this arm — inside the deny bound. Outside
        // either, it is the privilege escalation D-357 ruling 2 records.
        if let Some(FastTierColumns { organization_ref }) = self.fast_tier {
            // Wrapped in its own `(...)`, matching `polymorphic_audit_predicate`'s
            // `bu_tier` fragment shape byte-for-byte (redundant with SQL's
            // AND-before-OR precedence either way, but `generated_sql_matches_the_string_api`
            // below pins the two backends to the exact same clause text).
            qb.push("((");
            qb.push_bind(self.access_levels.clone());
            qb.push("::smallint[])[m.pos] = 2 AND ");
            qb.push(organization_ref);
            qb.push(" = ANY(");
            qb.push_bind(self.ctx.accessible_org_ids.clone());
            qb.push("::uuid[])) OR ");
        }

        qb.push(
            "EXISTS ( SELECT 1 FROM record_share s WHERE s.record_id = m.rid AND s.entity_ref = (",
        );
        qb.push_bind(self.entity_refs.clone());
        qb.push("::uuid[])[m.pos] AND s.capability BETWEEN 0 AND 1 AND (");
        push_principal_disjunction(
            qb,
            "s",
            self.ctx.user_id,
            &self.ctx.team_ids,
            Some(&self.ctx.subordinate_user_ids),
        );
        qb.push(") ) OR (");
        qb.push_bind(self.default_shares.clone());
        qb.push("::boolean[])[m.pos] )");

        // The deny check. ANDed with everything above, which is what keeps a
        // deny row authoritative over every allow path including the fast tier.
        // Three closers after it are load-bearing and belong to THIS
        // function's own outer guard/`EXISTS`, not to the deny clause itself
        // (`push_deny_clause` is self-contained and closes only what it
        // opens) — an earlier version was one short here, and the fragment
        // read perfectly while PostgreSQL answered "syntax error at end of
        // input", which `balance::the_pushed_fragment_is_parenthesis_balanced`
        // now catches without a database.
        qb.push(" AND ");
        push_deny_clause(
            qb,
            "s",
            "m.rid",
            |qb| {
                qb.push("(");
                qb.push_bind(self.entity_refs.clone());
                qb.push("::uuid[])[m.pos]");
            },
            self.ctx.user_id,
            &self.ctx.team_ids,
        );
        qb.push(") ) )");
    }

    /// How the caller may read an entity of this level.
    fn way(&self, level: i16, default_share: bool) -> Way {
        if level == 3 {
            Way::Role
        } else if default_share {
            Way::Entity
        } else if level == 2 && self.fast_tier.is_some() && !self.ctx.accessible_org_ids.is_empty()
        {
            Way::Organization
        } else {
            Way::Share
        }
    }

    /// The entities the caller reads in one of `ways`, by name and by id.
    fn read_by(&self, ways: &[Way]) -> (Vec<String>, Vec<Uuid>) {
        self.logicalnames
            .iter()
            .zip(&self.entity_refs)
            .zip(self.access_levels.iter().zip(&self.default_shares))
            .filter(|(_, (level, default_share))| {
                ways.contains(&self.way(**level, **default_share))
            })
            .map(|((name, entity_ref), _)| (name.clone(), *entity_ref))
            .unzip()
    }

    /// The entities the caller reads by organization, and the column that has
    /// the organization of a row.
    fn by_organization(&self) -> Option<(Vec<String>, &'a str)> {
        let FastTierColumns { organization_ref } = self.fast_tier?;
        let (names, _) = self.read_by(&[Way::Organization]);
        (!names.is_empty()).then_some((names, organization_ref))
    }

    /// The parts of what the caller may see, for a statement that looks for
    /// each of them with a select of its own ([`push_part`](Self::push_part)).
    ///
    /// ## Why this exists
    ///
    /// [`push`](Self::push) is one condition, asked of each row. It is right
    /// for every caller, and it gives the planner nothing to start from:
    /// somebody who may open two hundred of two hundred thousand accounts has
    /// every account with the word read and nearly all of them refused, which
    /// for a common word takes longer than a search may (TODO-053). A part is
    /// a plain condition or a plain list of shares, so the planner can start
    /// from the text or from the shares, whichever is less.
    ///
    /// Most people see some entities as a whole and of others only what is
    /// shared with them: every product, and their own accounts. So this works
    /// for any mix of access.
    ///
    /// ## What must hold
    ///
    /// Together the parts are exactly the rows `push` admits, and no row is in
    /// two of them, so their lists can be put one after the other.
    /// `attome-search/tests/visibility_parts.rs` compares the two for every
    /// kind of access.
    pub fn parts(&self) -> Vec<Part> {
        let reads = |ways: &[Way]| !self.read_by(ways).0.is_empty();
        let open = reads(&[Way::Role, Way::Entity, Way::Organization]);
        let shared = reads(&[Way::Organization, Way::Share]);
        match (shared, open) {
            (true, true) => vec![Part::Shared, Part::Open],
            (false, true) => vec![Part::Open],
            // With no access at all, the shares of no entity and so no row.
            (_, false) => vec![Part::Shared],
        }
    }

    /// Pushes ` AND ...`: that a row is in `part`. The columns are spliced as
    /// in [`push`](Self::push), and have to name their table: a bare one would
    /// be taken for the share's own.
    pub fn push_part(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        part: Part,
        entity_name_col: &str,
        record_id_col: &str,
    ) {
        debug_assert!(entity_name_col.contains('.') && record_id_col.contains('.'));
        if self.is_unfiltered() {
            return;
        }
        qb.push(" AND ");
        match part {
            Part::Shared => {
                self.push_shared(qb, entity_name_col, record_id_col);
                // Those are in the other part. A row of no organization is not:
                // for it the condition is NULL, and so not true.
                if let Some(by_organization) = self.by_organization() {
                    qb.push(" AND ");
                    self.push_of_organization(qb, by_organization, entity_name_col);
                    qb.push(" IS NOT TRUE");
                }
            }
            Part::Open => self.push_open(qb, entity_name_col),
        }
        self.push_not_denied(qb, entity_name_col, record_id_col);
    }

    /// Pushes ` AND ...`: that a row is in any of the parts. For a check beside
    /// the one a statement is split up by. The columns as in
    /// [`push_part`](Self::push_part).
    pub fn push_any_part(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        entity_name_col: &str,
        record_id_col: &str,
    ) {
        debug_assert!(entity_name_col.contains('.') && record_id_col.contains('.'));
        if self.is_unfiltered() {
            return;
        }
        if let [only] = self.parts()[..] {
            self.push_part(qb, only, entity_name_col, record_id_col);
            return;
        }
        qb.push(" AND ( ");
        self.push_open(qb, entity_name_col);
        // Beside an OR the planner cannot start from the shares. Asked like
        // this, it reads the list of them first if that is short enough to
        // keep, and otherwise looks each row up.
        qb.push(format!(
            " OR EXISTS ( SELECT 1 FROM record_share s \
             WHERE s.record_id = {record_id_col} AND s.entity_ref = "
        ));
        push_ref_of(
            qb,
            self.read_by(&[Way::Organization, Way::Share]),
            entity_name_col,
        );
        self.push_let_in(qb);
        qb.push(" ) )");
        self.push_not_denied(qb, entity_name_col, record_id_col);
    }

    /// `(entity, record) IN ( ... )`: the row is shared with the caller, a team
    /// of theirs or somebody who reports to them. Asked only of the entities
    /// that are not open to them as a whole.
    ///
    /// The list is never cut off. A limit on it would take records away from
    /// the caller without a word about it.
    fn push_shared(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        entity_name_col: &str,
        record_id_col: &str,
    ) {
        // The name of an entity is looked up in the array and not joined to it:
        // the planner then knows how many rows to expect, and from that whether
        // to start from them.
        let (names, entity_refs) = self.read_by(&[Way::Organization, Way::Share]);
        qb.push(format!(
            "({entity_name_col}, {record_id_col}) IN ( SELECT ("
        ));
        qb.push_bind(names);
        qb.push("::text[])[array_position(");
        qb.push_bind(entity_refs.clone());
        qb.push(
            "::uuid[], s.entity_ref)], s.record_id FROM record_share s WHERE s.entity_ref = ANY(",
        );
        qb.push_bind(entity_refs);
        qb.push("::uuid[])");
        self.push_let_in(qb);
        qb.push(" )");
    }

    /// ` AND ...`: the share `s` is one that lets the caller in.
    fn push_let_in(&self, qb: &mut QueryBuilder<'_, Postgres>) {
        qb.push(" AND s.capability BETWEEN 0 AND 1 AND (");
        push_principal_disjunction(
            qb,
            "s",
            self.ctx.user_id,
            &self.ctx.team_ids,
            Some(&self.ctx.subordinate_user_ids),
        );
        qb.push(")");
    }

    /// ` AND NOT EXISTS ( ... )`: nobody keeps the caller from the row. Counts
    /// for every way of reading but a role that opens the whole entity, as in
    /// [`push`](Self::push).
    fn push_not_denied(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        entity_name_col: &str,
        record_id_col: &str,
    ) {
        qb.push(" AND ");
        push_deny_clause(
            qb,
            "s",
            record_id_col,
            |qb| {
                push_ref_of(
                    qb,
                    self.read_by(&[Way::Entity, Way::Organization, Way::Share]),
                    entity_name_col,
                );
            },
            self.ctx.user_id,
            &self.ctx.team_ids,
        );
    }

    /// `( ... )`: the row is open to the caller without a share of its own.
    fn push_open(&self, qb: &mut QueryBuilder<'_, Postgres>, entity_name_col: &str) {
        let (whole, _) = self.read_by(&[Way::Role, Way::Entity]);
        let by_organization = self.by_organization();
        let has_whole = !whole.is_empty() || by_organization.is_none();
        qb.push("( ");
        // Only what applies: with an empty array beside it, the planner would
        // not use the index of the organization.
        if has_whole {
            qb.push(entity_name_col).push(" = ANY(");
            qb.push_bind(whole);
            qb.push("::text[])");
        }
        if let Some(by_organization) = by_organization {
            if has_whole {
                qb.push(" OR ");
            }
            self.push_of_organization(qb, by_organization, entity_name_col);
        }
        qb.push(" )");
    }

    /// `( ... )`: the row is of one of these entities and of an organization of
    /// the caller's.
    fn push_of_organization(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        (names, organization_ref): (Vec<String>, &str),
        entity_name_col: &str,
    ) {
        qb.push("( ").push(entity_name_col).push(" = ANY(");
        qb.push_bind(names);
        qb.push("::text[]) AND ")
            .push(organization_ref)
            .push(" = ANY(");
        qb.push_bind(self.ctx.accessible_org_ids.clone());
        qb.push("::uuid[]) )");
    }
}

/// How a caller may read the records of an entity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Way {
    /// All of them, by their role. The one way that a denial does not close.
    Role,
    /// All of them, because the whole entity is shared with them.
    Entity,
    /// Those of their organizations, and the ones shared with them.
    Organization,
    /// The ones shared with them.
    Share,
}

/// A part of what a caller may see ([`PolymorphicVisibility::parts`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    /// The rows that are open to them only because each of them is shared with
    /// them, a team of theirs or somebody who reports to them.
    Shared,
    /// The rows that are open to them without that.
    Open,
}

/// The id of the entity with this name, if it is one of these.
fn push_ref_of(
    qb: &mut QueryBuilder<'_, Postgres>,
    (names, entity_refs): (Vec<String>, Vec<Uuid>),
    entity_name_col: &str,
) {
    qb.push("(");
    qb.push_bind(entity_refs);
    qb.push("::uuid[])[array_position(");
    qb.push_bind(names);
    qb.push(format!("::text[], {entity_name_col})]"));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(is_admin: bool) -> SecurityContext {
        let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
        built.is_admin = is_admin;
        built.accessible_org_ids = vec![Uuid::now_v7()];
        built.team_ids = vec![Uuid::now_v7()];
        built.role_ids = None;
        built
    }

    fn map(entries: &[(&str, AccessLevel)]) -> HashMap<String, (Uuid, AccessLevel)> {
        entries
            .iter()
            .map(|(name, level)| (name.to_string(), (Uuid::now_v7(), *level)))
            .collect()
    }

    fn push_sql(
        c: &SecurityContext,
        m: &HashMap<String, (Uuid, AccessLevel)>,
        tier: Option<FastTierColumns<'_>>,
    ) -> String {
        let vis = PolymorphicVisibility::new(c, m, &HashSet::new(), tier);
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT 1 FROM t WHERE true");
        vis.push(&mut qb, "t.entity_name", "t.record_id");
        qb.into_sql()
    }

    /// The whole point: placeholders are assigned by `push_bind`, sequentially,
    /// with no arithmetic anywhere. A gap or a repeat here would mean a bind
    /// landing in the wrong slot — a permission filter keyed on the wrong
    /// principal, which is silent and leaks.
    #[test]
    fn placeholders_are_sequential_with_no_gaps_or_repeats() {
        let c = ctx(false);
        let sql = push_sql(&c, &map(&[("account", AccessLevel::Team)]), None);

        let mut found: Vec<usize> = sql
            .match_indices('$')
            .filter_map(|(i, _)| {
                sql[i + 1..]
                    .chars()
                    .take_while(char::is_ascii_digit)
                    .collect::<String>()
                    .parse()
                    .ok()
            })
            .collect();
        found.sort_unstable();
        found.dedup();

        assert!(!found.is_empty(), "the fragment must bind something");
        let expected: Vec<usize> = (1..=found.len()).collect();
        assert_eq!(
            found, expected,
            "placeholders must run 1..n with no gaps: {sql}"
        );
    }

    /// An admin pushes nothing at all — not an always-true fragment. Same
    /// guarantee `rls_predicate` gives by returning `None`.
    #[test]
    fn an_admin_pushes_no_fragment() {
        let c = ctx(true);
        let sql = push_sql(&c, &map(&[("account", AccessLevel::Team)]), None);
        assert_eq!(sql, "SELECT 1 FROM t WHERE true");
    }

    /// The same structural guarantees the string API is tested for, restated
    /// here because this is a second interface to the rule and the two must
    /// not drift.
    #[test]
    fn the_pushed_fragment_keeps_the_map_guard_and_the_deny_bound() {
        let c = ctx(false);
        let sql = push_sql(&c, &map(&[("account", AccessLevel::Team)]), None);

        let guard = sql.find("m.pos IS NOT NULL").expect("map guard");
        let deny = sql.find("NOT EXISTS").expect("deny check");
        assert!(
            guard < deny,
            "the deny check must sit inside the guard: {sql}"
        );
        assert!(sql.contains("BETWEEN 0 AND 1"), "{sql}");
        assert!(!sql.contains("owner_id"), "ownership grants nothing: {sql}");
    }

    /// The fast tier lands inside the guard and before the deny bound, exactly
    /// as in the string API.
    #[test]
    fn the_fast_tier_is_bounded_the_same_way_here() {
        let c = ctx(false);
        let sql = push_sql(
            &c,
            &map(&[("account", AccessLevel::BusinessUnit)]),
            Some(FastTierColumns {
                organization_ref: "t.organization_ref",
            }),
        );

        let guard = sql.find("m.pos IS NOT NULL").expect("map guard");
        let tier = sql.find("t.organization_ref").expect("fast tier");
        let deny = sql.find("NOT EXISTS").expect("deny check");
        assert!(guard < tier && tier < deny, "{sql}");
        assert!(sql.contains("= 2"), "the tier must test BU depth: {sql}");
    }

    /// With no tier, the org column never appears — the same byte-identical
    /// guarantee the string API gives its audit callers.
    #[test]
    fn no_tier_emits_no_organization_column() {
        let c = ctx(false);
        let sql = push_sql(&c, &map(&[("account", AccessLevel::BusinessUnit)]), None);
        assert!(!sql.contains("organization_ref"), "{sql}");
    }

    // ── C-14: string API / QueryBuilder API equivalence ───────────────────
    //
    // This module's own header promises: "this is a second *interface* to
    // one enforcement rule, not a second rule. `generated_sql_matches_the_string_api`
    // pins that." That test never existed until now — this is it.

    /// Collapses whitespace to single spaces (then drops the space
    /// altogether when it sits directly against a parenthesis — the string
    /// form's raw-string literal is hand-indented for readability, the
    /// `QueryBuilder` form concatenates with none, and SQL itself does not
    /// care either way) and replaces every `$N` placeholder with a fixed
    /// `$#` marker. Placeholder *numbers* necessarily differ between the two
    /// backends (the string form binds each value once and reuses its `$N`;
    /// `QueryBuilder::push_bind` allocates a fresh one per call — see this
    /// module's header), so a useful equivalence check must ignore them; it
    /// must NOT ignore anything else, or it stops proving the two backends
    /// render the same rule.
    fn normalize(sql: &str) -> String {
        let collapsed = sql.split_whitespace().collect::<Vec<_>>().join(" ");
        let depunctuated = collapsed.replace("( ", "(").replace(" )", ")");
        let mut out = String::with_capacity(depunctuated.len());
        let mut chars = depunctuated.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '$' {
                out.push('$');
                while matches!(chars.peek(), Some(d) if d.is_ascii_digit()) {
                    chars.next();
                }
                out.push('#');
            } else {
                out.push(c);
            }
        }
        out
    }

    /// The full matrix: every `AccessLevel` (tier) x default-share
    /// present/absent (share kind) x fast-tier configured/not, for both
    /// `polymorphic_audit_predicate` (string) and
    /// `PolymorphicVisibility::push` (`QueryBuilder`). The deny clause is
    /// unconditional in both (always part of the generated SQL), so it is
    /// covered by every case rather than needing its own axis.
    #[test]
    fn generated_sql_matches_the_string_api() {
        let tiers = [
            AccessLevel::None,
            AccessLevel::Team,
            AccessLevel::BusinessUnit,
            AccessLevel::Global,
        ];
        let fast_tiers = [
            None,
            Some(FastTierColumns {
                organization_ref: "t.organization_ref",
            }),
        ];

        for access_level in tiers {
            for default_share in [false, true] {
                for fast_tier in fast_tiers {
                    let c = ctx(false);
                    let entity_ref = Uuid::now_v7();
                    let mut access_by_entity = HashMap::new();
                    access_by_entity.insert("account".to_owned(), (entity_ref, access_level));
                    let defaults: HashSet<Uuid> = if default_share {
                        std::iter::once(entity_ref).collect()
                    } else {
                        HashSet::new()
                    };

                    let via_string = crate::rls::polymorphic_audit_predicate(
                        &c,
                        &access_by_entity,
                        &defaults,
                        fast_tier,
                        "t.entity_name",
                        "t.record_id",
                        2,
                    );

                    let vis =
                        PolymorphicVisibility::new(&c, &access_by_entity, &defaults, fast_tier);
                    let mut qb: QueryBuilder<Postgres> =
                        QueryBuilder::new("SELECT 1 FROM t WHERE true");
                    vis.push(&mut qb, "t.entity_name", "t.record_id");
                    let full_sql = qb.into_sql();
                    let via_qb = full_sql
                        .strip_prefix("SELECT 1 FROM t WHERE true")
                        .expect("push must only append after the prefix, never rewrite it");

                    assert_eq!(
                        normalize(&via_string.sql),
                        normalize(via_qb),
                        "string API and QueryBuilder API must render the exact same \
                         clause (up to whitespace and placeholder numbering) — \
                         access_level={access_level:?}, default_share={default_share}, \
                         fast_tier={}",
                        fast_tier.is_some(),
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod in_parts {
    use super::*;

    const TIER: FastTierColumns<'static> = FastTierColumns {
        organization_ref: "t.organization_ref",
    };

    fn ctx(orgs: Vec<Uuid>) -> SecurityContext {
        let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
        built.accessible_org_ids = orgs;
        built.team_ids = vec![Uuid::now_v7()];
        built.role_ids = None;
        built
    }

    type Access = HashMap<String, (Uuid, AccessLevel)>;

    fn access(entries: &[(&str, AccessLevel)]) -> Access {
        entries
            .iter()
            .map(|(name, level)| ((*name).to_owned(), (Uuid::now_v7(), *level)))
            .collect()
    }

    /// What `push` pushes behind a `WHERE`.
    fn sql(push: impl FnOnce(&mut QueryBuilder<'_, Postgres>)) -> String {
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("WHERE true");
        push(&mut qb);
        qb.into_sql()
    }

    /// Only the parts that can have a row, and never none: a statement without
    /// a select would not run, and one without a condition would show all.
    #[test]
    fn a_caller_has_the_parts_their_access_is_made_of() {
        use AccessLevel::{BusinessUnit, Global, None as Nothing, Team};
        let of = |entries: &[(&str, AccessLevel)], orgs: usize, tier| {
            let c = ctx((0..orgs).map(|_| Uuid::now_v7()).collect());
            let access = access(entries);
            PolymorphicVisibility::new(&c, &access, &HashSet::new(), tier).parts()
        };
        let both = [Part::Shared, Part::Open];
        assert_eq!(of(&[], 1, Some(TIER)), [Part::Shared]);
        assert_eq!(of(&[("a", Nothing)], 1, Some(TIER)), [Part::Shared]);
        assert_eq!(of(&[("a", Team)], 1, Some(TIER)), [Part::Shared]);
        assert_eq!(of(&[("a", Global)], 1, Some(TIER)), [Part::Open]);
        assert_eq!(of(&[("a", Global), ("b", Team)], 1, Some(TIER)), both);
        // Of an entity read by organization, a record of another one can be
        // shared with the caller.
        assert_eq!(of(&[("a", BusinessUnit)], 1, Some(TIER)), both);
        assert_eq!(of(&[("a", BusinessUnit)], 0, Some(TIER)), [Part::Shared]);
        assert_eq!(of(&[("a", BusinessUnit)], 1, None), [Part::Shared]);

        // A share of the whole entity opens it, as a role does.
        let c = ctx(Vec::new());
        let access = access(&[("a", Team)]);
        let whole: HashSet<Uuid> = access.values().map(|(entity_ref, _)| *entity_ref).collect();
        let vis = PolymorphicVisibility::new(&c, &access, &whole, None);
        assert_eq!(vis.parts(), [Part::Open]);
    }

    /// A row of one of the caller's organizations that is also shared with them
    /// is in one part. In both, it would be listed twice and count twice.
    #[test]
    fn a_row_open_by_organization_is_not_among_the_shared() {
        let c = ctx(vec![Uuid::now_v7()]);
        let access = access(&[("a", AccessLevel::BusinessUnit)]);
        let vis = PolymorphicVisibility::new(&c, &access, &HashSet::new(), Some(TIER));
        let shared = sql(|qb| vis.push_part(qb, Part::Shared, "t.entity", "t.id"));
        assert!(shared.contains(") IS NOT TRUE"), "{shared}");
        let either = sql(|qb| vis.push_any_part(qb, "t.entity", "t.id"));
        assert!(!either.contains("IS NOT TRUE"), "one condition: {either}");

        let of_team = self::access(&[("a", AccessLevel::Team)]);
        let vis = PolymorphicVisibility::new(&c, &of_team, &HashSet::new(), Some(TIER));
        let shared = sql(|qb| vis.push_part(qb, Part::Shared, "t.entity", "t.id"));
        assert!(!shared.contains("organization_ref"), "{shared}");
    }

    /// Every part checks the denials once, its parentheses close, its values
    /// are bound in order, and an administrator is asked nothing.
    #[test]
    fn each_part_is_a_whole_condition() {
        let mixed = access(&[
            ("a", AccessLevel::BusinessUnit),
            ("b", AccessLevel::Global),
            ("c", AccessLevel::Team),
        ]);
        let mut c = ctx(vec![Uuid::now_v7()]);
        for is_admin in [false, true] {
            c.is_admin = is_admin;
            let vis = PolymorphicVisibility::new(&c, &mixed, &HashSet::new(), Some(TIER));
            for pushed in [
                sql(|qb| vis.push_part(qb, Part::Shared, "t.entity", "t.id")),
                sql(|qb| vis.push_part(qb, Part::Open, "t.entity", "t.id")),
                sql(|qb| vis.push_any_part(qb, "t.entity", "t.id")),
            ] {
                if is_admin {
                    assert_eq!(pushed, "WHERE true");
                    continue;
                }
                assert!(pushed.starts_with("WHERE true AND "), "{pushed}");
                assert_eq!(pushed.matches(" AND NOT EXISTS ( ").count(), 1, "{pushed}");
                let depth = pushed.chars().fold(0i32, |depth, ch| match ch {
                    '(' => depth + 1,
                    ')' => depth - 1,
                    _ => depth,
                });
                assert_eq!(depth, 0, "{pushed}");
                let binds: Vec<usize> = pushed
                    .split('$')
                    .skip(1)
                    .filter_map(|after| {
                        let digits = after.split(|ch: char| !ch.is_ascii_digit()).next()?;
                        digits.parse().ok()
                    })
                    .collect();
                assert_eq!(binds, (1..=binds.len()).collect::<Vec<_>>(), "{pushed}");
            }
        }
    }
}

#[cfg(test)]
mod balance {
    use super::*;

    /// Parenthesis balance, checked mechanically.
    ///
    /// A fragment assembled from twenty `push` calls is exactly the kind of
    /// string where a missing `)` is invisible to review and produces
    /// "syntax error at end of input" only when it reaches a database. The
    /// shape tests above cannot see it — they match substrings — which is why
    /// this counts.
    #[test]
    fn the_pushed_fragment_is_parenthesis_balanced() {
        for tier in [
            None,
            Some(FastTierColumns {
                organization_ref: "t.organization_ref",
            }),
        ] {
            let c = {
                let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
                built.accessible_org_ids = vec![Uuid::now_v7()];
                built.team_ids = vec![Uuid::now_v7()];
                built.role_ids = None;
                built
            };
            let mut m = HashMap::new();
            m.insert("account".to_string(), (Uuid::now_v7(), AccessLevel::Team));
            let vis = PolymorphicVisibility::new(&c, &m, &HashSet::new(), tier);

            let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT 1 FROM t WHERE true");
            vis.push(&mut qb, "t.entity_logicalname", "t.record_id");
            let sql = qb.into_sql();

            let mut depth = 0i32;
            for ch in sql.chars() {
                match ch {
                    '(' => depth += 1,
                    ')' => depth -= 1,
                    _ => {}
                }
                assert!(depth >= 0, "closed one paren too many: {sql}");
            }
            assert_eq!(depth, 0, "unbalanced parentheses (depth {depth}): {sql}");
        }
    }
}
