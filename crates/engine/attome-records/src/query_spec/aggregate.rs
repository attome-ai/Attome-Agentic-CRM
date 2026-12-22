//! Aggregate QuerySpecs (roadmap S4-T6): count, sum, avg, min, max and
//! count_distinct, grouped by fields and date buckets, with a having filter.
//! The WHERE, with every record-level predicate, applies before GROUP BY, so
//! a total never counts a record the caller cannot read, and a group key or
//! measured field goes through the same field gate as a selected one.
//!
//! S4-T11: this replaced the public `search/aggregate` route, which offered
//! nothing this shape lacks. Hijri month and year buckets and an `other`
//! bucket gathering the groups past the limit remain the dashboard
//! library's (`attome_search::run_structured_aggregate`), not a route's.
//!
//! P1-T2: `totals` adds total rows, computed by the database over the same
//! filtered rows (`GROUP BY ROLLUP` for a summary's subtotals, `CUBE` for a
//! matrix's totals both ways), so a total is the measure over the whole set
//! (an average of every record, not of the cells) and never counts a record
//! the caller cannot read. A total row names the group fields it rolls up
//! (`rolled_up`), so it is never mistaken for a group whose key is empty.

use attome_core::{EntityMeta, quote_ident};
use attome_security::SecurityContextExt;
use attome_types::AppError;
use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::compile::{Builder, Env, Scope};
use super::model::{AggFunc, Condition, DateBucket, QuerySpec, Totals};

/// The most groups one query returns; it fetches one more to tell.
pub const MAX_GROUPS: i64 = 1000;

/// A compiled aggregate query. Its rows hold the group keys as `g1…gN` and
/// the measures as `a1…aM`; [`CompiledAggregate::groups`] names them.
#[derive(Debug, Clone, PartialEq)]
pub struct CompiledAggregate {
    pub sql: String,
    pub binds: Vec<String>,
    /// The group fields, in `g1…` order.
    pub keys: Vec<String>,
    /// The aggregate aliases, in `a1…` order.
    pub aliases: Vec<String>,
    /// P1-T2: the rows carry `GROUPING()` flags as `r1…rN`.
    pub totals: bool,
    /// As [`super::compile::Compiled::reads_sensitive`].
    pub reads_sensitive: bool,
}

/// One group of an aggregate result.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct Group {
    /// Each group field's value (a bucket's start for a date bucket).
    #[schema(value_type = Object)]
    pub keys: Map<String, Value>,
    /// Each aggregate's value, by alias.
    #[schema(value_type = Object)]
    pub values: Map<String, Value>,
    /// P1-T2: on a total row, the group fields it adds up over (their keys
    /// are null); absent on an ordinary group.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rolled_up: Vec<String>,
}

/// An aggregate query's result.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct AggregateResult {
    pub groups: Vec<Group>,
}

impl CompiledAggregate {
    /// The result from the rows the SQL returned. More than [`MAX_GROUPS`]
    /// rows is the caller's to narrow.
    pub fn groups(&self, rows: Vec<Map<String, Value>>) -> Result<AggregateResult, AppError> {
        if i64::try_from(rows.len()).unwrap_or(i64::MAX) > MAX_GROUPS {
            return Err(AppError::Validation(
                "too many groups, narrow the query".into(),
            ));
        }
        let pick = |row: &Map<String, Value>, prefix: char, names: &[String]| {
            names
                .iter()
                .enumerate()
                .map(|(i, name)| {
                    let value = row
                        .get(&format!("{prefix}{}", i + 1))
                        .cloned()
                        .unwrap_or(Value::Null);
                    (name.clone(), value)
                })
                .collect::<Map<_, _>>()
        };
        Ok(AggregateResult {
            groups: rows
                .iter()
                .map(|row| Group {
                    keys: pick(row, 'g', &self.keys),
                    values: pick(row, 'a', &self.aliases),
                    rolled_up: rolled_up(row, self.totals, &self.keys),
                })
                .collect(),
        })
    }
}

/// The group fields a total row adds up over: those whose `GROUPING()` flag
/// (`r1…`) is 1. Pure.
fn rolled_up(row: &Map<String, Value>, totals: bool, keys: &[String]) -> Vec<String> {
    if !totals {
        return Vec::new();
    }
    keys.iter()
        .enumerate()
        .filter(|(i, _)| row.get(&format!("r{}", i + 1)).and_then(Value::as_i64) == Some(1))
        .map(|(_, key)| key.clone())
        .collect()
}

fn bucket_unit(bucket: DateBucket) -> &'static str {
    match bucket {
        DateBucket::Day => "day",
        DateBucket::Week => "week",
        DateBucket::Month => "month",
        DateBucket::Quarter => "quarter",
        DateBucket::Year => "year",
    }
}

fn valid_alias(alias: &str) -> bool {
    let mut chars = alias.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c == '_')
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        && alias.len() <= 63
}

/// Compiles an aggregate `spec` for `env.ctx`.
pub fn compile(spec: &QuerySpec, env: &Env<'_>) -> Result<CompiledAggregate, AppError> {
    let root: &EntityMeta = env
        .registry
        .get(&spec.entity)
        .filter(|e| env.ctx.require(&e.logicalname, "read").is_ok())
        .ok_or(AppError::NotFound)?;
    if spec.aggregates.is_empty() {
        return Err(AppError::Validation(
            "an aggregate query needs at least one aggregate".into(),
        ));
    }
    if spec.cursor.is_some() {
        return Err(AppError::Validation(
            "an aggregate query has no pages; narrow it instead".into(),
        ));
    }
    if spec.totals.is_some() && spec.group_by.is_empty() {
        return Err(AppError::Validation(
            "totals need at least one group field".into(),
        ));
    }
    let b = Builder::new(env);
    let scope = Scope::root(root);

    let mut select: Vec<String> = Vec::new();
    let mut keys: Vec<String> = Vec::new();
    let mut group_exprs: Vec<String> = Vec::new();
    let mut tz_param: Option<usize> = None;
    for (i, key) in spec.group_by.iter().enumerate() {
        let col = b.resolve(&scope, &key.field)?;
        let expr = match key.bucket {
            None => col.expr.clone(),
            Some(bucket) => {
                if col.cast != "timestamptz" {
                    return Err(AppError::Validation(format!(
                        "a date bucket needs a date field: {}",
                        key.field
                    )));
                }
                let tz = *tz_param.get_or_insert_with(|| b.bind(b.env().clock.tz.name()));
                format!(
                    "date_trunc('{}', {} AT TIME ZONE ${tz})",
                    bucket_unit(bucket),
                    col.expr
                )
            }
        };
        if keys.contains(&key.field) {
            return Err(AppError::Validation(format!(
                "grouped twice: {}",
                key.field
            )));
        }
        select.push(format!("{expr} AS g{}", i + 1));
        group_exprs.push(expr);
        keys.push(key.field.clone());
    }
    // A selected field is shown per group, so it must be one.
    for field in &spec.select {
        if !keys.contains(field) {
            return Err(AppError::Validation(format!(
                "a selected field must be grouped: {field}"
            )));
        }
    }

    let mut aliases: Vec<String> = Vec::new();
    let mut measures: Vec<String> = Vec::new();
    for (i, agg) in spec.aggregates.iter().enumerate() {
        if !valid_alias(&agg.alias) || aliases.contains(&agg.alias) || keys.contains(&agg.alias) {
            return Err(AppError::Validation(format!(
                "aggregate alias must be a new lower-case name: {}",
                agg.alias
            )));
        }
        let expr = match (agg.func, agg.field.as_deref()) {
            // V2-D1808: the time from one date field to another (or, with no
            // `field`, to the clock's now, bound like a relative date), in a
            // unit.
            (func, field) if agg.since.is_some() => {
                let since = agg
                    .since
                    .as_ref()
                    .ok_or_else(|| AppError::internal("since"))?;
                let start = b.resolve(&scope, &since.field)?;
                let end_expr = match field {
                    Some(field) => {
                        let end = b.resolve(&scope, field)?;
                        if end.cast != "timestamptz" {
                            return Err(AppError::Validation(format!(
                                "{} measures time between two date fields",
                                agg.alias
                            )));
                        }
                        end.expr
                    }
                    None => format!("${}", b.bind(b.env().clock.now.to_rfc3339())),
                };
                if start.cast != "timestamptz" {
                    return Err(AppError::Validation(format!(
                        "{} measures time between two date fields",
                        agg.alias
                    )));
                }
                let span = format!(
                    "(EXTRACT(EPOCH FROM ({end_expr}::timestamptz - {}::timestamptz)) / {})",
                    start.expr,
                    since.unit.seconds()
                );
                match func {
                    AggFunc::Sum => format!("sum{span}"),
                    AggFunc::Avg => format!("avg{span}"),
                    AggFunc::Min => format!("min{span}"),
                    AggFunc::Max => format!("max{span}"),
                    AggFunc::Count | AggFunc::CountDistinct => {
                        return Err(AppError::Validation(format!(
                            "{} cannot count a time difference",
                            agg.alias
                        )));
                    }
                }
            }
            (AggFunc::Count, None) => "count(*)".to_owned(),
            (_, None) => {
                return Err(AppError::Validation(format!("{} needs a field", agg.alias)));
            }
            (func, Some(field)) => {
                let col = b.resolve(&scope, field)?;
                let numeric = col.cast == "numeric";
                let ok = match func {
                    AggFunc::Sum | AggFunc::Avg => numeric,
                    AggFunc::Min | AggFunc::Max => numeric || col.cast == "timestamptz",
                    AggFunc::Count | AggFunc::CountDistinct => true,
                };
                if !ok {
                    return Err(AppError::Validation(format!(
                        "{} cannot measure field: {field}",
                        agg.alias
                    )));
                }
                match func {
                    AggFunc::Count => format!("count({})", col.expr),
                    AggFunc::Sum => format!("sum({})", col.expr),
                    AggFunc::Avg => format!("avg({})", col.expr),
                    AggFunc::Min => format!("min({})", col.expr),
                    AggFunc::Max => format!("max({})", col.expr),
                    AggFunc::CountDistinct => format!("count(DISTINCT {})", col.expr),
                }
            }
        };
        // V2-D1808: a measure over the rows that meet its own condition.
        let expr = match &agg.filter {
            Some(condition) => format!(
                "{expr} FILTER (WHERE {})",
                b.condition(&scope, condition, spec)?
            ),
            None => expr,
        };
        select.push(format!("{expr} AS a{}", i + 1));
        measures.push(expr);
        aliases.push(agg.alias.clone());
    }

    // P1-T2: one flag per group field, 1 on the rows that add it up.
    if spec.totals.is_some() {
        for (i, expr) in group_exprs.iter().enumerate() {
            select.push(format!("GROUPING({expr}) AS r{}", i + 1));
        }
    }

    let where_sql = match &spec.r#where {
        Some(condition) => format!(" AND {}", b.condition(&scope, condition, spec)?),
        None => String::new(),
    };
    let having_sql = match &spec.having {
        Some(condition) => format!(
            " HAVING {}",
            having(&b, condition, spec, &aliases, &measures)?
        ),
        None => String::new(),
    };
    // Order by the group keys unless the spec sorts by keys or aliases.
    let mut order: Vec<String> = Vec::new();
    for key in &spec.sort {
        let expr = if let Some(i) = keys.iter().position(|k| *k == key.field) {
            format!("g{}", i + 1)
        } else if let Some(i) = aliases.iter().position(|a| *a == key.field) {
            format!("a{}", i + 1)
        } else {
            return Err(AppError::Validation(format!(
                "an aggregate query sorts by a group field or an alias: {}",
                key.field
            )));
        };
        order.push(format!("{expr} {}", if key.desc { "DESC" } else { "ASC" }));
    }
    if order.is_empty() {
        order = match spec.totals {
            // Each field's groups before its total, the grand total last.
            Some(_) => (1..=keys.len())
                .flat_map(|i| [format!("r{i}"), format!("g{i}")])
                .collect(),
            None => (1..=keys.len()).map(|i| format!("g{i}")).collect(),
        };
    }
    let root_predicates = b.row_predicates(root, "t");

    let mut sql = format!(
        "SELECT {} FROM {} AS t{} WHERE TRUE{where_sql}{root_predicates}",
        select.join(", "),
        quote_ident(&root.logicalname),
        b.joins_sql(),
    );
    if !group_exprs.is_empty() {
        let grouped = group_exprs.join(", ");
        sql.push_str(&match spec.totals {
            None => format!(" GROUP BY {grouped}"),
            Some(Totals::Rollup) => format!(" GROUP BY ROLLUP ({grouped})"),
            Some(Totals::Cube) => format!(" GROUP BY CUBE ({grouped})"),
        });
    }
    sql.push_str(&having_sql);
    if !order.is_empty() {
        sql.push_str(&format!(" ORDER BY {}", order.join(", ")));
    }
    sql.push_str(&format!(" LIMIT {}", MAX_GROUPS + 1));
    Ok(CompiledAggregate {
        sql,
        // Before `into_binds`, which consumes the builder.
        reads_sensitive: b.reads_sensitive(),
        binds: b.into_binds(),
        keys,
        aliases,
        totals: spec.totals.is_some(),
    })
}

/// The having filter: comparisons of aggregate aliases with numbers.
/// PostgreSQL's HAVING cannot name an output alias, so the measure's own
/// expression is repeated.
fn having(
    b: &Builder<'_>,
    condition: &Condition,
    spec: &QuerySpec,
    aliases: &[String],
    measures: &[String],
) -> Result<String, AppError> {
    let parts = |items: &[Condition], sep: &str| -> Result<String, AppError> {
        let parts = items
            .iter()
            .map(|c| having(b, c, spec, aliases, measures))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(format!("({})", parts.join(sep)))
    };
    let compare = |field: &str, op: &str, value: Option<&Value>| -> Result<String, AppError> {
        let i = aliases.iter().position(|a| a == field).ok_or_else(|| {
            AppError::Validation(format!("having names an aggregate alias: {field}"))
        })?;
        let expr = &measures[i];
        let number = |v: &Value| -> Result<String, AppError> {
            match v {
                Value::Number(n) => Ok(n.to_string()),
                _ => Err(AppError::Validation(format!(
                    "having compares {field} with a number"
                ))),
            }
        };
        if op == "between" {
            let pair = value
                .and_then(Value::as_array)
                .filter(|v| v.len() == 2)
                .ok_or_else(|| {
                    AppError::Validation(format!("between takes two values: {field}"))
                })?;
            let low = b.bind(number(&pair[0])?);
            let high = b.bind(number(&pair[1])?);
            return Ok(format!(
                "({expr} >= ${low}::numeric AND {expr} <= ${high}::numeric)"
            ));
        }
        let sql_op = match op {
            "eq" => "=",
            "neq" => "<>",
            "gt" => ">",
            "gte" => ">=",
            "lt" => "<",
            "lte" => "<=",
            other => {
                return Err(AppError::Validation(format!(
                    "having does not take operator {other}"
                )));
            }
        };
        let value = value.ok_or_else(|| {
            AppError::Validation(format!("having compares {field} with a number"))
        })?;
        let n = b.bind(number(value)?);
        Ok(format!("{expr} {sql_op} ${n}::numeric"))
    };
    match condition {
        Condition::And { all } if all.is_empty() => Ok("TRUE".into()),
        Condition::Or { any } if any.is_empty() => Ok("FALSE".into()),
        Condition::And { all } => parts(all, " AND "),
        Condition::Or { any } => parts(any, " OR "),
        Condition::Not { condition } => Ok(format!(
            "(NOT ({}))",
            having(b, condition, spec, aliases, measures)?
        )),
        Condition::Compare { field, op, value } => compare(field, op, value.as_ref()),
        Condition::Param { field, op, param } => {
            let value = spec
                .params
                .get(param)
                .ok_or_else(|| AppError::Validation(format!("no value for parameter: {param}")))?;
            compare(field, op, Some(value))
        }
        Condition::Exists { .. } | Condition::NotExists { .. } => Err(AppError::Validation(
            "having takes comparisons of aggregates only".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use attome_core::RelationshipRegistry;
    use attome_server::security::{AccessLevel, SecurityContext};
    use serde_json::json;
    use uuid::Uuid;

    use super::super::compile::Access;
    use super::super::compile::fixtures::{
        clock, global, reader, registry, relationships, team_rls,
    };
    use super::*;

    fn run(
        doc: Value,
        ctx: &SecurityContext,
        access: &Access,
    ) -> Result<CompiledAggregate, AppError> {
        let registry = registry();
        let relationships: RelationshipRegistry = relationships();
        let mut clock = clock();
        clock.tz = "Asia/Riyadh".parse().unwrap();
        let env = Env {
            registry: &registry,
            relationships: &relationships,
            ctx,
            access,
            clock,
            surface: attome_security::field_gate::Surface::Bulk,
            restrict: None,
        };
        let spec: QuerySpec = serde_json::from_value(doc).expect("spec");
        compile(&spec, &env)
    }

    fn refused(doc: Value) -> String {
        match run(doc, &reader(), &global()) {
            Err(AppError::Validation(m)) => m,
            other => panic!("expected a validation error, got {other:?}"),
        }
    }

    #[test]
    fn count_group_by_month_uses_date_trunc_with_tz() {
        let c = run(
            json!({"entity": "account",
                   "group_by": [{"field": "created_on", "bucket": "month"}, {"field": "owner_ref"}],
                   "aggregates": [{"func": "count", "alias": "n"}]}),
            &reader(),
            &global(),
        )
        .unwrap();
        assert_eq!(
            c.sql,
            "SELECT date_trunc('month', t.\"created_on\" AT TIME ZONE $1) AS g1, t.\"owner_ref\" AS g2, \
             count(*) AS a1 FROM \"account\" AS t WHERE TRUE \
             AND (t.is_active IS NULL OR t.is_active = true) \
             GROUP BY date_trunc('month', t.\"created_on\" AT TIME ZONE $1), t.\"owner_ref\" \
             ORDER BY g1, g2 LIMIT 1001"
        );
        assert_eq!(c.binds, vec!["Asia/Riyadh".to_owned()]);
        assert_eq!(c.keys, vec!["created_on", "owner_ref"]);

        let rows = vec![
            json!({"g1": "2026-10-01T00:00:00", "g2": null, "a1": 3})
                .as_object()
                .unwrap()
                .clone(),
        ];
        let result = c.groups(rows).unwrap();
        assert_eq!(result.groups[0].values.get("n"), Some(&json!(3)));
        assert_eq!(result.groups[0].keys.get("owner_ref"), Some(&Value::Null));
        let too_many = vec![Map::new(); 1001];
        assert!(c.groups(too_many).is_err());
    }

    /// V2-D1808: a measure of the time between two date fields, in a unit,
    /// and a measure over the rows its own filter admits.
    #[test]
    fn a_measure_takes_a_time_difference_and_a_filter() {
        let c = run(
            json!({"entity": "account",
            "aggregates": [
                {"func": "avg", "field": "created_on", "alias": "hours",
                 "since": {"field": "created_on", "unit": "hours"}},
                {"func": "count", "alias": "big",
                 "filter": {"kind": "compare", "field": "revenue", "op": "gt", "value": 5}},
                {"func": "avg", "alias": "age",
                 "since": {"field": "created_on", "unit": "days"}}
            ]}),
            &reader(),
            &global(),
        )
        .unwrap();
        assert!(
            c.sql.contains(
                "avg(EXTRACT(EPOCH FROM (t.\"created_on\"::timestamptz - t.\"created_on\"::timestamptz)) / 3600) AS a1"
            ),
            "{}",
            c.sql
        );
        assert!(c.sql.contains("count(*) FILTER (WHERE "), "{}", c.sql);
        // With no field, the time runs to the clock's now, bound.
        assert!(
            c.sql
                .contains("::timestamptz - t.\"created_on\"::timestamptz)) / 86400) AS a3"),
            "{}",
            c.sql
        );
        assert!(c.binds.contains(&clock().now.to_rfc3339()), "{:?}", c.binds);

        let not_dates = refused(json!({"entity": "account",
            "aggregates": [{"func": "avg", "field": "revenue", "alias": "x",
                            "since": {"field": "created_on", "unit": "days"}}]}));
        assert!(not_dates.contains("two date fields"), "{not_dates}");
        let counted = refused(json!({"entity": "account",
            "aggregates": [{"func": "count", "field": "created_on", "alias": "x",
                            "since": {"field": "created_on", "unit": "days"}}]}));
        assert!(counted.contains("cannot count"), "{counted}");
    }

    /// P1-T2: a matrix's totals both ways come from `CUBE`, each total row
    /// naming the fields it adds up over, the grand total last.
    #[test]
    fn matrix_report_totals_come_from_cube() {
        let c = run(
            json!({"entity": "account",
                   "group_by": [{"field": "name"}, {"field": "owner_ref"}],
                   "aggregates": [{"func": "avg", "field": "revenue", "alias": "avg_revenue"}],
                   "totals": "cube"}),
            &reader(),
            &global(),
        )
        .unwrap();
        assert!(
            c.sql.contains(
                "GROUPING(t.\"name\") AS r1, GROUPING(t.\"owner_ref\") AS r2 FROM \"account\""
            ),
            "{}",
            c.sql
        );
        assert!(
            c.sql.contains(
                "GROUP BY CUBE (t.\"name\", t.\"owner_ref\") ORDER BY r1, g1, r2, g2 LIMIT 1001"
            ),
            "{}",
            c.sql
        );
        let row = |v: Value| v.as_object().unwrap().clone();
        let result = c
            .groups(vec![
                row(json!({"g1": "Acme", "g2": "u1", "a1": 10, "r1": 0, "r2": 0})),
                row(json!({"g1": "Acme", "g2": null, "a1": 10, "r1": 0, "r2": 1})),
                row(json!({"g1": null, "g2": "u1", "a1": 10, "r1": 1, "r2": 0})),
                row(json!({"g1": null, "g2": null, "a1": 10, "r1": 1, "r2": 1})),
            ])
            .unwrap();
        assert!(result.groups[0].rolled_up.is_empty());
        assert_eq!(result.groups[1].rolled_up, vec!["owner_ref"]);
        assert_eq!(result.groups[2].rolled_up, vec!["name"]);
        assert_eq!(result.groups[3].rolled_up, vec!["name", "owner_ref"]);
        let wire = serde_json::to_value(&result.groups[0]).unwrap();
        assert!(
            wire.get("rolled_up").is_none(),
            "an ordinary group stays as it was"
        );
    }

    #[test]
    fn matrix_report_rollup_keeps_security_and_needs_a_group() {
        let team = global().with(Uuid::from_u128(1), AccessLevel::Team);
        let c = run(
            json!({"entity": "account", "group_by": [{"field": "name"}],
                   "aggregates": [{"func": "count", "alias": "n"}], "totals": "rollup"}),
            &reader(),
            &team,
        )
        .unwrap();
        let rls_at = c
            .sql
            .find(&team_rls(1, "t", 1))
            .expect("record-level predicate present");
        let group_at = c.sql.find(" GROUP BY ROLLUP (").expect("rollup");
        assert!(
            rls_at < group_at,
            "the record filter applies before the totals: {}",
            c.sql
        );
        assert_eq!(
            refused(json!({"entity": "account",
                "aggregates": [{"func": "count", "alias": "n"}], "totals": "rollup"})),
            "totals need at least one group field"
        );
    }

    #[test]
    fn sum_on_text_is_rejected() {
        let m = refused(json!({"entity": "account",
            "aggregates": [{"func": "sum", "field": "name", "alias": "total"}]}));
        assert_eq!(m, "total cannot measure field: name");
        // A bucket needs a date, a measure an alias, and a field its grant.
        refused(
            json!({"entity": "account", "group_by": [{"field": "name", "bucket": "year"}],
            "aggregates": [{"func": "count", "alias": "n"}]}),
        );
        refused(json!({"entity": "account",
            "aggregates": [{"func": "count", "alias": "Bad Alias"}]}));
        assert_eq!(
            refused(
                json!({"entity": "account", "group_by": [{"field": "tax_id"}],
                "aggregates": [{"func": "count", "alias": "n"}]})
            ),
            "unknown attribute: tax_id"
        );
        refused(json!({"entity": "account", "select": ["name"],
            "aggregates": [{"func": "count", "alias": "n"}]}));
    }

    #[test]
    fn having_on_alias_compiles() {
        let c = run(
            json!({"entity": "account", "group_by": [{"field": "name"}],
                   "aggregates": [{"func": "sum", "field": "revenue", "alias": "total"},
                                  {"func": "count_distinct", "field": "owner_ref", "alias": "owners"}],
                   "having": {"kind": "and", "all": [
                       {"kind": "compare", "field": "total", "op": "gt", "value": 1000},
                       {"kind": "compare", "field": "owners", "op": "between", "value": [1, 5]}]},
                   "sort": [{"field": "total", "desc": true}]}),
            &reader(),
            &global(),
        )
        .unwrap();
        assert!(
            c.sql.contains(
                "GROUP BY t.\"name\" HAVING (sum(t.\"revenue\") > $1::numeric \
                 AND (count(DISTINCT t.\"owner_ref\") >= $2::numeric AND count(DISTINCT t.\"owner_ref\") <= $3::numeric)) \
                 ORDER BY a1 DESC LIMIT 1001"
            ),
            "{}",
            c.sql
        );
        assert_eq!(c.binds, vec!["1000", "1", "5"]);
        assert_eq!(
            refused(json!({"entity": "account", "group_by": [{"field": "name"}],
                "aggregates": [{"func": "count", "alias": "n"}],
                "having": {"kind": "compare", "field": "revenue", "op": "gt", "value": 1}})),
            "having names an aggregate alias: revenue"
        );
    }

    #[test]
    fn rls_is_in_where_before_group_by() {
        let team = global().with(Uuid::from_u128(1), AccessLevel::Team);
        let c = run(
            json!({"entity": "account", "group_by": [{"field": "owner_ref"}],
                   "aggregates": [{"func": "count", "alias": "open_cases"}],
                   "where": {"kind": "compare", "field": "revenue", "op": "gt", "value": 0}}),
            &reader(),
            &team,
        )
        .unwrap();
        let rls = team_rls(1, "t", 2);
        let where_at = c.sql.find(" WHERE ").unwrap();
        let rls_at = c.sql.find(&rls).expect("record-level predicate present");
        let group_at = c.sql.find(" GROUP BY ").unwrap();
        assert!(where_at < rls_at && rls_at < group_at, "{}", c.sql);
        assert_eq!(c.binds.len(), 7);
    }
}
