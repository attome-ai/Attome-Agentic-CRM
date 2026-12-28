//! Every leg's generated SQL must actually **execute** (TODO-012).
//!
//! The unit tests in `legs::stage1` assert the SQL's *shape*: that the fragment
//! is present, that values are bound, that fuzzy matching stays on titles. None
//! of that catches a missing parenthesis, a wrong cast, or a function called
//! with the wrong argument order — a leg can be structurally perfect and still
//! be a syntax error, and a shape-only suite would report green right up until
//! the first real query.
//!
//! So this runs each leg against a real PostgreSQL, with the visibility
//! fragment applied, and asserts it returns rows rather than raising. It also
//! asserts the thing the whole permission design rests on: **a narrowed caller
//! gets zero rows from every leg**, including for a record that plainly matches
//! the query text.
//!
//! ```powershell
//! $env:DATABASE_URL = "postgres://postgres:<pw>@localhost:5556/attomedb_test"
//! cargo test -p attome-search --test legs_execute
//! ```

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_db::DbPool;
use attome_search::legs::stage1::{
    ExactKeyLeg, FuzzyLeg, LexicalLeg, MisspeltWordLeg, PhoneKeyLeg, PrefixLeg, SynonymLeg,
    TranslitKeyLeg, WordLeg,
};
use attome_search::legs::{expect_quick_lookups, set_limits};
use attome_search::routes::{QueryForms, legs_for};
use attome_search::{
    Audience, LegPhase, SqlLeg, index_text, normalize_ar, project, push_leg, upsert_row,
};
use attome_security::visibility::PolymorphicVisibility;
use attome_server::security::{AccessLevel, SecurityContext};
use attome_testkit::skip_if_no_db;
use sqlx::postgres::PgPoolOptions;
use sqlx::{Postgres, QueryBuilder};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

async fn test_db() -> Option<DbPool> {
    let url = attome_testkit::migrated_db_url()?;
    Some(
        PgPoolOptions::new()
            .max_connections(3)
            .connect(&url)
            .await
            .expect("failed to connect to DATABASE_URL"),
    )
}

fn ctx(is_admin: bool, orgs: Vec<Uuid>) -> SecurityContext {
    let mut built = SecurityContext::human(Uuid::now_v7(), Default::default());
    built.is_admin = is_admin;
    built.accessible_org_ids = orgs;
    built.team_ids = vec![Uuid::now_v7()];
    built.role_ids = None;
    built
}

/// The key a name is found by from its spelling in the other script.
fn name_key() -> String {
    attome_search::corpus::translit_query_key("Abdullah").expect("a transliteration key")
}

/// Seeds one row for a throwaway entity name, so assertions can be exact
/// rather than "at least one row somewhere". Written as the drain writes it.
async fn seed_row(db: &DbPool, entity: &str, org: Option<Uuid>) -> Uuid {
    let record_id = Uuid::now_v7();
    let row = project(
        "ACME Trading LLC",
        None,
        "Invoice for the depot BH-204 in Hidd",
        vec![
            attome_search::corpus::identifier_key("INV-9001"),
            "+12025550142".to_string(),
            name_key(),
        ],
    );
    upsert_row(db, entity, record_id, &row, org, None, None)
        .await
        .expect("seed a search index row");
    record_id
}

/// Every kind of leg, each asking for something the seeded row has.
fn legs_that_find_it() -> Vec<(Box<dyn SqlLeg>, &'static str)> {
    vec![
        (
            Box::new(ExactKeyLeg {
                normalized_query: "inv-9001".into(),
            }),
            "its number",
        ),
        (
            Box::new(ExactKeyLeg {
                normalized_query: "inv 9001".into(),
            }),
            "its number, written differently",
        ),
        (
            Box::new(PhoneKeyLeg {
                phone_key: "+12025550142".into(),
            }),
            "its phone",
        ),
        (
            Box::new(TranslitKeyLeg { key: name_key() }),
            "a name in the other script",
        ),
        (
            Box::new(PrefixLeg {
                normalized_query: "acme".into(),
            }),
            "the start of its title",
        ),
        (
            Box::new(LexicalLeg::all_words(&index_text("invoices acme"))),
            "a word of its text and one of its title",
        ),
        (
            Box::new(LexicalLeg::in_order(&index_text("depot BH-204"))),
            "words that stand together",
        ),
        (
            Box::new(SynonymLeg {
                stemmed_alternatives: vec![index_text("warehouse"), index_text("depot")],
            }),
            "another name for the query",
        ),
        (
            Box::new(WordLeg {
                number: 0,
                of: 1,
                stemmed_word: index_text("trading"),
            }),
            "one word",
        ),
        (
            Box::new(MisspeltWordLeg {
                number: 0,
                normalized_word: "tradng".into(),
            }),
            "one word misspelled",
        ),
        (
            Box::new(FuzzyLeg {
                normalized_query: "acme tradng llc".into(),
                ..FuzzyLeg::default()
            }),
            "its title misspelled",
        ),
    ]
}

/// Runs one leg, under the limits the route sets, and returns the record ids it
/// found for `entity`.
async fn run_leg(
    db: &DbPool,
    leg: &dyn SqlLeg,
    vis: &PolymorphicVisibility<'_>,
    entity: &str,
) -> Vec<Uuid> {
    // The leg can have a select for each part of what the caller may see.
    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("SELECT found.record_id FROM ( ");
    push_leg(&mut qb, leg, vis, "t.entity_logicalname", "t.record_id");
    qb.push(" ) AS found WHERE found.entity_logicalname = ");
    qb.push_bind(entity.to_string());

    let mut tx = attome_db::tx::begin(db)
        .await
        .expect("a transaction for the leg");
    set_limits(&mut tx, 30_000).await.expect("the limits");
    qb.build_query_scalar::<Uuid>()
        .fetch_all(&mut *tx)
        .await
        .unwrap_or_else(|e| panic!("leg '{}' failed to execute: {e}", leg.id()))
}

/// Every leg executes without raising, against a real PostgreSQL, with the
/// visibility fragment spliced in. This is the half the shape tests cannot
/// reach.
#[tokio::test]
async fn every_leg_executes_as_admin() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_legs_{}", Uuid::now_v7().simple());
    let record_id = seed_row(&db, &entity, None).await;

    // Admin: unfiltered, so this measures the leg's own SQL rather than the
    // permission filter.
    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);
    assert!(vis.is_unfiltered());

    for (leg, what) in legs_that_find_it() {
        let found = run_leg(&db, leg.as_ref(), &vis, &entity).await;
        assert!(
            found.contains(&record_id),
            "leg '{}' ({what}) did not find the seeded row — found {found:?}",
            leg.id()
        );
    }
}

/// A leg that stops at its cap reads its table from the beginning, and alone:
/// otherwise the same search would find other records each time. And each
/// search gets a plan of its own, which is not compiled first.
#[tokio::test]
async fn a_search_runs_the_same_way_each_time() {
    let db = skip_if_no_db!(test_db().await);
    let mut tx = attome_db::tx::begin(&db).await.expect("a transaction");
    set_limits(&mut tx, 30_000).await.expect("the limits");
    expect_quick_lookups(&mut tx).await.expect("the cost");
    for (setting, expected) in [
        ("random_page_cost", "1.1"),
        ("statement_timeout", "30s"),
        ("synchronize_seqscans", "off"),
        ("max_parallel_workers_per_gather", "0"),
        ("plan_cache_mode", "force_custom_plan"),
        ("jit", "off"),
    ] {
        let value: String = sqlx::query_scalar("SELECT current_setting($1)")
            .bind(setting)
            .fetch_one(&mut *tx)
            .await
            .expect("the setting");
        assert_eq!(value, expected, "{setting}");
    }
}

/// A search over its time is told apart from one that broke: whoever asked can
/// ask for less.
#[tokio::test]
async fn a_search_that_takes_too_long_says_so() {
    let db = skip_if_no_db!(test_db().await);
    let failed = |timeout_ms: i64, statement: &'static str| {
        let db = db.clone();
        async move {
            let mut tx = attome_db::tx::begin(&db).await.expect("a transaction");
            set_limits(&mut tx, timeout_ms).await.expect("the limits");
            let error = sqlx::query(statement)
                .execute(&mut *tx)
                .await
                .expect_err("it fails");
            attome_search::routes::statement_failed(error)
        }
    };
    assert!(matches!(
        failed(20, "SELECT pg_sleep(5)").await,
        attome_types::AppError::QueryTimeout
    ));
    assert!(matches!(
        failed(30_000, "SELECT 1 FROM no_such_table_here").await,
        attome_types::AppError::Internal(_)
    ));
}

/// A word that nobody uses is taken for a word half typed, one with a slip in
/// it, or a long one with two. Mostly it is none of those but about something
/// that is not there, and a title that only shares some of its letters is no
/// answer then.
#[tokio::test]
async fn a_misspelt_word_finds_what_was_meant_and_no_look_alike() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_spelling_{}", Uuid::now_v7().simple());
    let mut titles = HashMap::new();
    for title in [
        "Gulf Falcon Logistics",
        "Acme Trading",
        "Al-Khalifa Maintenance",
        "Bearer Token",
        "Legal activities",
        "مؤسسة الخليج للمقاولات",
    ] {
        let record_id = Uuid::now_v7();
        let row = project(title, None, "", Vec::new());
        upsert_row(&db, &entity, record_id, &row, None, None, None)
            .await
            .expect("seed a title");
        titles.insert(record_id, title);
    }
    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);

    for (typed, meant) in [
        // A letter left out, one too many, one wrong, two swapped.
        ("falcn", Some("Gulf Falcon Logistics")),
        ("falconn", Some("Gulf Falcon Logistics")),
        ("falkon", Some("Gulf Falcon Logistics")),
        ("falcno", Some("Gulf Falcon Logistics")),
        ("acne", Some("Acme Trading")),
        // And in a plural.
        ("falcns", Some("Gulf Falcon Logistics")),
        // Half typed.
        ("logis", Some("Gulf Falcon Logistics")),
        // Two slips.
        ("maintanence", Some("Al-Khalifa Maintenance")),
        ("al-khalfa", Some("Al-Khalifa Maintenance")),
        ("الخليح", Some("مؤسسة الخليج للمقاولات")),
        // With another article than the title has.
        ("المقاولت", Some("مؤسسة الخليج للمقاولات")),
        // Not there.
        ("tokyo", None),
        ("linguistics", None),
        ("lego", None),
        ("فلامنكو", None),
        // Signs that would break a pattern say nothing.
        ("(falc[", Some("Gulf Falcon Logistics")),
        (r"lego\*(", None),
    ] {
        let leg = MisspeltWordLeg {
            number: 0,
            normalized_word: normalize_ar(typed),
        };
        let found: Vec<&str> = run_leg(&db, &leg, &vis, &entity)
            .await
            .iter()
            .map(|record_id| titles[record_id])
            .collect();
        assert_eq!(found, Vec::from_iter(meant), "{typed:?}");
    }
}

/// A title is found by how it begins, letter by letter: a sign that would mean
/// something in a pattern is only itself.
#[tokio::test]
async fn a_title_is_found_by_how_it_begins() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_begins_{}", Uuid::now_v7().simple());
    let mut titles = HashMap::new();
    for title in [
        "50% off pumps",
        "50 euro voucher",
        "a_b tape",
        "acb tape",
        "Customer service desk",
        "مؤسسة الخليج للمقاولات",
    ] {
        let record_id = Uuid::now_v7();
        let row = project(title, None, "", Vec::new());
        upsert_row(&db, &entity, record_id, &row, None, None, None)
            .await
            .expect("seed a search index row");
        titles.insert(record_id, title);
    }
    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);
    for (typed, meant) in [
        ("50", &["50 euro voucher", "50% off pumps"][..]),
        ("50%", &["50% off pumps"]),
        ("a_", &["a_b tape"]),
        ("a", &["a_b tape", "acb tape"]),
        ("CUSTOMER serv", &["Customer service desk"]),
        ("service", &[]),
        ("%", &[]),
        ("مؤسس", &["مؤسسة الخليج للمقاولات"]),
    ] {
        let leg = PrefixLeg {
            normalized_query: normalize_ar(typed),
        };
        let mut found: Vec<&str> = run_leg(&db, &leg, &vis, &entity)
            .await
            .iter()
            .map(|record_id| titles[record_id])
            .collect();
        found.sort_unstable();
        assert_eq!(found, meant, "{typed:?}");
    }
}

/// **The permission assertion.** A caller with no privilege on the entity gets
/// zero rows from every leg, for a record that plainly matches the query text.
///
/// This is what the whole `push_leg`/census design exists to guarantee, and
/// asserting it against a real database is the only way to know the generated
/// fragment actually filters rather than merely being present in the string.
#[tokio::test]
async fn a_caller_with_no_privilege_gets_nothing_from_any_leg() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_legs_{}", Uuid::now_v7().simple());
    seed_row(&db, &entity, None).await;

    // An empty access map means "holds no read privilege on any entity" —
    // no share is of an entity the caller may read, and no entity is open.
    let c = ctx(false, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);
    assert!(!vis.is_unfiltered());

    // The legs and queries `every_leg_executes_as_admin` proves find the row.
    for (leg, what) in legs_that_find_it() {
        let found = run_leg(&db, leg.as_ref(), &vis, &entity).await;
        assert!(
            found.is_empty(),
            "leg '{}' ({what}) returned {found:?} to a caller holding no read \
             privilege on the entity — this is the disclosure the fragment \
             exists to prevent",
            leg.id()
        );
    }
}

/// Words that must stand together do not match when they stand apart, or the
/// other way round. Without this a quoted search is an ordinary one.
#[tokio::test]
async fn words_in_order_must_stand_together() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_legs_{}", Uuid::now_v7().simple());
    let record_id = seed_row(&db, &entity, None).await;
    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);

    for (query, together) in [
        ("BH-204", true),
        ("depot BH-204", true),
        ("204 BH", false),
        ("invoice hidd", false),
    ] {
        let in_order = LexicalLeg::in_order(&index_text(query));
        let found = run_leg(&db, &in_order, &vis, &entity).await;
        assert_eq!(found.contains(&record_id), together, "{query:?} in order");
        let anywhere = LexicalLeg::all_words(&index_text(query));
        let found = run_leg(&db, &anywhere, &vis, &entity).await;
        assert!(found.contains(&record_id), "{query:?} in any order");
    }
}

/// Which words stand together is kept with a row only for the beginning of a
/// long text. Its passages say it for the rest, to the same people. A passage
/// from the timeline of a record is not the record's own text.
#[tokio::test]
async fn words_in_order_are_found_far_back_in_a_long_text() {
    const NONE: [Uuid; 0] = [];
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_legs_{}", Uuid::now_v7().simple());
    let record_id = Uuid::now_v7();
    let last = "The harbour crane is repaired in spring.";
    let text = format!("{} {last}", "The rent of the depot is paid. ".repeat(3_000));
    let row = project("Lease", None, &text, Vec::new());
    upsert_row(&db, &entity, record_id, &row, None, None, None)
        .await
        .expect("seed a long text");
    let everyone = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&everyone, &HashMap::new(), &HashSet::new(), None);
    let find = async |query: &str| {
        let leg = LexicalLeg::in_order(&index_text(query));
        run_leg(&db, &leg, &vis, &entity).await
    };
    let seed_passage = async |source_entity: &str, source_id: Uuid, text: &str| {
        sqlx::query(
            "INSERT INTO record_chunk (entity_logicalname, record_id, source_entity, source_id, \
                                       ordinal, text_display, tsv) \
             VALUES ($1, $2, $3, $4, 0, $5, to_tsvector('attome_search', $6))",
        )
        .bind(&entity)
        .bind(record_id)
        .bind(source_entity)
        .bind(source_id)
        .bind(text)
        .bind(index_text(text))
        .execute(&db)
        .await
        .expect("seed a passage");
    };

    let every_word = LexicalLeg::all_words(&index_text("harbour crane spring"));
    assert_eq!(
        run_leg(&db, &every_word, &vis, &entity).await,
        [record_id],
        "its row has every word"
    );
    assert_eq!(
        find("harbour crane").await,
        NONE,
        "and not which are together"
    );
    seed_passage("note", Uuid::now_v7(), last).await;
    assert_eq!(find("harbour crane").await, NONE);
    seed_passage(&entity, record_id, last).await;
    assert_eq!(find("harbour crane").await, [record_id]);
    assert_eq!(find("crane harbour").await, NONE);
    assert_eq!(find("the rent of the depot").await, [record_id]);

    let nobody = ctx(false, Vec::new());
    let vis = PolymorphicVisibility::new(&nobody, &HashMap::new(), &HashSet::new(), None);
    let leg = LexicalLeg::in_order(&index_text("harbour crane"));
    assert_eq!(run_leg(&db, &leg, &vis, &entity).await, NONE);
}

/// The BusinessUnit fast tier admits an org-matched row — and only when the
/// caller's depth on that entity is actually BusinessUnit.
#[tokio::test]
async fn the_fast_tier_admits_an_org_match_at_business_unit_depth() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_legs_{}", Uuid::now_v7().simple());
    let org = Uuid::now_v7();
    let entity_ref = Uuid::now_v7();
    let record_id = seed_row(&db, &entity, Some(org)).await;

    let tier = attome_security::FastTierColumns {
        organization_ref: "t.organization_ref",
    };
    let leg = PrefixLeg {
        normalized_query: "acme".into(),
    };

    // BusinessUnit depth + the row's own org in the caller's set: admitted.
    let bu = ctx(false, vec![org]);
    let mut map = HashMap::new();
    map.insert(entity.clone(), (entity_ref, AccessLevel::BusinessUnit));
    let vis = PolymorphicVisibility::new(&bu, &map, &HashSet::new(), Some(tier));
    assert!(
        run_leg(&db, &leg, &vis, &entity).await.contains(&record_id),
        "a BU-depth caller whose org matches the row must see it"
    );

    // Same caller, same org, but Team depth: the tier must not fire, and with
    // no share row there is nothing else to admit it.
    let mut team_map = HashMap::new();
    team_map.insert(entity.clone(), (entity_ref, AccessLevel::Team));
    let team_vis = PolymorphicVisibility::new(&bu, &team_map, &HashSet::new(), Some(tier));
    assert!(
        run_leg(&db, &leg, &team_vis, &entity).await.is_empty(),
        "the fast tier is gated on BusinessUnit depth — a Team-depth caller \
         must fall through to the share checks and find nothing"
    );

    // BU depth but a DIFFERENT org: not admitted.
    let other_org = ctx(false, vec![Uuid::now_v7()]);
    let other_vis = PolymorphicVisibility::new(&other_org, &map, &HashSet::new(), Some(tier));
    assert!(
        run_leg(&db, &leg, &other_vis, &entity).await.is_empty(),
        "the tier must match the row's own organization, not merely exist"
    );
}

// ── The fused statement (TODO-012's second half) ─────────────────────────────

/// The fused phase must **execute**, return RRF-ordered rows, and carry its
/// per-leg counts back in one round trip.
///
/// The unit tests assert the statement's shape; only this catches a planner
/// error, a type mismatch in the `jsonb_object_agg`, or a window function used
/// where PostgreSQL will not accept one.
#[tokio::test]
async fn the_fused_phase_executes_and_returns_ranked_rows() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_fuse_{}", Uuid::now_v7().simple());
    let record_id = seed_row(&db, &entity, None).await;

    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);

    // Queries chosen so several legs match the same row — which is the case
    // RRF exists for, and the case a single-leg test would never exercise.
    let owned: Vec<Box<dyn SqlLeg>> = vec![
        Box::new(ExactKeyLeg {
            normalized_query: "inv-9001".into(),
        }),
        Box::new(PrefixLeg {
            normalized_query: "acme".into(),
        }),
        Box::new(LexicalLeg::all_words(&index_text("invoice"))),
        Box::new(FuzzyLeg {
            normalized_query: "acme trading llc".into(),
            ..FuzzyLeg::default()
        }),
    ];
    let refs: Vec<&dyn SqlLeg> = owned.iter().map(|l| l.as_ref()).collect();

    let mut qb = attome_search::build_phase(
        &refs,
        attome_search::LegPhase::Immediate,
        &vis,
        "t.entity_logicalname",
        "t.record_id",
        50,
    )
    .expect("Stage 1 has immediate legs");

    let rows: Vec<(Uuid, String, f64, Vec<String>, serde_json::Value)> = qb
        .build_query_as()
        .fetch_all(&db)
        .await
        .expect("the fused statement must execute");

    let ours = rows
        .iter()
        .find(|(id, _, _, _, _)| *id == record_id)
        .unwrap_or_else(|| panic!("the seeded row must be found; got {} rows", rows.len()));

    let (_, found_entity, rrf, matched_legs, leg_counts) = ours;
    assert_eq!(found_entity, &entity);
    assert!(*rrf > 0.0, "RRF must be positive");
    assert!(
        matched_legs.len() >= 2,
        "several legs should match this row — that is what RRF fuses: \
         {matched_legs:?}"
    );

    // The per-leg counts survive the grouping and come back in the same round
    // trip, which is what lets a caller report `degraded[]` without a second
    // statement.
    let per_leg =
        attome_search::interpret_counts(&refs, attome_search::LegPhase::Immediate, leg_counts);
    assert_eq!(per_leg.len(), 4, "every leg must be accounted for");
    assert!(
        per_leg
            .values()
            .all(|c| *c == attome_search::Completeness::Complete),
        "one seeded row is nowhere near any ceiling: {per_leg:?}"
    );
}

/// Fusing must not become a way to lose the permission filter. A narrowed
/// caller gets nothing from the fused statement, exactly as from each leg
/// individually — a `UNION ALL` of unguarded legs would be a disclosure with a
/// very tidy execution plan.
#[tokio::test]
async fn the_fused_phase_returns_nothing_to_a_caller_with_no_privilege() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_fuse_{}", Uuid::now_v7().simple());
    seed_row(&db, &entity, None).await;

    let c = ctx(false, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);

    let owned = legs_that_find_it();
    let refs: Vec<&dyn SqlLeg> = owned.iter().map(|(l, _)| l.as_ref()).collect();
    for phase in [LegPhase::Immediate, LegPhase::Closest, LegPhase::Spelling] {
        let mut qb = attome_search::build_phase(
            &refs,
            phase,
            &vis,
            "t.entity_logicalname",
            "t.record_id",
            50,
        )
        .expect("each phase has legs");

        let rows: Vec<(Uuid, String, f64, Vec<String>, serde_json::Value)> = qb
            .build_query_as()
            .fetch_all(&db)
            .await
            .expect("the fused statement must execute");

        assert!(
            !rows.iter().any(|(_, e, _, _, _)| e == &entity),
            "a caller holding no read privilege must get nothing from the \
             fused {phase:?} statement, not merely from each leg in isolation"
        );
    }
}

/// Someone who pastes a number wants the record it names. Records that mention
/// it are found too, and come after, however many lists they are in.
#[tokio::test]
async fn the_record_a_number_names_comes_first() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_fuse_{}", Uuid::now_v7().simple());
    let named = Uuid::now_v7();
    let row = project(
        "Compressor service",
        None,
        "Yearly service.",
        vec![attome_search::corpus::identifier_key("SRV-7731")],
    );
    upsert_row(&db, &entity, named, &row, None, None, None)
        .await
        .expect("the record with the number");
    let mut mentions = Vec::new();
    for n in 0..5 {
        let id = Uuid::now_v7();
        let row = project(
            &format!("SRV-7731 visit {n}"),
            None,
            "Report for SRV-7731.",
            Vec::new(),
        );
        upsert_row(&db, &entity, id, &row, None, None, None)
            .await
            .expect("a record that mentions it");
        mentions.push(id);
    }

    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);
    let query = "SRV-7731";
    let owned = legs_for(
        &attome_search::route(query, Audience::Human),
        &QueryForms {
            text: query,
            normalized: &normalize_ar(query),
            stemmed: &index_text(query),
            synonyms: &[],
            phone: None,
        },
    );
    let refs: Vec<&dyn SqlLeg> = owned.iter().map(|l| l.as_ref()).collect();
    let mut qb = attome_search::build_phase(
        &refs,
        LegPhase::Immediate,
        &vis,
        "t.entity_logicalname",
        "t.record_id",
        50,
    )
    .expect("an identifier has immediate legs");
    let rows: Vec<(Uuid, String, f64, Vec<String>, serde_json::Value)> = qb
        .build_query_as()
        .fetch_all(&db)
        .await
        .expect("the fused statement must execute");
    let found: Vec<Uuid> = rows
        .iter()
        .filter(|(_, e, ..)| e == &entity)
        .map(|(id, ..)| *id)
        .collect();
    assert_eq!(found.first(), Some(&named), "{rows:?}");
    assert!(
        mentions.iter().all(|id| found.contains(id)),
        "the records that mention it are found as well: {rows:?}"
    );
}

/// A25-T12: a name typed in the other script finds the record. The row is
/// indexed as the corpus indexes a title (`translit_keys`), and the query is
/// looked up as search looks it up (`translit_query_key`): `Abdullah` finds
/// `عبدالله الأحمد`, and a different name does not.
#[tokio::test]
async fn transliterated_name_found() {
    let db = skip_if_no_db!(test_db().await);
    let entity = format!("test_translit_{}", Uuid::now_v7().simple());
    let record_id = Uuid::now_v7();
    let title = "عبدالله الأحمد";
    let keys: Vec<String> = attome_search::corpus::translit_keys(title)
        .iter()
        .map(|k| normalize_ar(k))
        .collect();
    sqlx::query(
        "INSERT INTO search_index             (corpus, entity_logicalname, record_id, title, title_norm,              body_display, body_indexed, exact_keys, tsv)          VALUES ('record', $1, $2, $3, $4, '', '', $5, to_tsvector('attome_search', $4))",
    )
    .bind(&entity)
    .bind(record_id)
    .bind(title)
    .bind(normalize_ar(title))
    .bind(&keys)
    .execute(&db)
    .await
    .expect("seed a search index row");

    let c = ctx(true, Vec::new());
    let vis = PolymorphicVisibility::new(&c, &HashMap::new(), &HashSet::new(), None);
    let leg_for = |query: &str| TranslitKeyLeg {
        key: attome_search::corpus::translit_query_key(&normalize_ar(query))
            .unwrap_or_else(|| panic!("{query} has a transliteration key")),
    };
    for query in ["Abdullah", "abdallah", "Abd Allah"] {
        let found = run_leg(&db, &leg_for(query), &vis, &entity).await;
        assert_eq!(found, vec![record_id], "{query}");
    }
    let found = run_leg(&db, &leg_for("Khalid"), &vis, &entity).await;
    assert!(found.is_empty(), "another name finds nothing: {found:?}");
}
