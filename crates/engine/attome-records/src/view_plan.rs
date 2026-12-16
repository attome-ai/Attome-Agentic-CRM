//! AA4-T8: a view's query prepared once and reused: the columns its stored
//! SQL returns (so PostgreSQL is not asked to describe the statement on every
//! request) and the row the main query builds, which leaves out the entity's
//! attributes the view neither shows nor needs.
//!
//! What a narrowed row keeps: the system columns, the columns the view
//! declares, the primary name, the first lookup of a related column
//! (`account_ref.industry`), an amount's currency, the fields a column's
//! link names (`/xrm/x/{{field}}`) and the ones the view's settings name
//! (a kanban's lane), and every column that is no attribute of the entity:
//! the query's author computed it. Only an attribute nobody asked for goes.
//! A view that declares no columns shows what its query returns, whole.
//!
//! Never part of a plan: the record filter, field security and the caller's
//! filters, all applied at run time over the stored SQL.
//!
//! The cache:
//! - Source of truth: the view and its stored query, read on every request,
//!   and the entity's registry entry.
//! - Key: `view:{view_id}:{hash}`, the hash over the SQL, the declared
//!   columns, the settings and the entity's attributes, so an edit to any of
//!   them, on any node, is a new key: a plan can never be a stale one.
//! - TTL: 24 hours. Bounded at 5,000 plans.
//! - Failure: process memory only; a miss prepares the plan again.
//! - Cold start: empty; a view's first read prepares it.

use std::collections::{BTreeSet, HashSet};
use std::sync::{Arc, LazyLock};

use attome_cache::{HotCache, create_hot_cache};
use attome_core::{ALL_SYSTEM_COLS, EntityMeta, quote_ident};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::query_exec::table_definition_names;

/// The whole row of the stored query (alias `t`).
pub(crate) const WHOLE_ROW: &str = "t.*";

static PLANS: LazyLock<HotCache<Arc<ViewPlan>>> =
    LazyLock::new(|| create_hot_cache(5_000, 24 * 60 * 60));

/// One view's prepared query.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ViewPlan {
    /// The stored SQL's output columns, in order.
    pub(crate) output: Vec<String>,
    /// The narrowed row; `None` when the view needs the whole one.
    narrowed: Option<NarrowRow>,
}

#[derive(Debug, PartialEq, Eq)]
struct NarrowRow {
    /// The attributes left out of the answer.
    dropped: HashSet<String>,
    /// What `row_to_json` takes instead of `t.*`; `None` when a `read_time`
    /// formula the view shows may read a dropped attribute, so the row is
    /// read whole and narrowed once the formulas are computed.
    sql: Option<String>,
}

impl ViewPlan {
    /// The narrowed row for a request naming `select`; `None` when it asks
    /// for an attribute the view leaves out, which it may.
    fn row(&self, select: Option<&[String]>) -> Option<&NarrowRow> {
        self.narrowed.as_ref().filter(|row| {
            !select
                .unwrap_or_default()
                .iter()
                .any(|name| row.dropped.contains(first_hop(name)))
        })
    }

    /// What `row_to_json` takes in the main query.
    pub(crate) fn row_sql(&self, select: Option<&[String]>) -> &str {
        self.row(select)
            .and_then(|row| row.sql.as_deref())
            .unwrap_or(WHOLE_ROW)
    }

    /// The attributes to leave out of the answer.
    pub(crate) fn dropped(&self, select: Option<&[String]>) -> Option<&HashSet<String>> {
        self.row(select).map(|row| &row.dropped)
    }
}

/// `account_ref` of `account_ref.industry`; any other name itself.
fn first_hop(name: &str) -> &str {
    name.split_once('.').map_or(name, |(first, _)| first)
}

/// The names inside `{{...}}` in a column's link template.
fn template_names(template: &str) -> impl Iterator<Item = &str> {
    template
        .split("{{")
        .skip(1)
        .filter_map(|rest| rest.split_once("}}").map(|(name, _)| name.trim()))
}

/// Every text value in the view's settings, except in the saved filters,
/// whose fields are compared and not shown.
fn setting_names<'a>(settings: &'a Value, out: &mut BTreeSet<&'a str>) {
    match settings {
        Value::String(text) => {
            out.insert(text);
        }
        Value::Array(items) => items.iter().for_each(|v| setting_names(v, out)),
        Value::Object(entries) => entries
            .iter()
            .filter(|(key, _)| key.as_str() != "filters")
            .for_each(|(_, v)| setting_names(v, out)),
        _ => {}
    }
}

/// The plan of a view whose SQL returns `output`. Pure.
fn plan(
    output: Vec<String>,
    definition: Option<&Value>,
    settings: Option<&Value>,
    entity: Option<&EntityMeta>,
) -> ViewPlan {
    let narrowed = match (definition, entity) {
        (Some(definition), Some(entity)) => narrow(&output, definition, settings, entity),
        _ => None,
    };
    ViewPlan { output, narrowed }
}

fn narrow(
    output: &[String],
    definition: &Value,
    settings: Option<&Value>,
    entity: &EntityMeta,
) -> Option<NarrowRow> {
    let declared = table_definition_names(definition)?;
    let mut asked: BTreeSet<&str> = declared.iter().map(|name| first_hop(name)).collect();
    asked.extend(entity.primary_name_attribute.as_deref());
    let columns = definition
        .as_array()
        .or_else(|| definition.get("columns").and_then(Value::as_array));
    for column in columns.into_iter().flatten() {
        if let Some(template) = column
            .get("route_template")
            .or_else(|| column.get("routeTemplate"))
            .and_then(Value::as_str)
        {
            asked.extend(template_names(template));
        }
    }
    if let Some(settings) = settings {
        setting_names(settings, &mut asked);
    }
    let currencies: Vec<String> = asked
        .iter()
        .map(|name| attome_core::money::companion(name))
        .collect();
    let attributes: HashSet<&str> = entity
        .attrs
        .iter()
        .map(|attr| attr.logicalname.as_str())
        .collect();
    let (dropped, kept): (Vec<&String>, Vec<&String>) = output.iter().partition(|name| {
        attributes.contains(name.as_str())
            && !ALL_SYSTEM_COLS.contains(&name.as_str())
            && !asked.contains(name.as_str())
            && !currencies.contains(name)
    });
    // A column the SQL returns twice cannot be named on its own.
    let distinct: HashSet<&String> = kept.iter().copied().collect();
    if dropped.is_empty() || distinct.len() != kept.len() {
        return None;
    }
    let computed = crate::rule_engine::formula_rules_when(&entity.logicalname, &entity.attrs, true)
        .iter()
        .any(|(name, _)| distinct.contains(name));
    let sql = (!computed).then(|| {
        let columns: Vec<String> = kept
            .iter()
            .map(|name| format!("t.{}", quote_ident(name)))
            .collect();
        format!(
            "(SELECT view_row__ FROM (SELECT {}) AS view_row__)",
            columns.join(", ")
        )
    });
    Some(NarrowRow {
        dropped: dropped.into_iter().cloned().collect(),
        sql,
    })
}

/// What the plan depends on, hashed.
fn key(
    view_id: Uuid,
    sql: &str,
    definition: Option<&Value>,
    settings: Option<&Value>,
    entity: Option<&EntityMeta>,
) -> String {
    let mut hash = Sha256::new();
    let mut part = |text: &str| {
        hash.update(text.len().to_le_bytes());
        hash.update(text.as_bytes());
    };
    part(sql);
    part(&definition.map(Value::to_string).unwrap_or_default());
    part(&settings.map(Value::to_string).unwrap_or_default());
    if let Some(entity) = entity {
        part(&entity.logicalname);
        part(entity.primary_name_attribute.as_deref().unwrap_or_default());
        for attr in &entity.attrs {
            part(&attr.logicalname);
            // Only a formula's options change the plan.
            if attr.is_formula() {
                part(
                    &attr
                        .options
                        .as_ref()
                        .map(Value::to_string)
                        .unwrap_or_default(),
                );
            }
        }
    }
    let hash: String = hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("view:{view_id}:{hash}")
}

/// The prepared plan of the view `view_id` over the stored `sql`, described
/// on `conn` the first time.
pub(crate) async fn prepared(
    conn: &mut sqlx::PgConnection,
    view_id: Uuid,
    sql: &str,
    definition: Option<&Value>,
    settings: Option<&Value>,
    entity: Option<&EntityMeta>,
) -> Result<Arc<ViewPlan>, sqlx::Error> {
    let key = key(view_id, sql, definition, settings, entity);
    if let Some(hit) = PLANS.get(&key).await {
        return Ok(hit);
    }
    let output = crate::query_exec::describe_columns(conn, sql).await?;
    let prepared = Arc::new(plan(output, definition, settings, entity));
    PLANS.insert(key, Arc::clone(&prepared)).await;
    Ok(prepared)
}

#[cfg(test)]
mod tests {
    use super::*;
    use attome_field::FieldType;
    use serde_json::json;

    fn entity(attrs: &[(&str, FieldType, Value)]) -> EntityMeta {
        serde_json::from_value(json!({
            "entity_id": Uuid::nil(),
            "logicalname": "deal",
            "is_append_only": false,
            "primary_name_attribute": "name",
            "attrs": attrs.iter().map(|(name, ft, options)| json!({
                "logicalname": name,
                "field_type_int": ft.to_int(),
                "is_sensitive": false,
                "is_sortable": false,
                "is_filterable": false,
                "options": options,
            })).collect::<Vec<_>>(),
        }))
        .unwrap()
    }

    fn deal() -> EntityMeta {
        entity(&[
            ("name", FieldType::Text, Value::Null),
            ("stage", FieldType::Text, Value::Null),
            ("amount", FieldType::Currency, Value::Null),
            ("amount_currency", FieldType::Text, Value::Null),
            ("account_ref", FieldType::Lookup, Value::Null),
            ("slug", FieldType::Text, Value::Null),
            ("body", FieldType::Text, Value::Null),
        ])
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    fn output() -> Vec<String> {
        names(&[
            "id",
            "row_version",
            "name",
            "stage",
            "amount",
            "amount_currency",
            "account_ref",
            "slug",
            "body",
            "days_open",
        ])
    }

    #[test]
    fn a_view_keeps_what_it_shows_and_drops_the_rest() {
        let view = plan(
            output(),
            Some(&json!([{ "name": "amount" }])),
            None,
            Some(&deal()),
        );
        assert_eq!(
            view.row_sql(None),
            "(SELECT view_row__ FROM (SELECT t.\"id\", t.\"row_version\", t.\"name\", t.\"amount\", \
             t.\"amount_currency\", t.\"days_open\") AS view_row__)"
        );
        let dropped = view.dropped(None).unwrap();
        assert!(dropped.contains("body") && dropped.contains("stage"));
        assert_eq!(view.output, output());
    }

    #[test]
    fn links_settings_and_related_columns_keep_their_fields() {
        let view = plan(
            output(),
            Some(&json!({ "columns": [
                { "logicalName": "account_ref.industry" },
                { "name": "name", "route_template": "/deals/{{slug}}" }
            ] })),
            Some(&json!({
                "state_field": "stage",
                "filters": [{ "field": "body", "op": "is_not_empty" }]
            })),
            Some(&deal()),
        );
        let dropped = view.dropped(None).unwrap();
        assert_eq!(
            dropped,
            &names(&["amount", "amount_currency", "body"])
                .into_iter()
                .collect::<HashSet<_>>()
        );
    }

    #[test]
    fn a_select_outside_the_view_reads_the_whole_row() {
        let view = plan(
            output(),
            Some(&json!([{ "name": "stage" }])),
            None,
            Some(&deal()),
        );
        assert_ne!(view.row_sql(Some(&names(&["stage"]))), WHOLE_ROW);
        for outside in ["body", "account_ref.industry"] {
            let select = names(&["stage", outside]);
            assert_eq!(view.row_sql(Some(&select)), WHOLE_ROW, "{outside}");
            assert!(view.dropped(Some(&select)).is_none(), "{outside}");
        }
    }

    #[test]
    fn a_view_with_nothing_to_leave_out_reads_the_whole_row() {
        let deal = deal();
        // No columns declared, no single entity, or every attribute shown.
        assert_eq!(
            plan(output(), Some(&json!([])), None, Some(&deal)).row_sql(None),
            WHOLE_ROW
        );
        assert_eq!(
            plan(output(), Some(&json!([{ "name": "stage" }])), None, None).row_sql(None),
            WHOLE_ROW
        );
        assert_eq!(
            plan(
                names(&["id", "stage"]),
                Some(&json!([{ "name": "stage" }])),
                None,
                Some(&deal)
            )
            .row_sql(None),
            WHOLE_ROW
        );
        // A column returned twice cannot be named on its own.
        assert_eq!(
            plan(
                names(&["id", "stage", "stage", "body"]),
                Some(&json!([{ "name": "stage" }])),
                None,
                Some(&deal)
            )
            .row_sql(None),
            WHOLE_ROW
        );
    }

    #[test]
    fn any_change_is_a_new_key() {
        let view = Uuid::from_u128(7);
        let definition = json!([{ "name": "stage" }]);
        let deal = deal();
        let base = key(view, "SELECT 1", Some(&definition), None, Some(&deal));
        assert_eq!(
            base,
            key(view, "SELECT 1", Some(&definition), None, Some(&deal))
        );
        let mut grown = deal.clone();
        grown.attrs.pop();
        for other in [
            key(view, "SELECT 2", Some(&definition), None, Some(&deal)),
            key(view, "SELECT 1", Some(&json!([])), None, Some(&deal)),
            key(
                view,
                "SELECT 1",
                Some(&definition),
                Some(&json!({ "lane": "stage" })),
                Some(&deal),
            ),
            key(view, "SELECT 1", Some(&definition), None, Some(&grown)),
            key(
                Uuid::nil(),
                "SELECT 1",
                Some(&definition),
                None,
                Some(&deal),
            ),
        ] {
            assert_ne!(base, other);
        }
    }
}
