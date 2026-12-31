//! Forecast cells (roadmap D11-T2): for every open forecast period, each
//! open deal closing in it adds its amount to a cell for its owner and its
//! forecast category (set on the deal, else taken from its stage), and the
//! owner's cells roll up through every position the owner holds and all
//! the positions above it. A cell's node is `user:{id}`, `team:{id}` for the
//! deals a team owns, or `position:{id}`.
//!
//! [`rollup`] is the pure part. [`run`] works out every open period again,
//! nightly:
//!
//! - `pipeline_amount` is what the deals come to. `adjusted_amount` is what a
//!   person said instead and is never touched here: it is empty until
//!   somebody changes the amount, so an amount nobody changed follows the
//!   deals.
//! - A cell belongs to the unit of its person, a position's to the unit of
//!   whoever holds it, so a manager who sees their unit sees its forecast.
//! - `quota` is the revenue target of the person or position for a time
//!   inside the period (`sales_quota`). A target of a longer time, a year's
//!   in a quarter, is not divided and does not count.
//! - Each cell is kept once a week as a snapshot.
//!
//! Only a cell that changes gets a new row version: somebody who has the
//! forecast open can still save in the morning.
//!
//! A viewer who cannot read every deal under a node is shown a live sum of
//! the deals they can read instead of the stored cell; that read-time path
//! uses the generic query engine and is not part of this module.

use std::collections::{BTreeMap, HashMap, HashSet};

use attome_db::DbPool;
use attome_types::AppError;
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use rust_decimal::Decimal;
use uuid::Uuid;

use crate::opportunity_lines::dec;

/// One deal's contribution.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DealAmount {
    pub owner: Owner,
    pub category: Uuid,
    pub amount: Decimal,
}

/// Whose a deal is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Owner {
    Person(Uuid),
    Team(Uuid),
}

/// `(node_key, category)` to amount.
pub type Cells = BTreeMap<(String, Uuid), Decimal>;

/// Sums deals per owner and category, then up the position tree.
/// `positions_of` is each user's positions; `parent_of` each position's
/// parent. A cycle in the tree is walked at most once per position.
pub fn rollup(
    deals: &[DealAmount],
    positions_of: &HashMap<Uuid, Vec<Uuid>>,
    parent_of: &HashMap<Uuid, Uuid>,
) -> Cells {
    let mut cells = Cells::new();
    for deal in deals {
        let person = match deal.owner {
            Owner::Person(id) => id,
            Owner::Team(id) => {
                *cells
                    .entry((format!("team:{id}"), deal.category))
                    .or_default() += deal.amount;
                continue;
            }
        };
        *cells
            .entry((format!("user:{person}"), deal.category))
            .or_default() += deal.amount;
        let mut seen = HashSet::new();
        for start in positions_of
            .get(&person)
            .map(Vec::as_slice)
            .unwrap_or_default()
        {
            let mut at = Some(*start);
            while let Some(position) = at {
                if !seen.insert(position) {
                    break;
                }
                *cells
                    .entry((format!("position:{position}"), deal.category))
                    .or_default() += deal.amount;
                at = parent_of.get(&position).copied();
            }
        }
    }
    cells
}

/// The Monday of `day`'s week.
pub fn week_of(day: NaiveDate) -> NaiveDate {
    day - chrono::Duration::days(i64::from(day.weekday().num_days_from_monday()))
}

/// What one run did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ForecastRun {
    pub periods: u64,
    pub cells: u64,
    pub snapshots: u64,
}

type PeriodRow = (Uuid, NaiveDate, NaiveDate);

/// The people, the positions they hold and the units they belong to.
#[derive(Debug, Default)]
struct Staff {
    /// Each person's positions.
    positions_of: HashMap<Uuid, Vec<Uuid>>,
    /// Each position's parent.
    parent_of: HashMap<Uuid, Uuid>,
    /// Each position's name.
    name_of: HashMap<Uuid, String>,
    /// The unit of whoever holds the position. Somebody who left is asked
    /// last; between two holders the first one decides.
    unit_of_position: HashMap<Uuid, Uuid>,
}

async fn staff(db: &DbPool) -> Result<Staff, AppError> {
    let mut staff = Staff::default();
    let held: Vec<(Uuid, Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT m.user_ref, m.position_ref, u.organization_ref \
           FROM user_account_mm_position m JOIN user_account u ON u.id = m.user_ref \
          WHERE m.is_deleted = false ORDER BY u.is_active DESC, m.created_at, m.id",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    for (person, position, unit) in held {
        staff.positions_of.entry(person).or_default().push(position);
        if let Some(unit) = unit {
            staff.unit_of_position.entry(position).or_insert(unit);
        }
    }
    let positions: Vec<(Uuid, String, Option<Uuid>)> = sqlx::query_as(
        "SELECT id, name, parent_position_ref FROM position WHERE is_deleted = false",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    for (position, name, parent) in positions {
        staff.name_of.insert(position, name);
        if let Some(parent) = parent {
            staff.parent_of.insert(position, parent);
        }
    }
    Ok(staff)
}

/// The revenue targets for a time inside a period.
#[derive(Debug, Default)]
struct Targets {
    of_person: HashMap<Uuid, Decimal>,
    /// By what a target names its position with, in lower case: its id or
    /// its name.
    of_position: HashMap<String, Decimal>,
}

impl Targets {
    fn of(&self, node: Node, staff: &Staff) -> Option<Decimal> {
        match node {
            Node::Person(id) => self.of_person.get(&id).copied(),
            Node::Team(_) => None,
            Node::Position(id) => {
                let named = staff
                    .name_of
                    .get(&id)
                    .map(|name| name.trim().to_lowercase());
                let found: Vec<Decimal> = [Some(id.to_string()), named]
                    .into_iter()
                    .flatten()
                    .filter_map(|key| self.of_position.get(&key).copied())
                    .collect();
                (!found.is_empty()).then(|| found.into_iter().sum())
            }
        }
    }
}

async fn targets(db: &DbPool, starts: NaiveDate, ends: NaiveDate) -> Result<Targets, AppError> {
    let mut targets = Targets::default();
    let kept: bool = sqlx::query_scalar("SELECT to_regclass('sales_quota') IS NOT NULL")
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
    if !kept {
        return Ok(targets);
    }
    let rows: Vec<(Option<Uuid>, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT user_ref, lower(btrim(position_key)), SUM(target)::text FROM sales_quota \
          WHERE (is_active IS NULL OR is_active = true) \
            AND COALESCE(measure, 'revenue') = 'revenue' \
            AND period_start::date >= $1 AND period_end::date <= $2 \
          GROUP BY 1, 2",
    )
    .bind(starts)
    .bind(ends)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    for (person, position, target) in rows {
        let Some(target) = dec(target.as_deref()) else {
            continue;
        };
        match (person, position) {
            (Some(person), _) => *targets.of_person.entry(person).or_default() += target,
            (None, Some(key)) if !key.is_empty() => {
                *targets.of_position.entry(key).or_default() += target;
            }
            _ => {}
        }
    }
    Ok(targets)
}

/// Whose amounts a cell holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Node {
    Person(Uuid),
    Team(Uuid),
    Position(Uuid),
}

impl Node {
    fn read(key: &str) -> Option<Self> {
        let (kind, id) = key.split_once(':')?;
        let id = Uuid::parse_str(id).ok()?;
        match kind {
            "user" => Some(Self::Person(id)),
            "team" => Some(Self::Team(id)),
            "position" => Some(Self::Position(id)),
            _ => None,
        }
    }
}

/// The cells of a period as columns, one entry per cell in each.
#[derive(Debug, Default)]
struct Worked {
    nodes: Vec<String>,
    categories: Vec<Uuid>,
    amounts: Vec<String>,
    owners: Vec<Option<Uuid>>,
    owner_types: Vec<i16>,
    units: Vec<Option<Uuid>>,
    quotas: Vec<Option<String>>,
}

/// The rows [`Worked`] is written as.
const WORKED: &str = "(SELECT n.node_key, n.category_ref, n.amount::numeric AS amount, n.owner_ref, \
         n.owner_type, n.unit_ref, n.quota::numeric AS quota \
    FROM unnest($2::text[], $3::uuid[], $4::text[], $5::uuid[], $6::smallint[], $7::uuid[], $8::text[]) \
      AS n(node_key, category_ref, amount, owner_ref, owner_type, unit_ref, quota)) w";

/// Recomputes every open period's cells.
pub async fn run(db: &DbPool, now: DateTime<Utc>) -> Result<ForecastRun, AppError> {
    let mut out = ForecastRun::default();
    let installed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns \
         WHERE table_name = 'opportunity' AND column_name = 'forecast_category_ref' \
           AND table_schema = ANY (current_schemas(false)))",
    )
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    if !installed {
        return Ok(out);
    }
    let periods: Vec<PeriodRow> = sqlx::query_as(
        "SELECT id, starts_on::date, ends_on::date FROM forecast_period \
         WHERE (is_active IS NULL OR is_active = true) AND COALESCE(status, 'open') = 'open' \
           AND starts_on IS NOT NULL AND ends_on IS NOT NULL",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    if periods.is_empty() {
        return Ok(out);
    }
    let staff = staff(db).await?;
    let week = week_of(now.date_naive());
    for period in periods {
        let (cells, snapshots) = recompute(db, &staff, period, week).await?;
        out.periods += 1;
        out.cells += cells;
        out.snapshots += snapshots;
    }
    Ok(out)
}

/// What the deals of a period come to, and the unit of each person who owns one.
async fn worked_out(
    db: &DbPool,
    staff: &Staff,
    (period, starts, ends): PeriodRow,
) -> Result<Worked, AppError> {
    type DealRow = (Uuid, i16, Option<Uuid>, Uuid, Option<String>);
    let rows: Vec<DealRow> = sqlx::query_as(
        "SELECT o.owner_ref, o.owner_type, u.organization_ref, \
                COALESCE(o.forecast_category_ref, s.forecast_category_ref), o.amount::text \
         FROM opportunity o \
         LEFT JOIN user_account u ON u.id = o.owner_ref AND o.owner_type = 0 \
         LEFT JOIN LATERAL (SELECT st.forecast_category_ref FROM opportunity_stage st \
             WHERE st.stage = o.stage AND (st.pipeline IS NULL OR st.pipeline = o.pipeline) \
               AND (st.is_active IS NULL OR st.is_active = true) \
             ORDER BY st.pipeline NULLS LAST LIMIT 1) s ON true \
         WHERE (o.is_active IS NULL OR o.is_active = true) AND o.owner_ref IS NOT NULL \
           AND o.close_date::date BETWEEN $1 AND $2 \
           AND COALESCE(o.forecast_category_ref, s.forecast_category_ref) IS NOT NULL",
    )
    .bind(starts)
    .bind(ends)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let mut unit_of_person: HashMap<Uuid, Uuid> = HashMap::new();
    let deals: Vec<DealAmount> = rows
        .into_iter()
        .map(|(owner, owner_type, unit, category, amount)| {
            if let Some(unit) = unit {
                unit_of_person.insert(owner, unit);
            }
            DealAmount {
                owner: if owner_type == 0 {
                    Owner::Person(owner)
                } else {
                    Owner::Team(owner)
                },
                category,
                amount: dec(amount.as_deref()).unwrap_or_default(),
            }
        })
        .collect();
    let mut cells = rollup(&deals, &staff.positions_of, &staff.parent_of);
    // What no longer carries any deal comes to nothing, rather than to what
    // it once was.
    let stored: Vec<(String, Uuid)> = sqlx::query_as(
        "SELECT node_key, category_ref FROM forecast_cell WHERE period_ref = $1 \
            AND (is_active IS NULL OR is_active = true) \
            AND node_key IS NOT NULL AND category_ref IS NOT NULL",
    )
    .bind(period)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    for cell in stored {
        cells.entry(cell).or_default();
    }
    let targets = targets(db, starts, ends).await?;
    let mut worked = Worked::default();
    for ((key, category), amount) in cells {
        // A cell somebody made under another name keeps what they wrote in it.
        let Some(node) = Node::read(&key) else {
            continue;
        };
        let (owner, owner_type, unit) = match node {
            Node::Person(id) => (Some(id), 0, unit_of_person.get(&id).copied()),
            Node::Team(id) => (Some(id), 1, None),
            Node::Position(id) => (None, 0, staff.unit_of_position.get(&id).copied()),
        };
        worked.nodes.push(key);
        worked.categories.push(category);
        worked.amounts.push(amount.to_string());
        worked.owners.push(owner);
        worked.owner_types.push(owner_type);
        worked.units.push(unit);
        worked
            .quotas
            .push(targets.of(node, staff).map(|target| target.to_string()));
    }
    Ok(worked)
}

/// Stores what a period comes to now; how many cells it has, and how many
/// were kept for the week.
async fn recompute(
    db: &DbPool,
    staff: &Staff,
    period: PeriodRow,
    week: NaiveDate,
) -> Result<(u64, u64), AppError> {
    let worked = worked_out(db, staff, period).await?;
    let (period, ..) = period;
    let mut tx = attome_db::tx::begin(db).await?;
    // A cell whose owner's unit is not known stays where it was.
    let changed = format!(
        "UPDATE forecast_cell c SET pipeline_amount = w.amount, quota = w.quota, \
                organization_ref = COALESCE(w.unit_ref, c.organization_ref), \
                modified_at = now(), row_version = c.row_version + 1 \
           FROM {WORKED} \
          WHERE c.period_ref = $1 AND c.node_key = w.node_key AND c.category_ref = w.category_ref \
            AND (c.is_active IS NULL OR c.is_active = true) \
            AND (c.pipeline_amount IS DISTINCT FROM w.amount OR c.quota IS DISTINCT FROM w.quota \
                 OR c.organization_ref IS DISTINCT FROM COALESCE(w.unit_ref, c.organization_ref))"
    );
    let added = format!(
        "INSERT INTO forecast_cell (period_ref, category_ref, node_key, owner_ref, owner_type, \
                organization_ref, pipeline_amount, quota) \
         SELECT $1, w.category_ref, w.node_key, w.owner_ref, w.owner_type, w.unit_ref, w.amount, w.quota \
           FROM {WORKED} \
          WHERE NOT EXISTS (SELECT 1 FROM forecast_cell c WHERE c.period_ref = $1 \
                AND c.node_key = w.node_key AND c.category_ref = w.category_ref \
                AND (c.is_active IS NULL OR c.is_active = true))"
    );
    for sql in [changed, added] {
        sqlx::query(&sql)
            .bind(period)
            .bind(&worked.nodes)
            .bind(&worked.categories)
            .bind(&worked.amounts)
            .bind(&worked.owners)
            .bind(&worked.owner_types)
            .bind(&worked.units)
            .bind(&worked.quotas)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    }
    let snapshots = sqlx::query(
        "INSERT INTO forecast_snapshot (cell_ref, week_of, pipeline_amount, adjusted_amount, \
                owner_ref, owner_type, organization_ref) \
         SELECT c.id, $2, c.pipeline_amount, COALESCE(c.adjusted_amount, c.pipeline_amount), \
                c.owner_ref, c.owner_type, c.organization_ref \
           FROM forecast_cell c \
          WHERE c.period_ref = $1 AND (c.is_active IS NULL OR c.is_active = true) \
            AND NOT EXISTS (SELECT 1 FROM forecast_snapshot s \
                WHERE s.cell_ref = c.id AND s.week_of::date = $2 \
                  AND (s.is_active IS NULL OR s.is_active = true))",
    )
    .bind(period)
    .bind(week)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    attome_db::tx::commit(tx).await?;
    let cells = u64::try_from(worked.nodes.len()).unwrap_or(u64::MAX);
    Ok((cells, snapshots))
}

#[cfg(test)]
mod forecast_rollup {
    use super::*;

    fn u(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    fn deal(owner: Owner, category: Uuid, amount: i64) -> DealAmount {
        DealAmount {
            owner,
            category,
            amount: Decimal::from(amount),
        }
    }

    // A target names its position by its id or by its name, as people type it.
    #[test]
    fn a_target_finds_its_position() {
        let staff = Staff {
            name_of: HashMap::from([(u(20), " Sales Lead ".to_owned()), (u(30), "VP".to_owned())]),
            ..Staff::default()
        };
        let targets = Targets {
            of_person: HashMap::from([(u(1), Decimal::from(5))]),
            of_position: HashMap::from([
                ("sales lead".to_owned(), Decimal::from(100)),
                (u(20).to_string(), Decimal::from(20)),
            ]),
        };
        let of = |node| targets.of(node, &staff);
        assert_eq!(of(Node::Person(u(1))), Some(Decimal::from(5)));
        assert_eq!(of(Node::Person(u(2))), None);
        assert_eq!(of(Node::Position(u(20))), Some(Decimal::from(120)));
        assert_eq!(of(Node::Position(u(30))), None);
        assert_eq!(of(Node::Team(u(1))), None);
    }

    #[test]
    fn a_cell_says_whose_it_is() {
        assert_eq!(
            Node::read(&format!("user:{}", u(1))),
            Some(Node::Person(u(1)))
        );
        assert_eq!(
            Node::read(&format!("team:{}", u(1))),
            Some(Node::Team(u(1)))
        );
        assert_eq!(
            Node::read(&format!("position:{}", u(1))),
            Some(Node::Position(u(1)))
        );
        for other in ["region:north", "user:sara", "all"] {
            assert_eq!(Node::read(other), None, "{other}");
        }
    }

    #[test]
    fn deals_roll_up_the_position_tree() {
        // Rep 1 and rep 2 sit under team lead position 20, under VP 30.
        let commit = u(500);
        let best = u(501);
        let deals = [
            deal(Owner::Person(u(1)), commit, 100),
            deal(Owner::Person(u(1)), best, 40),
            deal(Owner::Person(u(2)), commit, 60),
            deal(Owner::Team(u(3)), commit, 7),
        ];
        let positions = HashMap::from([(u(1), vec![u(10)]), (u(2), vec![u(11)])]);
        let parents = HashMap::from([(u(10), u(20)), (u(11), u(20)), (u(20), u(30))]);
        let cells = rollup(&deals, &positions, &parents);
        let get = |node: String, cat| cells.get(&(node, cat)).copied();
        let is = |amount: i64| Some(Decimal::from(amount));
        assert_eq!(get(format!("user:{}", u(1)), commit), is(100));
        assert_eq!(get(format!("position:{}", u(20)), commit), is(160));
        assert_eq!(get(format!("position:{}", u(30)), commit), is(160));
        assert_eq!(get(format!("position:{}", u(30)), best), is(40));
        // A team's deals stand in its own row and under no position.
        assert_eq!(get(format!("team:{}", u(3)), commit), is(7));
        assert_eq!(get(format!("user:{}", u(3)), commit), None);
    }

    #[test]
    fn a_cycle_or_two_positions_counts_each_once() {
        let cat = u(500);
        let deals = [deal(Owner::Person(u(1)), cat, 10)];
        let ten = Decimal::from(10);
        // The user holds 10 and 11, both under 20; 20 and 21 point at each other.
        let positions = HashMap::from([(u(1), vec![u(10), u(11)])]);
        let parents = HashMap::from([
            (u(10), u(20)),
            (u(11), u(20)),
            (u(20), u(21)),
            (u(21), u(20)),
        ]);
        let cells = rollup(&deals, &positions, &parents);
        assert_eq!(cells.get(&(format!("position:{}", u(20)), cat)), Some(&ten));
        assert_eq!(cells.get(&(format!("position:{}", u(21)), cat)), Some(&ten));
        assert_eq!(
            week_of(NaiveDate::from_ymd_opt(2026, 10, 16).unwrap_or_default()),
            NaiveDate::from_ymd_opt(2026, 10, 12).unwrap_or_default()
        );
    }
}
