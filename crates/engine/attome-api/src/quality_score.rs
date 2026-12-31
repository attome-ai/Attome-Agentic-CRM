//! M14 (Data Quality): the scoring engine. Since L2-T3 an entity is scored as
//! its records change (`crate::quality::incremental`, which calls
//! [`score_entity`]); `EngineJob::DataQualityScoreSweep` writes the daily
//! snapshot and sends the alerts ([`run_snapshot`]).
//!
//! Two dimensions are measured here, the others in
//! `crate::quality::dimensions`:
//!
//!   * **completeness**: `is_required` field metadata and null counts. One
//!     check is one (record, required field) pair, so `sample_size` is the
//!     live records times the required fields.
//!   * **uniqueness**: the open pairs of `duplicate_candidate` (M13), not a
//!     second search for duplicates. `fail_count` is the number of *distinct
//!     records* an open pair names (a record can be in several pairs; it is
//!     still one failing record), `sample_size` the live records.
//!
//! Soft-deleted records are not measured and have no issues.
//!
//! **Issues say what is wrong now.** A failing check has one issue until it is
//! closed: a record found lacking again the next day keeps the issue it has,
//! and one accepted as it is stays quiet. An issue whose check passes (the
//! value was filled in, its field is no longer required, the pair was settled,
//! the record is gone) is closed as `resolved` at the next scoring.
//!
//! **Concurrency.** No advisory lock. Every write is an idempotent `ON
//! CONFLICT` upsert keyed by `(entity, period, dimension[, record, field])`
//! and every run re-derives its numbers fresh, so two at once agree.
//!
//! **Bounding (coding-guidelines §9).** [`MAX_ISSUES_PER_RUN`] caps the issues
//! one run opens and [`MAX_ISSUES_PER_ENTITY`] one entity's share, so an entity
//! with a required field empty on every record cannot starve the others. The
//! caps bound the issues, never the scores.

use std::collections::BTreeMap;

use attome_config::NotificationSection;
use attome_core::{AttrInfo, EngineState, EntityMeta, live_row_predicate, quote_ident};
use attome_db::DbPool;
use attome_types::AppError;
use chrono::Utc;
use uuid::Uuid;

/// The most issues one run opens.
pub const MAX_ISSUES_PER_RUN: i64 = 2_000;
/// One entity's share of [`MAX_ISSUES_PER_RUN`].
pub const MAX_ISSUES_PER_ENTITY: i64 = 200;

const COMPLETENESS: &str = "completeness";
const UNIQUENESS: &str = "uniqueness";
/// L2-T2: the weighted overall score's dimension row.
const OVERALL: &str = "overall";

/// One entity being scored: its table as `t`, its live records only.
struct Scoring<'a> {
    db: &'a DbPool,
    entity: &'a str,
    period: &'a str,
    /// What follows `FROM`: the table and its `WHERE`, to which `AND ...` can
    /// be added.
    live: String,
}

/// Today's UTC calendar date as `YYYY-MM-DD`: a period is one day, and scoring
/// again within it replaces the day's answer.
pub(crate) fn today_period() -> String {
    Utc::now().date_naive().format("%Y-%m-%d").to_string()
}

/// Pure — computes `(pass_count, score)` from a fail count and a sample
/// size. `score` is `100.0` for a zero sample size (nothing to fail),
/// clamped to `[0, 100]` so a caller can never round-trip a value outside
/// the column's expected range. Unit-tested directly without a database
/// (see `tests::*`) — the reason this is its own function rather than
/// inlined at each call site.
fn compute_score(fail_count: i64, sample_size: i64) -> (i64, f64) {
    if sample_size <= 0 {
        return (0, 100.0);
    }
    let pass_count = (sample_size - fail_count).max(0);
    let score = (pass_count as f64 / sample_size as f64 * 100.0).clamp(0.0, 100.0);
    (pass_count, score)
}

/// L2-T3: what the daily job did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SnapshotStats {
    pub snapshot_rows: usize,
    pub timeliness_rescored: usize,
    pub alerts_sent: usize,
}

/// L2-T3: the daily job (`EngineJob::DataQualityScoreSweep`). Scoring runs
/// as records change (`crate::quality::incremental`); this rescores only
/// the entities with a timeliness target (their scores age with no change),
/// writes the day's `quality_snapshot` from every entity's latest scores,
/// and alerts the stewards of entities below target or dropping
/// (`crate::quality::alerts`, L2-T7).
pub async fn run_snapshot(
    state: &EngineState,
    notification_cfg: &NotificationSection,
) -> Result<SnapshotStats, AppError> {
    let db = &state.base.db;
    let mut stats = SnapshotStats::default();
    let period = today_period();
    let caps = crate::quality::incremental::caps(state);
    let timely: Vec<String> =
        sqlx::query_scalar("SELECT entity FROM quality_target WHERE timeliness_days IS NOT NULL")
            .fetch_all(db)
            .await
            .map_err(AppError::internal)?;
    let mut budget = caps.per_run;
    for entity in timely {
        let Some(meta) = state.entities.load().get(&entity).cloned() else {
            continue;
        };
        match score_entity(db, &meta, &period, budget.clamp(0, caps.per_entity)).await {
            Ok(opened) => {
                budget = (budget - opened).max(0);
                stats.timeliness_rescored += 1;
            }
            Err(e) => {
                tracing::warn!(%entity, error = %e, "quality snapshot: timeliness rescoring failed")
            }
        }
    }

    let latest: Vec<(String, String, f64, i64, i64)> = sqlx::query_as(
        "WITH latest AS ( \
             SELECT DISTINCT ON (entity_logicalname, dimension) \
                    entity_logicalname, dimension, score::float8 AS score, fail_count, sample_size \
               FROM quality_score \
              ORDER BY entity_logicalname, dimension, computed_at DESC \
         ), written AS ( \
             INSERT INTO quality_snapshot (entity, dimension, day, score) \
             SELECT entity_logicalname, dimension, CURRENT_DATE, score FROM latest \
             ON CONFLICT (entity, dimension, day) DO UPDATE SET score = EXCLUDED.score \
         ) \
         SELECT entity_logicalname, dimension, score, fail_count, sample_size FROM latest",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    stats.snapshot_rows = latest.len();
    // L2-T7: one alert per entity per day, to its stewards.
    stats.alerts_sent = crate::quality::alerts::after_snapshot(state, notification_cfg).await?;
    Ok(stats)
}

/// Scores `meta`'s live records for `period`, closes the issues that no longer
/// hold and opens at most `issue_budget` new ones; how many it opened.
pub(crate) async fn score_entity(
    db: &DbPool,
    meta: &EntityMeta,
    period: &str,
    issue_budget: i64,
) -> Result<i64, AppError> {
    let of = Scoring {
        db,
        entity: &meta.logicalname,
        period,
        live: format!(
            "{} t WHERE {}",
            quote_ident(&meta.logicalname),
            live_row_predicate("t", meta.is_append_only).unwrap_or_else(|| "true".to_owned())
        ),
    };
    let required: Vec<&AttrInfo> = meta.attrs.iter().filter(|a| a.is_required).collect();
    // The live records and, for each required field, those that lack it.
    let counts = std::iter::once("count(*)".to_owned())
        .chain(required.iter().map(|attr| {
            format!(
                "count(*) FILTER (WHERE t.{} IS NULL)",
                quote_ident(&attr.logicalname)
            )
        }))
        .collect::<Vec<_>>()
        .join(", ");
    let counted: Vec<i64> = sqlx::query_scalar(&format!("SELECT ARRAY[{counts}] FROM {}", of.live))
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
    let (row_count, lacking) = counted
        .split_first()
        .map_or((0, &[][..]), |(all, lacking)| (*all, lacking));
    close_settled(&of, &required).await?;

    let mut opened = 0;
    if row_count > 0 {
        if !required.is_empty() {
            opened += score_completeness(&of, &required, lacking, row_count, issue_budget).await?;
        }
        opened += score_uniqueness(&of, row_count, issue_budget - opened).await?;
    }

    // L2-T4: new open issues go to the domain steward or the record owner.
    crate::quality::routing::assign_open(db, meta).await?;

    // L2-T2: validity, consistency and timeliness over a sample of recent
    // records, then the weighted overall score.
    score_rules_and_overall(&of, row_count).await?;

    Ok(opened)
}

/// Closes the issues whose check passes now: the value was filled in, its field
/// is no longer required, the duplicate pair was settled, or the record is gone.
async fn close_settled(of: &Scoring<'_>, required: &[&AttrInfo]) -> Result<(), AppError> {
    let names: Vec<&str> = required.iter().map(|a| a.logicalname.as_str()).collect();
    // One record per issue, so it is read whole: which field an issue is about
    // only its row says, and not every append-only table has `is_active`. `t.*`
    // is the whole record even where one of its fields is called `t`.
    sqlx::query(&format!(
        "UPDATE quality_issue i SET status = 'resolved', resolved_at = now() \
          WHERE i.entity_logicalname = $1 AND i.status IN ('open', 'in_progress') \
            AND NOT EXISTS (SELECT 1 FROM {} t CROSS JOIN LATERAL to_jsonb(t.*) AS r(record) \
                 WHERE t.id = i.record_id \
                   AND COALESCE((r.record ->> 'is_active')::boolean, true) AND ( \
                    (i.dimension = 'completeness' AND i.field_logicalname = ANY($2) \
                        AND r.record ->> i.field_logicalname IS NULL) \
                 OR (i.dimension = 'uniqueness' AND EXISTS ( \
                        SELECT 1 FROM duplicate_candidate c \
                         WHERE c.entity_logicalname = $1 AND c.status = 'open' \
                           AND i.record_id IN (c.record_a, c.record_b)))))",
        quote_ident(of.entity)
    ))
    .bind(of.entity)
    .bind(&names)
    .execute(of.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Records sampled for the rule and timeliness dimensions, newest first.
const RULE_SAMPLE: i64 = 1_000;

/// L2-T2: the dimensions measured from rules and record age, and the
/// overall score (`crate::quality::dimensions`).
async fn score_rules_and_overall(of: &Scoring<'_>, row_count: i64) -> Result<(), AppError> {
    use crate::quality::dimensions::{self, Dimension, Measure};

    let target: Option<(serde_json::Value, Option<i32>)> = sqlx::query_as(
        "SELECT dimension_weights, timeliness_days FROM quality_target WHERE entity = $1",
    )
    .bind(of.entity)
    .fetch_optional(of.db)
    .await
    .map_err(AppError::internal)?;
    let rules: Vec<(String, String)> = sqlx::query_as(
        "SELECT dimension, expression FROM quality_rule \
          WHERE entity = $1 AND enabled AND dimension IN ('validity', 'consistency') \
          ORDER BY id",
    )
    .bind(of.entity)
    .fetch_all(of.db)
    .await
    .map_err(AppError::internal)?;
    let rules_for = |dimension: &str| -> Vec<String> {
        rules
            .iter()
            .filter(|(d, _)| d == dimension)
            .map(|(_, e)| e.clone())
            .collect()
    };
    let (validity_rules, consistency_rules) = (rules_for("validity"), rules_for("consistency"));
    let max_age = target.as_ref().and_then(|t| t.1).map(f64::from);

    let mut measured: Vec<(Dimension, Measure)> = Vec::new();
    if row_count > 0 && (!rules.is_empty() || max_age.is_some()) {
        let records: Vec<serde_json::Value> = sqlx::query_scalar(&format!(
            "SELECT row_to_json(t)::jsonb FROM {} ORDER BY t.id DESC LIMIT {RULE_SAMPLE}",
            of.live
        ))
        .fetch_all(of.db)
        .await
        .map_err(AppError::internal)?;
        let now = Utc::now();
        let ages: Vec<f64> = records
            .iter()
            .filter_map(|r| {
                r.get("modified_at")
                    .or_else(|| r.get("created_at"))
                    .and_then(serde_json::Value::as_str)
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|at| (now - at.with_timezone(&Utc)).num_seconds() as f64 / 86_400.0)
            })
            .collect();
        measured.push((
            Dimension::Validity,
            dimensions::rule_pass_rate(&validity_rules, &records),
        ));
        measured.push((
            Dimension::Consistency,
            dimensions::rule_pass_rate(&consistency_rules, &records),
        ));
        measured.push((
            Dimension::Timeliness,
            dimensions::timeliness(&ages, max_age),
        ));
    }
    for (dimension, measure) in &measured {
        if let Measure::Measured {
            pass,
            fail,
            sample,
            score,
        } = *measure
        {
            upsert_score(of, dimension.as_str(), (pass, fail, sample), score).await?;
        }
    }
    // Accuracy has no verification source yet: not measured.

    // The overall score from every dimension measured today.
    let today: Vec<(String, f64)> = sqlx::query_as(
        "SELECT dimension, score::float8 FROM quality_score \
          WHERE entity_logicalname = $1 AND period = $2 AND dimension <> 'overall'",
    )
    .bind(of.entity)
    .bind(of.period)
    .fetch_all(of.db)
    .await
    .map_err(AppError::internal)?;
    let scores: Vec<(Dimension, Measure)> = today
        .into_iter()
        .filter_map(|(d, score)| {
            Dimension::parse(&d).map(|dim| {
                (
                    dim,
                    Measure::Measured {
                        pass: 0,
                        fail: 0,
                        sample: 0,
                        score,
                    },
                )
            })
        })
        .collect();
    let weights = target
        .as_ref()
        .map(|t| dimensions::weights_from(&t.0))
        .unwrap_or_default();
    if let Some(overall) = dimensions::combine(&scores, &weights) {
        let counted = i64::try_from(scores.len()).unwrap_or(0);
        upsert_score(of, OVERALL, (counted, 0, counted), overall).await?;
    }
    Ok(())
}

/// Scores the required fields, each lacking in as many records as `lacking`
/// says, and opens at most `budget` issues for them; how many it opened.
async fn score_completeness(
    of: &Scoring<'_>,
    required: &[&AttrInfo],
    lacking: &[i64],
    row_count: i64,
    budget: i64,
) -> Result<i64, AppError> {
    let sample_size = row_count * i64::try_from(required.len()).unwrap_or(i64::MAX);
    let mut opened = 0;
    for (attr, records) in required.iter().zip(lacking) {
        if *records > 0 && opened < budget {
            opened += sqlx::query(&format!(
                "INSERT INTO quality_issue \
                    (entity_logicalname, period, dimension, record_id, field_logicalname, detail) \
                 SELECT $1, $2, 'completeness', t.id, $3, $4 \
                   FROM {live} AND t.{} IS NULL \
                    AND NOT EXISTS (SELECT 1 FROM quality_issue i \
                                     WHERE i.entity_logicalname = $1 AND i.record_id = t.id \
                                       AND i.dimension = 'completeness' AND i.field_logicalname = $3 \
                                       AND {STANDING}) \
                  ORDER BY t.id LIMIT $5 \
                 ON CONFLICT (entity_logicalname, period, dimension, record_id, field_logicalname) \
                 DO NOTHING",
                quote_ident(&attr.logicalname),
                live = of.live
            ))
            .bind(of.entity)
            .bind(of.period)
            .bind(&attr.logicalname)
            .bind(format!("required field '{}' is null", attr.logicalname))
            .bind(budget - opened)
            .execute(of.db)
            .await
            .map_err(AppError::internal)?
            .rows_affected() as i64;
        }
    }
    let empty: i64 = lacking.iter().sum();
    let (pass_count, score) = compute_score(empty, sample_size);
    upsert_score(of, COMPLETENESS, (pass_count, empty, sample_size), score).await?;
    Ok(opened)
}

/// Scores the open duplicate pairs and opens at most `budget` issues, one per
/// record in a pair; how many it opened.
async fn score_uniqueness(of: &Scoring<'_>, row_count: i64, budget: i64) -> Result<i64, AppError> {
    let pairs: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT record_a, record_b FROM duplicate_candidate \
         WHERE entity_logicalname = $1 AND status = 'open' \
         ORDER BY detected_at, record_a, record_b",
    )
    .bind(of.entity)
    .fetch_all(of.db)
    .await
    .map_err(AppError::internal)?;

    // A record can be in more than one open pair; it is still one failing
    // record, with one issue that names the first of the others.
    let mut other_of: BTreeMap<Uuid, Uuid> = BTreeMap::new();
    for (a, b) in &pairs {
        other_of.entry(*a).or_insert(*b);
        other_of.entry(*b).or_insert(*a);
    }
    let mut opened = 0;
    if budget > 0 && !other_of.is_empty() {
        let (records, others): (Vec<Uuid>, Vec<Uuid>) = other_of.iter().unzip();
        opened = sqlx::query(&format!(
            "INSERT INTO quality_issue \
                (entity_logicalname, period, dimension, record_id, related_record_id, detail) \
             SELECT $1, $2, 'uniqueness', p.record_id, p.other_id, \
                    'open duplicate candidate pending review' \
               FROM unnest($3::uuid[], $4::uuid[]) AS p(record_id, other_id) \
              WHERE NOT EXISTS (SELECT 1 FROM quality_issue i \
                                 WHERE i.entity_logicalname = $1 AND i.record_id = p.record_id \
                                   AND i.dimension = 'uniqueness' AND {STANDING}) \
              ORDER BY p.record_id LIMIT $5 \
             ON CONFLICT (entity_logicalname, period, dimension, record_id, field_logicalname) \
             DO NOTHING"
        ))
        .bind(of.entity)
        .bind(of.period)
        .bind(&records)
        .bind(&others)
        .bind(budget)
        .execute(of.db)
        .await
        .map_err(AppError::internal)?
        .rows_affected() as i64;
    }

    let failing = i64::try_from(other_of.len()).unwrap_or(i64::MAX);
    let (pass_count, score) = compute_score(failing, row_count);
    upsert_score(of, UNIQUENESS, (pass_count, failing, row_count), score).await?;
    Ok(opened)
}

/// An issue `i` that still says what is wrong with its record: no second one is
/// opened beside it.
const STANDING: &str = "i.status IN ('open', 'in_progress', 'accepted')";

/// Writes one dimension's score of the period; `counts` are the checks that
/// passed, that failed, and all of them.
async fn upsert_score(
    of: &Scoring<'_>,
    dimension: &str,
    counts: (i64, i64, i64),
    score: f64,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO quality_score \
            (entity_logicalname, period, dimension, pass_count, fail_count, sample_size, score) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) \
         ON CONFLICT (entity_logicalname, period, dimension) \
         DO UPDATE SET pass_count = EXCLUDED.pass_count, fail_count = EXCLUDED.fail_count, \
             sample_size = EXCLUDED.sample_size, score = EXCLUDED.score, computed_at = NOW()",
    )
    .bind(of.entity)
    .bind(of.period)
    .bind(dimension)
    .bind(counts.0)
    .bind(counts.1)
    .bind(counts.2)
    .bind(score)
    .execute(of.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Every active `system.admin` holder — same query shape
/// `attome_ai::quality_monitor::admin_recipients` (D-435) already uses.
pub(crate) async fn admin_recipients(db: &DbPool) -> Result<Vec<Uuid>, AppError> {
    sqlx::query_scalar(
        "SELECT DISTINCT su.id \
         FROM user_account su \
         WHERE (su.is_active IS NULL OR su.is_active = true) \
           AND ( \
             EXISTS ( \
               SELECT 1 FROM user_account_mm_privilege up \
               JOIN privilege p ON p.id = up.privilege_ref \
               WHERE up.user_ref = su.id AND up.is_active = true AND p.is_active = true \
                 AND p.key = 'system.admin' \
             ) \
             OR EXISTS ( \
               SELECT 1 FROM user_account_mm_role ur \
               JOIN role_mm_privilege rp ON rp.role_ref = ur.role_ref \
               JOIN privilege p ON p.id = rp.privilege_ref \
               WHERE ur.user_ref = su.id AND ur.is_deleted = false AND rp.is_deleted = false \
                 AND p.is_active = true AND p.key = 'system.admin' \
             ) \
           )",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_sample_size_scores_perfect_with_no_pass_count() {
        assert_eq!(compute_score(0, 0), (0, 100.0));
        assert_eq!(compute_score(5, 0), (0, 100.0));
    }

    #[test]
    fn all_passing_scores_100() {
        assert_eq!(compute_score(0, 40), (40, 100.0));
    }

    #[test]
    fn all_failing_scores_0() {
        assert_eq!(compute_score(40, 40), (0, 0.0));
    }

    #[test]
    fn partial_failure_scores_proportionally() {
        // 10 failing of 40 sampled -> 30 pass -> 75%.
        assert_eq!(compute_score(10, 40), (30, 75.0));
    }

    #[test]
    fn a_fail_count_exceeding_sample_size_never_produces_a_negative_pass_count() {
        // Defensive: fail_count should never exceed sample_size in practice,
        // but the arithmetic must not underflow/produce a negative score if
        // it somehow did (e.g. a race between the row-count read and the
        // null-count read letting a row disappear mid-scan).
        let (pass, score) = compute_score(50, 40);
        assert_eq!(pass, 0);
        assert_eq!(score, 0.0);
    }

    #[test]
    fn compute_score_is_deterministic_across_repeated_calls() {
        // Pure function — same inputs always produce the same outputs, the
        // property the sweep's "same input data produces the same score
        // every run" requirement rests on for the aggregate math (the SQL
        // side is order-independent COUNT/COUNT-DISTINCT-style aggregation,
        // never an unordered LIMIT-without-ORDER-BY scan feeding the score
        // itself — only the *issue-row sampling* uses a bounded, explicitly
        // ORDER BY'd LIMIT, see `score_completeness`/`score_uniqueness`).
        for _ in 0..25 {
            assert_eq!(compute_score(17, 63), compute_score(17, 63));
        }
    }

    #[test]
    fn max_issues_per_entity_never_exceeds_the_whole_run_budget() {
        const { assert!(MAX_ISSUES_PER_ENTITY <= MAX_ISSUES_PER_RUN) };
    }

    #[test]
    fn per_entity_budget_clamp_never_exceeds_the_per_entity_cap_or_goes_negative() {
        // Mirrors the callers' `budget.clamp(0, caps.per_entity)`
        // — the budget handed to one entity is never more than
        // MAX_ISSUES_PER_ENTITY and never negative, however much run-wide
        // budget remains, including a budget already exhausted to 0 by
        // earlier entities.
        for remaining in [
            0,
            1,
            MAX_ISSUES_PER_ENTITY,
            MAX_ISSUES_PER_ENTITY + 1,
            MAX_ISSUES_PER_RUN,
        ] {
            let entity_budget = remaining.clamp(0, MAX_ISSUES_PER_ENTITY);
            assert!(entity_budget >= 0);
            assert!(entity_budget <= MAX_ISSUES_PER_ENTITY);
            assert!(entity_budget <= remaining.max(0));
        }
    }

    #[test]
    fn a_sequence_of_entities_each_consuming_their_full_budget_never_exceeds_the_run_cap() {
        // Simulates a run's budget arithmetic across enough
        // entities to exceed MAX_ISSUES_PER_RUN if the per-entity clamp/
        // decrement (coding-guidelines §9's bounding requirement) were wrong
        // — worst case, every entity has enough failing rows to consume its
        // entire allotted per-entity budget.
        let entity_count = (MAX_ISSUES_PER_RUN / MAX_ISSUES_PER_ENTITY) + 5;
        let mut issue_budget = MAX_ISSUES_PER_RUN;
        let mut total_written = 0i64;
        for _ in 0..entity_count {
            let entity_budget = issue_budget.clamp(0, MAX_ISSUES_PER_ENTITY);
            let written = entity_budget;
            total_written += written;
            issue_budget = (issue_budget - written).max(0);
        }
        assert_eq!(total_written, MAX_ISSUES_PER_RUN);
        assert_eq!(issue_budget, 0);
    }
}
