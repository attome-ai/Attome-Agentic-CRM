//! A19-T1: a money amount written through generic CRUD carries its currency
//! and is rounded to that currency's decimals.
//!
//! A `currency` attribute `x` keeps its ISO 4217 code in the companion
//! attribute `x_currency` (provisioned beside it by `attome-metadata`). On a
//! write that sets `x`: the code is the one sent, else the one the document
//! names for all its amounts (its text field `currency`: a quote in dollars
//! has a total in dollars), else (an update) the one stored, else the
//! deployment's base currency (`core.base_currency`), and is written with the
//! amount when it was not already; the amount is rounded half away from zero
//! to the code's decimals from the `currency` table (migration 0335), or to
//! more where the attribute keeps more ([`attome_core::money::decimals_kept`]).
//! A code the table does not hold is refused. The lines of a document are in its
//! currency too (`quote_line` links to its `quote`), and a document that
//! changes its currency takes the amounts it already has along, its lines'
//! included: the same numbers, in the new currency.
//!
//! A19-T3: a money attribute whose options carry `fx`
//! ([`attome_core::fx::Conversion`]) and that has its number attributes
//! `x_base` and `x_rate` also stores, on every write that sets its amount,
//! its currency or the date attribute its rate is taken on, the amount in
//! the base currency and the rate used ([`attome_core::fx::rate_on`]): on
//! the record's creation day, another date attribute's day (today while
//! empty) or today. Once the record's stored stage is one of
//! `lock_at_stage.values`, the stored rate is kept. When no rate applies,
//! `missing_rate: block` refuses the write and `warn` (the default) stores
//! no base amount.

use std::collections::{BTreeSet, HashMap};

use std::str::FromStr;

use attome_core::fx::{self, Conversion, MissingRate, RateDate};
use attome_core::money::{
    BASE_CURRENCY_SETTING, DEFAULT_BASE_CURRENCY, companion, decimals_kept, is_code, round,
};
use attome_core::{AttrInfo, EngineState, FieldType, quote_ident};
use attome_types::AppError;
use attome_types::types::FieldError;
use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

/// A money amount being written: (amount attribute, companion, code).
pub type CodedAmount = (String, String, String);

/// The money attributes of `attrs` that have their companion: (amount,
/// companion). A formula or rollup over money is not one: it is computed.
pub fn money_fields(attrs: &[AttrInfo]) -> Vec<(String, String)> {
    attrs
        .iter()
        .filter(|a| a.field_type() == FieldType::Currency)
        .filter_map(|a| {
            let name = companion(&a.logicalname);
            attrs
                .iter()
                .any(|c| c.logicalname == name && c.field_type() == FieldType::Text)
                .then(|| (a.logicalname.clone(), name))
        })
        .collect()
}

/// How many decimals the attribute `name` keeps an amount to whose currency
/// has `currency` of them. Pure.
fn kept(attrs: &[AttrInfo], name: &str, currency: u32) -> u32 {
    let own = attrs.iter().find(|a| a.logicalname == name);
    decimals_kept(own.and_then(|a| a.options.as_ref()), currency)
}

/// The field in which a document names the currency of its amounts.
const DOCUMENT_CURRENCY: &str = "currency";

/// Puts an amount a save-time check worked out into the values it fills in,
/// with its currency beside it. Checks run after [`apply`], so the caller has
/// rounded it. Nothing is put for a field the entity does not have, so a check
/// may name one that a newer pack brings.
pub fn fill_amount(
    filled: &mut Map<String, Value>,
    attrs: &[AttrInfo],
    field: &str,
    amount: Decimal,
    code: &str,
) {
    let Some(attr) = attrs.iter().find(|a| a.logicalname == field) else {
        return;
    };
    filled.insert(field.to_owned(), number_of(amount));
    if attr.field_type() == FieldType::Currency {
        filled.insert(companion(field), Value::String(code.to_owned()));
    }
}

/// How the lines of a document are named: `quote_line`.
const LINE_SUFFIX: &str = "_line";

/// Whether the entity's records name their currency, as text or a choice.
fn names_currency(attrs: &[AttrInfo]) -> bool {
    attrs.iter().any(|a| {
        a.logicalname == DOCUMENT_CURRENCY
            && matches!(a.field_type(), FieldType::Text | FieldType::Choice)
    })
}

/// Whether the entity has money and a field naming its currency.
fn is_document(attrs: &[AttrInfo]) -> bool {
    names_currency(attrs) && attrs.iter().any(|a| a.field_type() == FieldType::Currency)
}

/// The currency code `obj` gives its document, when the entity has money and
/// a field for it. Pure.
fn document_currency<'a>(attrs: &[AttrInfo], obj: &'a Map<String, Value>) -> Option<&'a str> {
    is_document(attrs)
        .then(|| obj.get(DOCUMENT_CURRENCY).and_then(Value::as_str))
        .flatten()
        .filter(|c| !c.is_empty())
}

/// The document an entity's records are lines of, and the lines' link to it.
pub(crate) fn document_of(
    state: &EngineState,
    entity: &str,
    attrs: &[AttrInfo],
) -> Option<(String, String)> {
    let registry = state.entities.load();
    let document = registry.get(entity.strip_suffix(LINE_SUFFIX)?)?;
    if !names_currency(&document.attrs) {
        return None;
    }
    let link = attrs
        .iter()
        .find(|a| a.lookup_entity_ref == Some(document.entity_id))?;
    Some((document.logicalname.clone(), link.logicalname.clone()))
}

/// The currency of the document a line belongs to: the one `obj` links to,
/// else the one the stored line does. `None` for a record that is no line.
async fn line_currency(
    conn: &mut PgConnection,
    state: &EngineState,
    entity: &str,
    record: Option<Uuid>,
    attrs: &[AttrInfo],
    obj: &Map<String, Value>,
) -> Result<Option<String>, AppError> {
    let Some((document, link)) = document_of(state, entity, attrs) else {
        return Ok(None);
    };
    let sent = obj
        .get(&link)
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id).ok());
    let id = match (sent, record) {
        (Some(id), _) => Some(id),
        (None, Some(line)) => {
            let sql = format!(
                "SELECT {} FROM {} WHERE id = $1",
                quote_ident(&link),
                quote_ident(entity)
            );
            sqlx::query_scalar::<_, Option<Uuid>>(&attome_db::tag_dynamic("records.money", &sql))
                .bind(line)
                .fetch_optional(&mut *conn)
                .await
                .map_err(AppError::internal)?
                .flatten()
        }
        (None, None) => None,
    };
    match id {
        Some(id) => stored_code(conn, &document, id, DOCUMENT_CURRENCY).await,
        None => Ok(None),
    }
}

/// Moves a document's lines to the currency it was given: the same numbers,
/// rounded to what that currency has or the field keeps. A line counts as
/// changed once, however many amounts of it move.
async fn move_lines(
    conn: &mut PgConnection,
    state: &EngineState,
    entity: &str,
    document: Uuid,
    code: &str,
    places: u32,
) -> Result<(), AppError> {
    let line = format!("{entity}{LINE_SUFFIX}");
    let (link, fields) = {
        let registry = state.entities.load();
        let Some(lines) = registry.get(&line) else {
            return Ok(());
        };
        let Some((_, link)) = document_of(state, &line, &lines.attrs) else {
            return Ok(());
        };
        let fields: Vec<(String, String, u32)> = money_fields(&lines.attrs)
            .into_iter()
            .map(|(amount, companion)| {
                let places = kept(&lines.attrs, &amount, places);
                (amount, companion, places)
            })
            .collect();
        (link, fields)
    };
    if fields.is_empty() {
        return Ok(());
    }
    let mut moved: BTreeSet<Uuid> = BTreeSet::new();
    for (amount, companion, places) in &fields {
        let sql = format!(
            "UPDATE {line} SET {amount} = round({amount}, $3), {companion} = $2 \
              WHERE {link} = $1 AND is_active IS NOT FALSE \
                AND {amount} IS NOT NULL AND {companion} IS DISTINCT FROM $2 \
              RETURNING id",
            line = quote_ident(&line),
            amount = quote_ident(amount),
            companion = quote_ident(companion),
            link = quote_ident(&link),
        );
        let ids: Vec<Uuid> = sqlx::query_scalar(&attome_db::tag_dynamic("records.money", &sql))
            .bind(document)
            .bind(code)
            .bind(i32::try_from(*places).unwrap_or(2))
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::internal)?;
        moved.extend(ids);
    }
    if moved.is_empty() {
        return Ok(());
    }
    let moved: Vec<Uuid> = moved.into_iter().collect();
    let sql = format!(
        "UPDATE {} SET row_version = row_version + 1, modified_at = now() WHERE id = ANY($1)",
        quote_ident(&line)
    );
    sqlx::query(&attome_db::tag_dynamic("records.money", &sql))
        .bind(&moved)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    attome_core::change_feed::emit_many(conn, &line, &moved, attome_core::ChangeOperation::Update)
        .await
}

/// The money attributes a stored record has an amount in, of `fields`.
async fn stored_amounts(
    conn: &mut PgConnection,
    entity: &str,
    record: Uuid,
    fields: &[(String, String)],
) -> Result<Vec<(String, String)>, AppError> {
    if fields.is_empty() {
        return Ok(Vec::new());
    }
    let names: Vec<&str> = fields.iter().map(|(amount, _)| amount.as_str()).collect();
    // `t.*` is the whole record, also where a field of it is called `t`.
    let present: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT f.name FROM {} t CROSS JOIN unnest($2::text[]) AS f(name) \
          WHERE t.id = $1 AND to_jsonb(t.*) ->> f.name IS NOT NULL",
        quote_ident(entity)
    ))
    .bind(record)
    .bind(&names)
    .fetch_all(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(fields
        .iter()
        .filter(|(amount, _)| present.contains(amount))
        .cloned()
        .collect())
}

/// The deployment's base currency.
pub fn base_currency(state: &EngineState) -> String {
    attome_core::setting_registry()
        .get(BASE_CURRENCY_SETTING)
        .map(|d| state.settings.load().resolve(d, None, None).0)
        .and_then(|v| v.as_str().map(str::to_owned))
        .filter(|c| is_code(c))
        .unwrap_or_else(|| DEFAULT_BASE_CURRENCY.to_owned())
}

/// The body with each money amount's currency filled in and the amount
/// rounded; `None` when it sets no money amount or currency. `record` is the
/// record an update changes (its stored currency is kept when the body names
/// none); `None` on create.
pub async fn apply(
    conn: &mut PgConnection,
    state: &EngineState,
    entity: &str,
    record: Option<Uuid>,
    attrs: &[AttrInfo],
    obj: &Map<String, Value>,
) -> Result<Option<Map<String, Value>>, AppError> {
    let fields: Vec<(String, String)> = money_fields(attrs)
        .into_iter()
        .filter(|(amount, code)| obj.contains_key(amount) || obj.contains_key(code))
        .collect();
    let converting: Vec<Converting> = converting(attrs)
        .into_iter()
        .filter(|c| {
            obj.contains_key(&c.amount)
                || obj.contains_key(&c.code)
                || c.date_attribute
                    .as_ref()
                    .is_some_and(|d| obj.contains_key(d))
        })
        .collect();
    // A document's own currency (`quote.currency`) is a plain text field, so
    // nothing else would notice "XXX" or "riyal".
    if let Some(code) = document_currency(attrs, obj) {
        let known = match is_code(code) {
            true => currency_decimals(conn, &[code]).await?.get(code).copied(),
            false => None,
        };
        let Some(places) = known else {
            return Err(AppError::FieldValidation(vec![FieldError {
                field: DOCUMENT_CURRENCY.to_owned(),
                code: "invalid".to_owned(),
                message: format!("{DOCUMENT_CURRENCY}: '{code}' is not a known currency code"),
            }]));
        };
        if let Some(id) = record {
            move_lines(conn, state, entity, id, code, places).await?;
        }
    }
    // The amounts a document already has move to its new currency with it.
    let moved = match (record, document_currency(attrs, obj)) {
        (Some(id), Some(_)) => {
            let idle: Vec<(String, String)> = money_fields(attrs)
                .into_iter()
                .filter(|f| !fields.contains(f))
                .collect();
            stored_amounts(conn, entity, id, &idle).await?
        }
        _ => Vec::new(),
    };
    if fields.is_empty() && converting.is_empty() && moved.is_empty() {
        return Ok(None);
    }
    // An amount sent without its currency is in the document's.
    let bare = fields.iter().any(|(amount, code)| {
        obj.get(amount).is_some_and(|v| !v.is_null())
            && !obj.get(code).is_some_and(Value::is_string)
    });
    let document = match (document_currency(attrs, obj), record) {
        (Some(code), _) => Some(code.to_owned()),
        (None, _) if !bare => None,
        (None, Some(id)) if is_document(attrs) => {
            stored_code(conn, entity, id, DOCUMENT_CURRENCY).await?
        }
        (None, _) => line_currency(conn, state, entity, record, attrs, obj).await?,
    };
    let base = base_currency(state);
    let mut out = obj.clone();
    if let Some(code) = &document {
        for (_, code_field) in &moved {
            out.insert(code_field.clone(), Value::String(code.clone()));
        }
    }
    let mut codes: Vec<CodedAmount> = Vec::new();
    for (amount, code_field) in &fields {
        let sent = obj
            .get(code_field)
            .and_then(Value::as_str)
            .map(str::to_owned);
        let has_amount = obj.get(amount).is_some_and(|v| !v.is_null());
        let code = match sent {
            Some(code) => code,
            None if !has_amount => continue,
            None => {
                let stored = match (&document, record) {
                    (Some(code), _) => Some(code.clone()),
                    (None, Some(id)) => stored_code(conn, entity, id, code_field).await?,
                    (None, None) => None,
                };
                let code = stored.unwrap_or_else(|| base.clone());
                out.insert(code_field.clone(), Value::String(code.clone()));
                code
            }
        };
        codes.push((amount.clone(), code_field.clone(), code));
    }
    let wanted: BTreeSet<&str> = codes.iter().map(|(_, _, c)| c.as_str()).collect();
    let decimals = currency_decimals(conn, &wanted.into_iter().collect::<Vec<_>>()).await?;
    let failures = round_amounts(&mut out, attrs, &codes, &decimals);
    if !failures.is_empty() {
        return Err(AppError::FieldValidation(failures));
    }
    if !converting.is_empty() {
        let failures =
            convert_amounts(conn, state, entity, record, &base, &converting, &mut out).await?;
        if !failures.is_empty() {
            return Err(AppError::FieldValidation(failures));
        }
    }
    Ok(Some(out))
}

/// A19-T3: a money attribute that converts into the base currency.
#[derive(Debug)]
struct Converting {
    amount: String,
    code: String,
    conversion: Conversion,
    /// The date attribute the rate is taken on, when the record has it.
    date_attribute: Option<String>,
    /// The stage attribute that locks the rate, when the record has it.
    stage_attribute: Option<String>,
}

/// The money attributes of `attrs` that convert: `options.fx` set, and the
/// number attributes `<name>_base` and `<name>_rate` present.
fn converting(attrs: &[AttrInfo]) -> Vec<Converting> {
    let has = |name: &str, ok: &dyn Fn(FieldType) -> bool| {
        attrs
            .iter()
            .any(|a| a.logicalname == name && ok(a.field_type()))
    };
    money_fields(attrs)
        .into_iter()
        .filter_map(|(amount, code)| {
            let attr = attrs.iter().find(|a| a.logicalname == amount)?;
            let conversion = Conversion::from_options(attr.options.as_ref())
                .ok()
                .flatten()?;
            let number = |t: FieldType| t == FieldType::Number;
            if !has(&fx::base_field(&amount), &number) || !has(&fx::rate_field(&amount), &number) {
                return None;
            }
            let date_attribute = match &conversion.rate_date {
                RateDate::Attribute(name) if has(name, &|t: FieldType| t.is_temporal()) => {
                    Some(name.clone())
                }
                _ => None,
            };
            let stage_attribute = conversion
                .lock_at_stage
                .as_ref()
                .map(|l| l.attribute.clone())
                .filter(|name| has(name, &|_: FieldType| true));
            Some(Converting {
                amount,
                code,
                conversion,
                date_attribute,
                stage_attribute,
            })
        })
        .collect()
}

/// What a converting write needs from the stored record.
#[derive(Debug, Default)]
struct Stored {
    amount: Option<Decimal>,
    code: Option<String>,
    rate: Option<Decimal>,
    created: Option<NaiveDate>,
    stage: Option<String>,
    day: Option<NaiveDate>,
}

async fn stored_for(
    conn: &mut PgConnection,
    entity: &str,
    record: Uuid,
    c: &Converting,
) -> Result<Stored, AppError> {
    let stage = c
        .stage_attribute
        .as_deref()
        .map_or("NULL::text".to_owned(), |s| {
            format!("{}::text", quote_ident(s))
        });
    let day = c
        .date_attribute
        .as_deref()
        .map_or("NULL::date".to_owned(), |d| {
            format!("{}::date", quote_ident(d))
        });
    let sql = format!(
        "SELECT {}::text, {}::text, {}::text, created_at::date, {stage}, {day} \
           FROM {} WHERE id = $1",
        quote_ident(&c.amount),
        quote_ident(&c.code),
        quote_ident(&fx::rate_field(&c.amount)),
        quote_ident(entity)
    );
    type Row = (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<NaiveDate>,
        Option<String>,
        Option<NaiveDate>,
    );
    let row: Option<Row> = sqlx::query_as(&attome_db::tag_dynamic("records.money_fx", &sql))
        .bind(record)
        .fetch_optional(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    let decimal = |s: Option<String>| s.and_then(|s| Decimal::from_str(s.trim()).ok());
    Ok(row
        .map(|(amount, code, rate, created, stage, day)| Stored {
            amount: decimal(amount),
            code: code.map(|c| c.trim().to_owned()).filter(|c| is_code(c)),
            rate: decimal(rate),
            created,
            stage,
            day,
        })
        .unwrap_or_default())
}

/// A JSON amount as a decimal: a number, or a string holding one.
pub fn decimal_of(value: &Value) -> Option<Decimal> {
    match value {
        Value::Number(n) => Decimal::from_str(&n.to_string())
            .or_else(|_| Decimal::from_scientific(&n.to_string()))
            .ok(),
        Value::String(s) => Decimal::from_str(s.trim()).ok(),
        _ => None,
    }
}

/// A decimal as a JSON number.
pub fn number_of(value: Decimal) -> Value {
    serde_json::Number::from_str(&value.normalize().to_string())
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// The day a date or date-time JSON value falls on.
fn day_of(value: &Value) -> Option<NaiveDate> {
    let s = value.as_str()?;
    NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok()
}

/// The deployment's preferred rate source, when set.
fn preferred_source(state: &EngineState) -> Option<String> {
    attome_core::setting_registry()
        .get(fx::SOURCE_SETTING)
        .map(|d| state.settings.load().resolve(d, None, None).0)
        .and_then(|v| v.as_str().map(str::to_owned))
        .filter(|s| fx::is_source(s))
}

/// Writes `<name>_base` and `<name>_rate` for each of `converting` into
/// `out`; answers a failure for each amount whose rate is missing under
/// `missing_rate: block`.
async fn convert_amounts(
    conn: &mut PgConnection,
    state: &EngineState,
    entity: &str,
    record: Option<Uuid>,
    base: &str,
    converting: &[Converting],
    out: &mut Map<String, Value>,
) -> Result<Vec<FieldError>, AppError> {
    let today = chrono::Utc::now().date_naive();
    let preferred = preferred_source(state);
    let places = currency_decimals(conn, &[base])
        .await?
        .get(base)
        .copied()
        .unwrap_or(2);
    let mut failures = Vec::new();
    for c in converting {
        let stored = match record {
            Some(id) => stored_for(conn, entity, id, c).await?,
            None => Stored::default(),
        };
        let (base_name, rate_name) = (fx::base_field(&c.amount), fx::rate_field(&c.amount));
        let amount = match out.get(&c.amount) {
            Some(value) => decimal_of(value),
            None => stored.amount,
        };
        let Some(amount) = amount else {
            out.insert(base_name, Value::Null);
            out.insert(rate_name, Value::Null);
            continue;
        };
        let code = out
            .get(&c.code)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or(stored.code)
            .unwrap_or_else(|| base.to_owned());
        let locked = c
            .conversion
            .is_locked(stored.stage.as_deref())
            .then_some(stored.rate)
            .flatten();
        let day = match &c.conversion.rate_date {
            RateDate::RecordDate => stored.created.unwrap_or(today),
            RateDate::Today => today,
            RateDate::Attribute(_) => match c.date_attribute.as_ref().and_then(|d| out.get(d)) {
                Some(value) => day_of(value),
                None => stored.day,
            }
            .unwrap_or(today),
        };
        let rate = match locked {
            Some(rate) => Some(rate),
            None => fx::rate_on(&mut *conn, &code, base, day, preferred.as_deref())
                .await
                .map_err(AppError::internal)?
                .map(|applied| applied.rate),
        };
        match rate {
            Some(rate) => {
                out.insert(base_name, number_of(fx::convert(amount, rate, places)));
                out.insert(rate_name, number_of(rate));
            }
            None if c.conversion.missing_rate == MissingRate::Block => {
                failures.push(FieldError {
                    field: c.amount.clone(),
                    code: "missing_rate".to_owned(),
                    message: format!(
                        "{}: no {code} to {base} exchange rate on or before {day}",
                        c.amount
                    ),
                });
            }
            None => {
                tracing::warn!(
                    %entity, field = %c.amount, %code, %base, %day,
                    "no exchange rate applies; the amount is stored without a base amount"
                );
                out.insert(base_name, Value::Null);
                out.insert(rate_name, Value::Null);
            }
        }
    }
    Ok(failures)
}

/// Rounds each `(amount, companion, code)` amount in `body` to its code's
/// `decimals`, or to the ones its attribute keeps, and answers a failure for
/// each code not among them. Pure.
pub fn round_amounts(
    body: &mut Map<String, Value>,
    attrs: &[AttrInfo],
    codes: &[CodedAmount],
    decimals: &HashMap<String, u32>,
) -> Vec<FieldError> {
    let mut failures = Vec::new();
    for (amount, code_field, code) in codes {
        let Some(places) = decimals.get(code) else {
            failures.push(FieldError {
                field: code_field.clone(),
                code: "invalid".to_owned(),
                message: format!("{code_field}: unknown currency {code}"),
            });
            continue;
        };
        let places = kept(attrs, amount, *places);
        if let Some(rounded) = body.get(amount).and_then(|v| round(v, places)) {
            body.insert(amount.clone(), rounded);
        }
    }
    failures
}

/// The currency stored on `record` in `code_field`.
async fn stored_code(
    conn: &mut PgConnection,
    entity: &str,
    record: Uuid,
    code_field: &str,
) -> Result<Option<String>, AppError> {
    let sql = format!(
        "SELECT {}::text FROM {} WHERE id = $1",
        quote_ident(code_field),
        quote_ident(entity)
    );
    let code: Option<Option<String>> =
        sqlx::query_scalar(&attome_db::tag_dynamic("records.money", &sql))
            .bind(record)
            .fetch_optional(&mut *conn)
            .await
            .map_err(AppError::internal)?;
    Ok(code
        .flatten()
        .map(|c| c.trim().to_owned())
        .filter(|c| is_code(c)))
}

/// The decimals of each of `codes` the `currency` table holds.
async fn currency_decimals(
    conn: &mut PgConnection,
    codes: &[&str],
) -> Result<HashMap<String, u32>, AppError> {
    let rows: Vec<(String, i16)> =
        sqlx::query_as("SELECT code::text, decimals FROM currency WHERE code::text = ANY($1)")
            .bind(codes)
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .map(|(code, places)| (code, u32::try_from(places).unwrap_or(2)))
        .collect())
}

#[cfg(test)]
mod money_currency {
    use super::*;
    use serde_json::json;

    fn attr(name: &str, ft: FieldType) -> AttrInfo {
        serde_json::from_value(json!({
            "logicalname": name,
            "field_type_int": ft.to_int(),
            "is_sensitive": false,
            "is_sortable": false,
            "is_filterable": false,
        }))
        .expect("attr")
    }

    #[test]
    fn money_currency_pairs_an_amount_with_its_companion() {
        let attrs = [
            attr("total", FieldType::Currency),
            attr("total_currency", FieldType::Text),
            attr("fee", FieldType::Currency),
            attr("count", FieldType::Number),
        ];
        assert_eq!(
            money_fields(&attrs),
            vec![("total".to_owned(), "total_currency".to_owned())]
        );
    }

    #[test]
    fn money_currency_rounds_each_amount_to_its_currency() {
        let mut body: Map<String, Value> = serde_json::from_value(json!({
            "total": 10.12345, "total_currency": "KWD",
            "fee": 99.5, "fee_currency": "JPY",
            "net": 7.45678, "net_currency": "SAR",
            "piece": 0.0451239, "piece_currency": "SAR",
        }))
        .expect("body");
        let codes: [CodedAmount; 4] = [
            ("total".into(), "total_currency".into(), "KWD".into()),
            ("fee".into(), "fee_currency".into(), "JPY".into()),
            ("net".into(), "net_currency".into(), "SAR".into()),
            ("piece".into(), "piece_currency".into(), "SAR".into()),
        ];
        let mut piece = attr("piece", FieldType::Currency);
        piece.options = Some(json!({ "decimals": 6 }));
        let attrs = [attr("total", FieldType::Currency), piece];
        let decimals = HashMap::from([
            ("KWD".to_owned(), 3),
            ("JPY".to_owned(), 0),
            ("SAR".to_owned(), 2),
        ]);
        assert!(round_amounts(&mut body, &attrs, &codes, &decimals).is_empty());
        assert_eq!(body["total"], json!(10.123));
        assert_eq!(body["fee"], json!(100));
        assert_eq!(body["net"], json!(7.46));
        assert_eq!(
            body["piece"],
            json!(0.045124),
            "as fine as its field keeps it"
        );
    }

    #[test]
    fn fx_convert_finds_the_converting_attributes() {
        let mut total = attr("total", FieldType::Currency);
        total.options = Some(json!({"fx": {"rate_date": "attribute:closed_on",
            "lock_at_stage": {"attribute": "stage", "values": ["won"]}}}));
        let mut fee = attr("fee", FieldType::Currency);
        fee.options = Some(json!({"fx": {}}));
        let attrs = [
            total,
            attr("total_currency", FieldType::Text),
            attr("total_base", FieldType::Number),
            attr("total_rate", FieldType::Number),
            attr("closed_on", FieldType::Date),
            attr("stage", FieldType::Choice),
            // No `fee_base`/`fee_rate`: not converted.
            fee,
            attr("fee_currency", FieldType::Text),
        ];
        let found = converting(&attrs);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].amount, "total");
        assert_eq!(found[0].date_attribute.as_deref(), Some("closed_on"));
        assert_eq!(found[0].stage_attribute.as_deref(), Some("stage"));
    }

    #[test]
    fn fx_convert_reads_amounts_and_days() {
        assert_eq!(decimal_of(&json!(10.5)), Decimal::from_str("10.5").ok());
        assert_eq!(decimal_of(&json!("3.75")), Decimal::from_str("3.75").ok());
        assert_eq!(decimal_of(&json!(null)), None);
        assert_eq!(number_of(Decimal::from_str("375.00").unwrap()), json!(375));
        assert_eq!(
            number_of(Decimal::from_str("3.7510000000").unwrap()),
            json!(3.751)
        );
        assert_eq!(
            day_of(&json!("2026-10-05T23:00:00Z")),
            NaiveDate::from_ymd_opt(2026, 10, 5)
        );
        assert_eq!(
            day_of(&json!("2026-10-05")),
            NaiveDate::from_ymd_opt(2026, 10, 5)
        );
        assert_eq!(day_of(&json!("soon")), None);
    }

    #[test]
    fn money_currency_refuses_an_unknown_currency() {
        let mut body: Map<String, Value> =
            serde_json::from_value(json!({"total": 1.5, "total_currency": "XXX"})).expect("body");
        let codes: [CodedAmount; 1] = [("total".into(), "total_currency".into(), "XXX".into())];
        let failures = round_amounts(&mut body, &[], &codes, &HashMap::new());
        assert_eq!(failures.len(), 1);
        assert_eq!(failures[0].field, "total_currency");
        assert_eq!(body["total"], json!(1.5));
    }
}
