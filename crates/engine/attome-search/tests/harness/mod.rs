//! Shared seeding and retrieval plumbing for the two evaluation harnesses.
//!
//! `ranking_eval` (TODO-023) and `coverage_eval` (TODO-024) score **the same
//! corpus** through **the same retrieval path** with different metrics. That is
//! the point of TODO-024: two numbers over one pipeline, not two pipelines. A
//! second copy of the seeding or the query construction would let the two
//! measure subtly different systems, and the first symptom would be a coverage
//! result nobody could reconcile with the ranking one.

#![allow(dead_code)]

pub const GOLDEN: &str = include_str!("../fixtures/golden.json");
pub const K: usize = 10;

use attome_db::DbPool;
use attome_search::controls::FusedRow;
use attome_search::eval::GoldenSet;
use attome_search::legs::fuse::{any_leg_full, build_phase_with_shape};
use attome_search::legs::set_limits;
use attome_search::routes::{QueryForms, add_closest, only_close, spelling_legs};
use attome_search::{Audience, LegPhase, SqlLeg, VisibilityShape};
use attome_security::rls::FastTierColumns;
use attome_security::visibility::PolymorphicVisibility;
use attome_server::security::{AccessLevel, SecurityContext};
use sqlx::Executor;
use sqlx::postgres::PgPoolOptions;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// Candidates pulled from the fused statement. Wider than `K` on purpose: a
/// relevant document at rank 30 is a ranking problem and one that is nowhere is
/// a retrieval problem, and a harness that fetched only ten could not tell the
/// two apart.
pub const CANDIDATE_DEPTH: i64 = 50;

pub fn golden() -> GoldenSet {
    let set = GoldenSet::parse(GOLDEN).expect("golden.json must parse");
    set.validate()
        .expect("golden.json must be internally valid");
    set
}

/// The pool both harnesses seed through.
///
/// `statement_timeout` is raised per connection because the filler below
/// inserts its whole chaff corpus in one statement, running `to_tsvector` over
/// every row. Migration `0018_role_statement_timeout.sql` leaves every platform
/// role at 500 ms -- the production fast-read bound -- and that batched seed
/// does not fit inside it on a machine that is doing anything else. Verified
/// 2026-08-25: two consecutive `cargo llvm-cov -p attome-search` runs and a plain
/// `cargo test` run all failed every seeding test in `coverage_eval` and
/// `ranking_eval` identically, `57014 canceling statement due to statement
/// timeout` raised by this filler. Instrumentation is not the trigger and the
/// suites are not flaky -- they were simply authored against an idle box.
/// Set via `after_connect` so it survives pool recycling, and bounded rather
/// than `0` so a genuinely wedged seed still fails instead of hanging the
/// suite -- the same argument, and the same value, as `attome-testkit`'s
/// `admin_connection`.
pub async fn test_db() -> Option<DbPool> {
    let url = attome_testkit::migrated_db_url()?;
    Some(
        PgPoolOptions::new()
            .max_connections(4)
            .after_connect(|conn, _meta| {
                Box::pin(async move {
                    conn.execute("SET statement_timeout = '300s'").await?;
                    Ok(())
                })
            })
            .connect(&url)
            .await
            .expect("failed to connect to DATABASE_URL"),
    )
}

/// The seeded world: which UUID each fixture document got, and the two orgs.
pub struct Seeded {
    pub by_key: HashMap<String, Uuid>,
    pub by_id: HashMap<Uuid, String>,
    pub entities: Vec<String>,
    pub org_main: Uuid,
    pub org_restricted: Uuid,
}

pub fn ctx(orgs: Vec<Uuid>) -> SecurityContext {
    // Never an admin. See the module doc.
    let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
    built.accessible_org_ids = orgs;
    built.team_ids = vec![Uuid::now_v7()];
    built.role_ids = None;
    built
}

/// Every seeded entity at `BusinessUnit`, so the organization fast tier is the
/// arm that decides — the same shape a real deployment's narrowed user hits.
pub fn access_map(seeded: &Seeded) -> HashMap<String, (Uuid, AccessLevel)> {
    seeded
        .entities
        .iter()
        .map(|e| (e.clone(), (Uuid::now_v7(), AccessLevel::BusinessUnit)))
        .collect()
}

pub fn visibility<'a>(
    c: &'a SecurityContext,
    access: &'a HashMap<String, (Uuid, AccessLevel)>,
    empty: &'a HashSet<Uuid>,
) -> PolymorphicVisibility<'a> {
    PolymorphicVisibility::new(
        c,
        access,
        empty,
        Some(FastTierColumns {
            organization_ref: "t.organization_ref",
        }),
    )
}

pub async fn seed(db: &DbPool, set: &GoldenSet) -> Seeded {
    let org_main = Uuid::now_v7();
    let org_restricted = Uuid::now_v7();
    let mut by_key = HashMap::new();
    let mut by_id = HashMap::new();
    let mut entities: Vec<String> = Vec::new();

    for doc in &set.corpus {
        let id = Uuid::now_v7();
        let org = match doc.org.as_deref() {
            Some("restricted") => org_restricted,
            _ => org_main,
        };
        let row = attome_search::project(&doc.title, None, &doc.body, doc.exact_keys.clone());
        let modified = chrono::Utc::now() - chrono::Duration::days(doc.age_days);
        attome_search::upsert_row(db, &doc.entity, id, &row, Some(org), None, Some(modified))
            .await
            .expect("seed corpus document");
        by_key.insert(doc.key.clone(), id);
        by_id.insert(id, doc.key.clone());
        if !entities.contains(&doc.entity) {
            entities.push(doc.entity.clone());
        }
    }

    // The declared chaff, expanded here. One batched insert rather than 2000
    // round trips — at one statement each this takes minutes, which is the
    // difference between a harness people run and one they skip.
    for spec in &set.filler {
        let mut ids = Vec::with_capacity(spec.count);
        let mut titles = Vec::with_capacity(spec.count);
        let mut norms = Vec::with_capacity(spec.count);
        let mut titles_indexed = Vec::with_capacity(spec.count);
        let mut bodies = Vec::with_capacity(spec.count);
        for n in 0..spec.count {
            let row = attome_search::project(
                &spec.title.replace("{n}", &n.to_string()),
                None,
                &spec.body,
                Vec::new(),
            );
            ids.push(Uuid::now_v7());
            titles.push(row.title);
            norms.push(row.title_norm);
            titles_indexed.push(row.title_indexed);
            bodies.push(row.body_indexed);
        }
        let modified = chrono::Utc::now() - chrono::Duration::days(spec.age_days);
        sqlx::query(&format!(
            "INSERT INTO search_index \
                (corpus, entity_logicalname, record_id, title, title_norm, \
                 body_display, body_indexed, exact_keys, tsv, organization_ref, \
                 source_modifiedon, indexed_at) \
             SELECT 'record', $1, u.id, u.title, u.norm, u.title, u.body_indexed, \
                    ARRAY[]::text[], {}, $7, $8, NOW() \
               FROM UNNEST($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[]) \
                    AS u(id, title, norm, title_indexed, body_indexed)",
            attome_search::TSV_SQL
        ))
        .bind(&spec.entity)
        .bind(&ids)
        .bind(&titles)
        .bind(&norms)
        .bind(&titles_indexed)
        .bind(&bodies)
        .bind(org_main)
        .bind(modified)
        .execute(db)
        .await
        .expect("seed filler");
        if !entities.contains(&spec.entity) {
            entities.push(spec.entity.clone());
        }
    }

    Seeded {
        by_key,
        by_id,
        entities,
        org_main,
        org_restricted,
    }
}

/// The legs the search route runs for `query`, typed by a person: its own
/// function builds them, so a leg added or changed there is scored here.
pub fn legs_for(query: &str) -> Vec<Box<dyn SqlLeg>> {
    let normalized = attome_search::normalize_ar(query);
    let stemmed = attome_search::index_text(query);
    attome_search::routes::legs_for(
        &attome_search::route(query, Audience::Human),
        &QueryForms {
            text: query,
            normalized: &normalized,
            stemmed: &stemmed,
            synonyms: &[],
            phone: None,
        },
    )
}

/// A context for an explicit user id — the share-only caller's counterpart to
/// [`ctx`], which mints a fresh id each call.
pub fn ctx_for(user_id: Uuid, orgs: Vec<Uuid>) -> SecurityContext {
    let mut built = ctx(orgs);
    built.user_id = user_id;
    built
}

/// Runs one phase of `legs` as the route does: one fused statement, under the
/// limits the route sets (its time is not what is measured here).
async fn run_phase(
    db: &DbPool,
    legs: &[&dyn SqlLeg],
    phase: LegPhase,
    vis: &PolymorphicVisibility<'_>,
    shape: VisibilityShape,
    query: &str,
) -> Vec<FusedRow> {
    let Some(mut qb) = build_phase_with_shape(
        legs,
        phase,
        vis,
        shape,
        "t.entity_logicalname",
        "t.record_id",
        CANDIDATE_DEPTH,
    ) else {
        return Vec::new();
    };
    let mut tx = attome_db::tx::begin(db)
        .await
        .expect("a transaction for the search");
    set_limits(&mut tx, 30_000).await.expect("the limits");
    qb.build_query_as()
        .fetch_all(&mut *tx)
        .await
        .unwrap_or_else(|e| panic!("query '{query}', {phase:?} under {shape:?}, failed: {e}"))
}

/// [`run_query`] against an already-built visibility, with an explicit shape.
///
/// Takes the visibility rather than building one so a caller can assert its
/// eligibility first — a test that silently built an ineligible one would
/// compare two shapes that are not supposed to agree.
pub async fn run_query_with_shape(
    db: &DbPool,
    seeded: &Seeded,
    vis: &PolymorphicVisibility<'_>,
    shape: VisibilityShape,
    query: &str,
) -> Vec<String> {
    run_rows(db, vis, shape, query)
        .await
        .iter()
        .filter_map(|row| seeded.by_id.get(&row.0).cloned())
        .collect()
}

/// Every record a query finds, the filler included, in the order the route
/// would show them.
pub async fn run_rows(
    db: &DbPool,
    vis: &PolymorphicVisibility<'_>,
    shape: VisibilityShape,
    query: &str,
) -> Vec<FusedRow> {
    let boxed = legs_for(query);
    let legs: Vec<&dyn SqlLeg> = boxed.iter().map(|l| l.as_ref()).collect();
    let mut found = run_phase(db, &legs, LegPhase::Immediate, vis, shape, query).await;
    // The route's own rules: what is only close is looked up when no record has
    // the query itself, and after that what may be misspelt.
    if found.iter().all(|row| only_close(&row.3)) {
        let closest = run_phase(db, &legs, LegPhase::Closest, vis, shape, query).await;
        let common_word = closest.first().is_some_and(|row| any_leg_full(&row.4));
        add_closest(&mut found, closest);
        let spelling = spelling_legs(&legs, &found, common_word);
        let alike = run_phase(db, &spelling, LegPhase::Spelling, vis, shape, query).await;
        add_closest(&mut found, alike);
    }
    found
}

/// Runs one query end to end and returns the document keys in the order the
/// route would show them.
pub async fn run_query(
    db: &DbPool,
    seeded: &Seeded,
    c: &SecurityContext,
    query: &str,
) -> Vec<String> {
    let access = access_map(seeded);
    let empty = HashSet::new();
    let vis = visibility(c, &access, &empty);
    assert!(
        !vis.is_unfiltered(),
        "the harness must never run as an admin — an unfiltered caller skips \
         the visibility fragment entirely and measures a query the product \
         never executes"
    );
    run_query_with_shape(db, seeded, &vis, VisibilityShape::PerRow, query).await
}
