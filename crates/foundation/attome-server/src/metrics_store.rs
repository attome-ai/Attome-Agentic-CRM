//! The built-in metrics store (roadmap U4-T1): once a minute this process's
//! Prometheus registry is sampled into `ops_metric_sample`, a table
//! partitioned by day, and partitions older than [`KEEP_DAYS`] are dropped,
//! so a Solo deployment has a month of history with no Prometheus to run.
//!
//! On by default on Solo (`cache.backend = "memory"`); set
//! `observability.builtin_store` to choose. Histogram buckets are left out
//! (their `_sum` and `_count` are kept), which keeps a minute's batch to the
//! registry's plain series, with one exception: the request-duration
//! buckets of the routes an SLO class measures are kept, summed across
//! status codes ([`SLO_LATENCY_BUCKETS`]), so a p95 per class can be read
//! back (AA14-T8). Nine routes of sixteen buckets add at most 153 series.
//!
//! Partitions are DDL, so they are created and dropped through the migrator
//! pool; samples go in through the runtime pool. A failed minute is logged
//! and the next one runs as usual.

use std::time::Duration;

use attome_db::DbPool;
use chrono::{DateTime, NaiveDate, Utc};
use metrics_exporter_prometheus::PrometheusHandle;
use serde_json::{Map, Value};

use crate::metrics_catalogue::{CATALOGUE, MetricInfo};

/// Days of samples kept.
pub const KEEP_DAYS: i64 = 30;
/// How often the registry is sampled.
pub const SAMPLE_EVERY: Duration = Duration::from_secs(60);

/// The heartbeat each node stores every minute (U4-T4): value 1, labelled
/// with the node's name and version, so the nodes screen lists every node
/// that sampled recently without a node registry.
pub const NODE_UP: &str = "attome_node_up";

/// A name for this node: the machine's name and the port it serves on.
pub fn node_name(port: u16) -> String {
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|h| h.trim().to_owned())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "localhost".to_owned());
    format!("{host}:{port}")
}

/// This node's heartbeat sample.
pub fn node_up(node: &str, version: &str) -> Sample {
    let mut labels = Map::new();
    labels.insert("node".to_owned(), Value::String(node.to_owned()));
    labels.insert("version".to_owned(), Value::String(version.to_owned()));
    Sample {
        name: NODE_UP.to_owned(),
        labels,
        value: 1.0,
    }
}

/// One series value at one minute.
#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    pub name: String,
    pub labels: Map<String, Value>,
    pub value: f64,
}

/// The stored name of the request-duration buckets [`parse`] keeps: one
/// series per SLO route and bucket, labelled `method`, `endpoint` and `le`.
pub const SLO_LATENCY_BUCKETS: &str = "axum_http_requests_duration_seconds_bucket";

/// The samples in Prometheus exposition text: comments, histogram buckets and
/// values that are not finite are left out, except the request-duration
/// buckets of SLO routes, which are summed across status codes.
pub fn parse(text: &str) -> Vec<Sample> {
    let slo_routes: Vec<(&str, &str)> = crate::slo::catalogue()
        .classes
        .iter()
        .filter_map(crate::slo::SloClass::http_route)
        .collect();
    let mut slo_buckets: std::collections::BTreeMap<(String, String, String), f64> =
        std::collections::BTreeMap::new();
    let mut samples = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (series, rest) = match line.find('{') {
            Some(open) => match line.rfind('}') {
                Some(close) if close > open => (&line[..=close], &line[close + 1..]),
                _ => continue,
            },
            None => match line.split_once(' ') {
                Some((name, rest)) => (name, rest),
                None => continue,
            },
        };
        let name = series.split('{').next().unwrap_or(series).trim();
        let bucket = name.ends_with("_bucket");
        if name.is_empty() || (bucket && name != SLO_LATENCY_BUCKETS) {
            continue;
        }
        let Some(value) = rest
            .split_whitespace()
            .next()
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
        else {
            continue;
        };
        if bucket {
            let labels = crate::metrics::labels_of(series);
            let get = |key: &str| {
                labels
                    .iter()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.as_str())
            };
            if let (Some(method), Some(endpoint), Some(le)) =
                (get("method"), get("endpoint"), get("le"))
                && slo_routes.contains(&(method, endpoint))
            {
                *slo_buckets
                    .entry((method.to_owned(), endpoint.to_owned(), le.to_owned()))
                    .or_default() += value;
            }
            continue;
        }
        let labels = crate::metrics::labels_of(series)
            .into_iter()
            .map(|(k, v)| (k, Value::String(v)))
            .collect();
        samples.push(Sample {
            name: name.to_owned(),
            labels,
            value,
        });
    }
    for ((method, endpoint, le), value) in slo_buckets {
        let mut labels = Map::new();
        labels.insert("method".to_owned(), Value::String(method));
        labels.insert("endpoint".to_owned(), Value::String(endpoint));
        labels.insert("le".to_owned(), Value::String(le));
        samples.push(Sample {
            name: SLO_LATENCY_BUCKETS.to_owned(),
            labels,
            value,
        });
    }
    samples
}

/// The partition holding `day`'s samples.
pub fn partition_name(day: NaiveDate) -> String {
    format!("ops_metric_sample_p{}", day.format("%Y%m%d"))
}

/// The day a partition name holds, or `None` for any other table.
pub fn partition_day(name: &str) -> Option<NaiveDate> {
    let digits = name.strip_prefix("ops_metric_sample_p")?;
    if digits.len() != 8 || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    NaiveDate::parse_from_str(digits, "%Y%m%d").ok()
}

/// Creates today's and tomorrow's partitions when missing.
pub async fn ensure_partitions(migrator: &DbPool, today: NaiveDate) -> Result<(), sqlx::Error> {
    for day in [Some(today), today.succ_opt()].into_iter().flatten() {
        let Some(start) = day.and_hms_opt(0, 0, 0).map(|t| t.and_utc()) else {
            continue;
        };
        let end = start + chrono::Duration::days(1);
        // DDL takes no bind parameters; the name and bounds are computed
        // from a date, never from input.
        let sql = format!(
            r#"CREATE TABLE IF NOT EXISTS "{}" PARTITION OF ops_metric_sample
                   FOR VALUES FROM ('{}') TO ('{}')"#,
            partition_name(day),
            start.to_rfc3339(),
            end.to_rfc3339()
        );
        sqlx::query(&sql).execute(migrator).await?;
    }
    Ok(())
}

/// The partitions to drop on `today`: those holding days before the last
/// [`KEEP_DAYS`].
pub fn expired(names: &[String], today: NaiveDate) -> Vec<String> {
    let cutoff = today - chrono::Duration::days(KEEP_DAYS);
    names
        .iter()
        .filter(|n| partition_day(n).is_some_and(|d| d < cutoff))
        .cloned()
        .collect()
}

/// Drops partitions older than [`KEEP_DAYS`]. Returns how many went.
pub async fn prune(migrator: &DbPool, today: NaiveDate) -> Result<usize, sqlx::Error> {
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT child.relname::text FROM pg_inherits i \
         JOIN pg_class parent ON parent.oid = i.inhparent \
         JOIN pg_class child ON child.oid = i.inhrelid \
         WHERE parent.oid = 'ops_metric_sample'::regclass",
    )
    .fetch_all(migrator)
    .await?;
    let gone = expired(&names, today);
    for name in &gone {
        // Names come from the catalog and match the partition pattern.
        sqlx::query(&format!(r#"DROP TABLE IF EXISTS "{name}""#))
            .execute(migrator)
            .await?;
    }
    Ok(gone.len())
}

/// Writes one minute's samples in one statement.
pub async fn insert(
    db: &DbPool,
    at: DateTime<Utc>,
    samples: &[Sample],
) -> Result<u64, sqlx::Error> {
    if samples.is_empty() {
        return Ok(0);
    }
    let names: Vec<&str> = samples.iter().map(|s| s.name.as_str()).collect();
    let labels: Vec<Value> = samples
        .iter()
        .map(|s| Value::Object(s.labels.clone()))
        .collect();
    let values: Vec<f64> = samples.iter().map(|s| s.value).collect();
    let done = sqlx::query(
        "INSERT INTO ops_metric_sample (ts, name, labels, value) \
         SELECT $1, n, l, v FROM unnest($2::text[], $3::jsonb[], $4::float8[]) AS s(n, l, v)",
    )
    .bind(at)
    .bind(&names)
    .bind(&labels)
    .bind(&values)
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}

/// The names a metric is stored under: a histogram's sum and count, else its
/// own name.
fn stored_names(metric: &MetricInfo) -> Vec<String> {
    match metric.kind {
        "histogram" => vec![
            format!("{}_sum", metric.name),
            format!("{}_count", metric.name),
        ],
        _ => vec![metric.name.to_owned()],
    }
}

/// How the series of a gauge on one node make one value: amounts add up, of
/// times the highest counts, and flags and states are averaged.
fn gauge_total(unit: &str) -> &'static str {
    match unit {
        "seconds" | "milliseconds" | "unix seconds" => "highest",
        "flag" | "state" => "average",
        _ => "sum",
    }
}

/// The metrics with a reading in the last hour, in catalogue order.
pub async fn recorded(db: &DbPool) -> Result<Vec<&'static str>, sqlx::Error> {
    let stored: std::collections::HashSet<String> = sqlx::query_scalar(
        "SELECT DISTINCT name FROM ops_metric_sample WHERE ts >= now() - interval '1 hour'",
    )
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();
    Ok(CATALOGUE
        .iter()
        .filter(|metric| {
            stored_names(metric)
                .iter()
                .all(|name| stored.contains(name))
        })
        .map(|metric| metric.name)
        .collect())
}

/// A metric over time, one value per `step` seconds from `from`, read from
/// the series whose labels include `labels`.
///
/// A counter only ever grows, so it answers how much it rose in each step. A
/// restart starts it from zero, and so does a series first seen after its
/// node was. A histogram answers the average of what it recorded in a step,
/// and nothing for a step in which it recorded nothing. A gauge answers its
/// value on the node where that is highest ([`gauge_total`]).
pub async fn points(
    db: &DbPool,
    metric: &MetricInfo,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    step: i64,
    labels: &Value,
) -> Result<Vec<(DateTime<Utc>, f64)>, sqlx::Error> {
    if metric.kind == "gauge" {
        return sqlx::query_as(
            "WITH series AS ( \
                 SELECT date_bin(make_interval(secs => $4), ts, $2) AS at, labels, \
                        labels->>'node' AS node, avg(value) AS value \
                   FROM ops_metric_sample \
                  WHERE name = $1 AND ts >= $2 AND ts < $3 AND labels @> $5 \
                  GROUP BY 1, 2), \
             nodes AS ( \
                 SELECT at, CASE $6 WHEN 'sum' THEN sum(value) \
                                    WHEN 'highest' THEN max(value) ELSE avg(value) END AS value \
                   FROM series GROUP BY at, node) \
             SELECT at, max(value) FROM nodes GROUP BY at ORDER BY at",
        )
        .bind(metric.name)
        .bind(from)
        .bind(to)
        .bind(step as f64)
        .bind(labels)
        .bind(gauge_total(metric.unit))
        .fetch_all(db)
        .await;
    }
    sqlx::query_as(
        "WITH series AS ( \
             SELECT ts, name, labels->>'node' AS node, value, \
                    lag(value) OVER (PARTITION BY name, labels ORDER BY ts) AS prev \
               FROM ops_metric_sample \
              WHERE name = ANY($1) AND ts >= $2 AND ts < $3 AND labels @> $5), \
         nodes AS ( \
             SELECT labels->>'node' AS node, min(ts) AS since \
               FROM ops_metric_sample \
              WHERE name = $6 AND ts >= $2 AND ts < $3 GROUP BY 1), \
         rises AS ( \
             SELECT date_bin(make_interval(secs => $4), ts, $2) AS at, name, \
                    CASE WHEN prev IS NULL AND ts > since THEN value \
                         WHEN prev IS NULL THEN 0 \
                         WHEN value >= prev THEN value - prev \
                         ELSE value END AS rise \
               FROM series LEFT JOIN nodes USING (node)), \
         steps AS ( \
             SELECT at, sum(rise) FILTER (WHERE name = ($1::text[])[1]) AS total, \
                    sum(rise) FILTER (WHERE name = ($1::text[])[2]) AS times \
               FROM rises GROUP BY at) \
         SELECT at, CASE WHEN cardinality($1::text[]) = 1 THEN total ELSE total / times END \
           FROM steps \
          WHERE cardinality($1::text[]) = 1 OR times > 0 \
          ORDER BY at",
    )
    .bind(stored_names(metric))
    .bind(from)
    .bind(to)
    .bind(step as f64)
    .bind(labels)
    .bind(NODE_UP)
    .fetch_all(db)
    .await
}

/// Starts the once-a-minute sampler. Process-lifetime supervision: a failed
/// minute is logged and the next one runs.
pub fn spawn(
    db: DbPool,
    migrator: DbPool,
    handle: PrometheusHandle,
    node: String,
    version: &'static str,
) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(SAMPLE_EVERY);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut prepared_for: Option<NaiveDate> = None;
        loop {
            ticker.tick().await;
            let now = Utc::now();
            let today = now.date_naive();
            if prepared_for != Some(today) {
                match ensure_partitions(&migrator, today).await {
                    Ok(()) => {
                        prepared_for = Some(today);
                        match prune(&migrator, today).await {
                            Ok(0) => {}
                            Ok(dropped) => {
                                tracing::info!(dropped, "metrics store: old days dropped")
                            }
                            Err(error) => {
                                tracing::warn!(%error, "metrics store: old days were not dropped")
                            }
                        }
                    }
                    Err(error) => {
                        tracing::warn!(%error, "metrics store: today's partition could not be created");
                        continue;
                    }
                }
            }
            let mut samples = parse(&handle.render());
            // Every series names its node, so counters of different nodes
            // never read as one series (AB10-T1 sums rises per series).
            for sample in &mut samples {
                sample
                    .labels
                    .entry("node".to_owned())
                    .or_insert_with(|| Value::String(node.clone()));
            }
            samples.push(node_up(&node, version));
            if let Err(error) = insert(&db, now, &samples).await {
                tracing::warn!(%error, "metrics store: this minute's samples were not stored");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_metric_is_read_by_what_it_measures() {
        let named = |name: &str| crate::metrics_catalogue::describe(name).unwrap();
        assert_eq!(
            stored_names(named("email_send_total")),
            ["email_send_total"]
        );
        assert_eq!(
            stored_names(named("email_send_duration_seconds")),
            [
                "email_send_duration_seconds_sum",
                "email_send_duration_seconds_count"
            ]
        );
        assert_eq!(gauge_total(named("db_pool_size").unit), "sum");
        assert_eq!(gauge_total(named("db_replica_lag_seconds").unit), "highest");
        assert_eq!(gauge_total(named("redis_up").unit), "average");
    }

    #[test]
    fn a_node_heartbeat_names_the_node_and_version() {
        let sample = node_up("web-1:7865", "2.0.0");
        assert_eq!(sample.name, NODE_UP);
        assert!((sample.value - 1.0).abs() < f64::EPSILON);
        assert_eq!(
            sample.labels.get("node"),
            Some(&Value::String("web-1:7865".into()))
        );
        assert_eq!(
            sample.labels.get("version"),
            Some(&Value::String("2.0.0".into()))
        );
        assert!(node_name(7865).ends_with(":7865"));
    }

    #[test]
    fn metrics_store_keeps_slo_route_buckets_summed_across_status() {
        let text = "            axum_http_requests_duration_seconds_bucket{method=\"POST\",endpoint=\"/api/v1/query/execute\",status=\"200\",le=\"0.1\"} 7
            axum_http_requests_duration_seconds_bucket{method=\"POST\",endpoint=\"/api/v1/query/execute\",status=\"500\",le=\"0.1\"} 2
            axum_http_requests_duration_seconds_bucket{method=\"POST\",endpoint=\"/api/v1/query/execute\",status=\"200\",le=\"+Inf\"} 9
            axum_http_requests_duration_seconds_bucket{method=\"GET\",endpoint=\"/api/v1/not-a-class\",status=\"200\",le=\"0.1\"} 4
            other_seconds_bucket{method=\"POST\",endpoint=\"/api/v1/query/execute\",le=\"0.1\"} 1
";
        let samples = parse(text);
        let kept: Vec<(&str, f64)> = samples
            .iter()
            .map(|s| (s.labels["le"].as_str().unwrap_or_default(), s.value))
            .collect();
        assert_eq!(kept, [("+Inf", 9.0), ("0.1", 9.0)]);
        assert!(samples.iter().all(|s| s.name == SLO_LATENCY_BUCKETS));
        assert!(samples.iter().all(|s| !s.labels.contains_key("status")));
    }

    #[test]
    fn metrics_store_parses_series_and_skips_buckets() {
        let text = "# HELP x y\n# TYPE x counter\n\
            http_requests_total{method=\"GET\",endpoint=\"/api/v1/x\"} 42\n\
            http_duration_seconds_bucket{le=\"0.1\"} 3\n\
            http_duration_seconds_sum 1.5\n\
            pool_size 8\n\
            broken_value{a=\"b\"} NaN\n";
        let samples = parse(text);
        let names: Vec<&str> = samples.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "http_requests_total",
                "http_duration_seconds_sum",
                "pool_size"
            ]
        );
        assert_eq!(samples[0].value, 42.0);
        assert_eq!(
            samples[0].labels.get("method"),
            Some(&Value::String("GET".into()))
        );
        assert!(samples[2].labels.is_empty());
    }

    #[test]
    fn metrics_store_prunes_days_past_the_window() {
        let today = NaiveDate::from_ymd_opt(2026, 10, 14).unwrap();
        let names: Vec<String> = [
            "ops_metric_sample_p20260913",
            "ops_metric_sample_p20260914",
            "ops_metric_sample_p20261014",
            "ops_metric_sample_default",
            "something_else",
        ]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
        assert_eq!(expired(&names, today), ["ops_metric_sample_p20260913"]);
        assert_eq!(partition_name(today), "ops_metric_sample_p20261014");
        assert_eq!(partition_day("ops_metric_sample_p20261014"), Some(today));
        assert_eq!(partition_day("ops_metric_sample_p2026101"), None);
    }
}
