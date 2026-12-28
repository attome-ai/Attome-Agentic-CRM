//! What a person may see, looked for part by part, against a real database
//! (TODO-053).
//!
//! **The only assertion that matters is that the parts are the whole.** A
//! search looks for each part of what the caller may see with a select of its
//! own (`PolymorphicVisibility::parts`), because that is quick for somebody who
//! may open a few records of many; elsewhere the same rule is one condition
//! asked of each row (`PolymorphicVisibility::push`). A part too wide shows
//! somebody a record that is not theirs. A part too narrow keeps one of their
//! own from them, and that looks like a bad search and not like a wrong
//! permission. So a record for every way a person can stand to one goes
//! through all the forms, and through the rule as it is written down here.
//!
//! ```powershell
//! $env:DATABASE_URL = "postgres://postgres:<pw>@localhost:5556/attomedb_test"
//! cargo test -p attome-search --test visibility_parts
//! ```

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_db::DbPool;
use attome_search::legs::stage1::LexicalLeg;
use attome_search::{SqlLeg, push_leg};
use attome_security::rls::FastTierColumns;
use attome_security::visibility::{Part, PolymorphicVisibility};
use attome_server::security::{AccessLevel, SecurityContext};
use attome_testkit::skip_if_no_db;
use sqlx::postgres::PgPoolOptions;
use sqlx::{Postgres, QueryBuilder};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

const ENTITY: &str = "t.entity_logicalname";
const RECORD: &str = "t.record_id";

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

/// Whom a record is shared with, or kept from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Who {
    Nobody,
    Caller,
    TheirTeam,
    /// Somebody who reports to the caller: they see what those see, and are
    /// not kept from what those are kept from.
    TheirSubordinate,
    Stranger,
}

const ANYBODY: [Who; 5] = [
    Who::Nobody,
    Who::Caller,
    Who::TheirTeam,
    Who::TheirSubordinate,
    Who::Stranger,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Organization {
    None,
    Theirs,
    Another,
}

/// One way that a caller can stand to a record.
#[derive(Debug, Clone, Copy)]
struct Case {
    /// Their role's access to the entity. `None`: no right to read it at all.
    level: Option<AccessLevel>,
    /// The whole entity is shared with them.
    whole: bool,
    organization: Organization,
    shared_with: Who,
    kept_from: Who,
}

impl Case {
    /// The rule. `by_organization`: whether the statement can see a record's
    /// organization, and the caller has one.
    fn may_be_seen(&self, by_organization: bool) -> bool {
        let Some(level) = self.level else {
            return false;
        };
        let let_in = self.whole
            || matches!(
                self.shared_with,
                Who::Caller | Who::TheirTeam | Who::TheirSubordinate
            )
            || (by_organization
                && level == AccessLevel::BusinessUnit
                && self.organization == Organization::Theirs);
        let kept_out = matches!(self.kept_from, Who::Caller | Who::TheirTeam);
        level == AccessLevel::Global || (let_in && !kept_out)
    }
}

/// A record for every case, all with the same word that nothing else has.
struct World {
    word: String,
    records: BTreeMap<Uuid, Case>,
    /// Name, id and access of each entity.
    entities: Vec<(String, Uuid, Option<AccessLevel>, bool)>,
    caller: Caller,
}

/// A row of `record_share`.
struct Share {
    record: Uuid,
    entity_ref: Uuid,
    principal_type: i16,
    principal: Uuid,
    capability: i16,
}

/// Who asks. The records are for the second of each list, so that no form gets
/// away with looking at the first.
struct Caller {
    user: Uuid,
    organizations: Vec<Uuid>,
    teams: Vec<Uuid>,
    subordinates: Vec<Uuid>,
}

impl Caller {
    fn context(&self) -> SecurityContext {
        let mut built = SecurityContext::human(self.user, Default::default());
        built.accessible_org_ids = self.organizations.clone();
        built.team_ids = self.teams.clone();
        built.subordinate_user_ids = self.subordinates.clone();
        built.role_ids = None;
        built
    }
}

async fn world(db: &DbPool) -> World {
    let run = Uuid::now_v7().simple().to_string();
    // Letters only, so that it stays one word.
    let word: String = run
        .chars()
        .map(|digit| char::from(b'a' + digit.to_digit(16).unwrap() as u8))
        .collect();
    let two = || vec![Uuid::now_v7(), Uuid::now_v7()];
    let caller = Caller {
        user: Uuid::now_v7(),
        organizations: two(),
        teams: two(),
        subordinates: two(),
    };

    let mut entities = Vec::new();
    let mut records = BTreeMap::new();
    let mut rows: (Vec<String>, Vec<Uuid>, Vec<Option<Uuid>>) = Default::default();
    let mut shares = Vec::new();
    let levels = [
        None,
        Some(AccessLevel::None),
        Some(AccessLevel::Team),
        Some(AccessLevel::BusinessUnit),
        Some(AccessLevel::Global),
    ];
    for (nth, level) in levels.into_iter().enumerate() {
        for whole in [false, true] {
            let entity = format!("test_part_{run}_{nth}_{whole}");
            let entity_ref: Uuid = sqlx::query_scalar(
                "INSERT INTO entity_info (logicalname, name, owner_layer) \
                 VALUES ($1, $1, 'project') RETURNING id",
            )
            .bind(&entity)
            .fetch_one(db)
            .await
            .expect("register entity");
            for organization in [
                Organization::None,
                Organization::Theirs,
                Organization::Another,
            ] {
                for shared_with in ANYBODY {
                    for kept_from in ANYBODY {
                        let record = Uuid::now_v7();
                        records.insert(
                            record,
                            Case {
                                level,
                                whole,
                                organization,
                                shared_with,
                                kept_from,
                            },
                        );
                        rows.0.push(entity.clone());
                        rows.1.push(record);
                        rows.2.push(match organization {
                            Organization::None => None,
                            Organization::Theirs => Some(caller.organizations[1]),
                            Organization::Another => Some(Uuid::now_v7()),
                        });
                        // To view, to act, and not at all.
                        let grant = i16::from(records.len() % 2 == 0);
                        for (who, capability) in [(shared_with, grant), (kept_from, 2)] {
                            let (principal_type, principal) = match who {
                                Who::Nobody => continue,
                                Who::Caller => (0, caller.user),
                                Who::TheirTeam => (1, caller.teams[1]),
                                Who::TheirSubordinate => (0, caller.subordinates[1]),
                                Who::Stranger => (0, Uuid::now_v7()),
                            };
                            shares.push(Share {
                                record,
                                entity_ref,
                                principal_type,
                                principal,
                                capability,
                            });
                        }
                    }
                }
            }
            entities.push((entity, entity_ref, level, whole));
        }
    }
    sqlx::query(&format!(
        "INSERT INTO search_index \
            (corpus, entity_logicalname, record_id, title, title_norm, body_display, \
             body_indexed, tsv, organization_ref) \
         SELECT 'record', u.entity, u.id, u.title_indexed, u.title_indexed, '', u.body_indexed, \
                {}, u.organization \
           FROM (SELECT r.*, $4::text AS title_indexed, ''::text AS body_indexed \
                   FROM UNNEST($1::text[], $2::uuid[], $3::uuid[]) \
                     AS r(entity, id, organization)) AS u",
        attome_search::TSV_SQL
    ))
    .bind(&rows.0)
    .bind(&rows.1)
    .bind(&rows.2)
    .bind(attome_search::index_text(&word))
    .execute(db)
    .await
    .expect("seed the records");
    QueryBuilder::<Postgres>::new(
        "INSERT INTO record_share \
            (record_id, entity_ref, principal_type, principal_id, capability) ",
    )
    .push_values(shares, |mut row, share| {
        row.push_bind(share.record)
            .push_bind(share.entity_ref)
            .push_bind(share.principal_type)
            .push_bind(share.principal)
            .push_bind(share.capability);
    })
    .build()
    .execute(db)
    .await
    .expect("seed the shares");
    World {
        word,
        records,
        entities,
        caller,
    }
}

impl World {
    /// The caller's access to the entities at these places.
    fn access(&self, places: &[usize]) -> (HashMap<String, (Uuid, AccessLevel)>, HashSet<Uuid>) {
        let entities = || places.iter().map(|place| &self.entities[*place]);
        (
            entities()
                .filter_map(|(name, id, level, _)| Some((name.clone(), (*id, (*level)?))))
                .collect(),
            entities()
                .filter(|(.., whole)| *whole)
                .map(|(_, id, ..)| *id)
                .collect(),
        )
    }

    /// The records of these entities that the rule lets the caller see.
    fn theirs(&self, places: &[usize], by_organization: bool) -> Vec<Uuid> {
        let entities: Vec<_> = places
            .iter()
            .map(|place| (self.entities[*place].2, self.entities[*place].3))
            .collect();
        self.records
            .iter()
            .filter(|(_, case)| entities.contains(&(case.level, case.whole)))
            .filter(|(_, case)| case.may_be_seen(by_organization))
            .map(|(record, _)| *record)
            .collect()
    }

    /// The records a statement over them finds, in order. One that it finds
    /// twice is there twice.
    async fn found(
        &self,
        db: &DbPool,
        push: impl FnOnce(&mut QueryBuilder<'_, Postgres>, &dyn SqlLeg),
    ) -> Vec<Uuid> {
        let leg = LexicalLeg::all_words(&attome_search::index_text(&self.word));
        let mut qb: QueryBuilder<Postgres> = QueryBuilder::new("");
        push(&mut qb, &leg);
        let mut found: Vec<Uuid> = qb
            .build_query_scalar()
            .fetch_all(db)
            .await
            .expect("the statement must execute");
        found.sort();
        found
    }

    /// Runs every form of the check for this caller and compares what each
    /// finds with what the rule says.
    async fn compare(
        &self,
        db: &DbPool,
        caller: &SecurityContext,
        places: &[usize],
        tier: Option<FastTierColumns<'static>>,
    ) -> Vec<Part> {
        let (access, whole) = self.access(places);
        let vis = PolymorphicVisibility::new(caller, &access, &whole, tier);
        let by_organization = tier.is_some() && !caller.accessible_org_ids.is_empty();
        let theirs = self.theirs(places, by_organization);

        let row_by_row = self
            .found(db, |qb, leg| {
                leg.push_candidates(qb);
                vis.push(qb, ENTITY, RECORD);
            })
            .await;
        let in_parts = self
            .found(db, |qb, leg| push_leg(qb, leg, &vis, ENTITY, RECORD))
            .await;
        let in_any_part = self
            .found(db, |qb, leg| {
                leg.push_candidates(qb);
                vis.push_any_part(qb, ENTITY, RECORD);
            })
            .await;
        for (form, found) in [
            ("row by row", row_by_row),
            ("in parts", in_parts),
            ("in any part", in_any_part),
        ] {
            let cases = |these: &[Uuid], but_not: &[Uuid]| -> Vec<Case> {
                these
                    .iter()
                    .filter(|record| !but_not.contains(record))
                    .map(|record| self.records[record])
                    .collect()
            };
            assert!(
                found == theirs,
                "{form}, entities {places:?}: {} found and {} theirs\n\
                 not theirs: {:#?}\nkept from them: {:#?}",
                found.len(),
                theirs.len(),
                cases(&found, &theirs),
                cases(&theirs, &found),
            );
        }
        vis.parts()
    }

    async fn clear(&self, db: &DbPool) {
        let names: Vec<&str> = self
            .entities
            .iter()
            .map(|(name, ..)| name.as_str())
            .collect();
        let _ = sqlx::query("DELETE FROM search_index WHERE entity_logicalname = ANY($1)")
            .bind(names)
            .execute(db)
            .await;
    }
}

const BY_ORGANIZATION: Option<FastTierColumns<'static>> = Some(FastTierColumns {
    organization_ref: "t.organization_ref",
});

/// Everybody sees the same records whichever way they are looked for, no record
/// twice, and exactly those the rule gives them.
#[tokio::test]
async fn the_parts_of_what_a_caller_may_see_are_all_of_it() {
    let db = skip_if_no_db!(test_db().await);
    let world = world(&db).await;
    let caller = &world.caller.context();
    let all: Vec<usize> = (0..world.entities.len()).collect();

    // Somebody who reads some entities by role, some by organization and of
    // others what is shared with them, as most people do.
    let parts = world.compare(&db, caller, &all, BY_ORGANIZATION).await;
    assert_eq!(parts, [Part::Shared, Part::Open]);
    // Where a statement does not know the organization of a record.
    world.compare(&db, caller, &all, None).await;
    // Somebody of no organization.
    let mut of_none = world.caller.context();
    of_none.accessible_org_ids.clear();
    world.compare(&db, &of_none, &all, BY_ORGANIZATION).await;

    // Each entity by itself, so with only the parts that it has.
    let mut seen = HashSet::new();
    for place in all.iter().copied() {
        let parts = world.compare(&db, caller, &[place], BY_ORGANIZATION).await;
        seen.insert(parts.len());
        seen.extend(parts.contains(&Part::Open).then_some(10));
        seen.extend(parts.contains(&Part::Shared).then_some(20));
    }
    assert_eq!(seen, HashSet::from([1, 2, 10, 20]));
    world.clear(&db).await;
}

/// With no right to read anything there are no records, shared or not. An
/// administrator has all of them.
#[tokio::test]
async fn no_access_finds_nothing_and_an_administrator_everything() {
    let db = skip_if_no_db!(test_db().await);
    let world = world(&db).await;
    let mut caller = world.caller.context();
    world.compare(&db, &caller, &[], BY_ORGANIZATION).await;

    caller.is_admin = true;
    let nothing = HashMap::new();
    let none = HashSet::new();
    let vis = PolymorphicVisibility::new(&caller, &nothing, &none, BY_ORGANIZATION);
    let found = world
        .found(&db, |qb, leg| push_leg(qb, leg, &vis, ENTITY, RECORD))
        .await;
    assert_eq!(found.len(), world.records.len());
    world.clear(&db).await;
}
