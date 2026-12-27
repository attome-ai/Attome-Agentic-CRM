//! Quote versions and pricing (roadmap D9-T2).
//!
//! - **Pricing.** A quote's lines are priced through D8's price resolution
//!   ([`crate::price_resolution::resolve`]): the account's own price, else
//!   the active price list in the quote's currency with its quantity
//!   breaks, per unit of the product's default unit ([`unit_price`]). A line
//!   saved without a price gets it that way ([`crate::line_prices`]);
//!   `reprice` prices every line of a draft again, in one transaction at the
//!   quote's row version, and refuses when a product has no price, naming it.
//! - **Adding up** ([`totals`]). A quote's own discount falls on its lines
//!   ([`shares`]), and VAT is due on what is left of each, rounded per line.
//!   The order made from the quote carries those shares as line discounts and
//!   its invoice the same lines, so all three come to the same amount.
//! - **Versions.** A new version copies the quote and its lines in one
//!   transaction: same quote number, the next version number, `draft`, not
//!   primary. A quote that has expired starts again today, for as long as it
//!   was valid before. The earlier version stays as it was.
//! - **Primary.** One primary quote per deal: making a quote primary
//!   clears the flag on the deal's others, under the deal's row lock. The
//!   deal's lines then follow the primary through D6-T7's sync
//!   (`/api/v1/sales/opportunities/{id}/sync`), which settles conflicts with the
//!   person rather than overwriting the deal behind their back.

use std::collections::HashMap;
use std::str::FromStr;

use attome_billing::tax::round;
use attome_core::EngineState;
use attome_records::document_totals::settle;
use attome_records::entity_mutation::{MutationMode, Principal, update_one_as};
use attome_records::money::number_of;
use attome_security::SecurityContextExt;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use chrono::{NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::Serialize;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::line_totals::Quote;
use crate::price_resolution::{
    AccountPrice, ListItem, PriceBreak, PriceList, PriceRequest, ResolvedPrice, UnitFactors,
    Validity, resolve,
};

pub(crate) fn dec(raw: Option<String>) -> Decimal {
    raw.and_then(|s| Decimal::from_str(s.trim()).ok())
        .unwrap_or(Decimal::ZERO)
}

pub(crate) fn opt_dec(raw: Option<String>) -> Option<Decimal> {
    raw.and_then(|s| Decimal::from_str(s.trim()).ok())
}

/// What D8 needs to price one product for one account.
#[derive(Debug, Clone, Default)]
pub struct PriceInputs {
    pub account_prices: Vec<AccountPrice>,
    pub lists: Vec<PriceList>,
    pub factors: UnitFactors,
    pub default_unit: Option<Uuid>,
}

type ListRow = (
    Uuid,
    Option<String>,
    Option<bool>,
    Option<NaiveDate>,
    Option<NaiveDate>,
    Option<Uuid>,
    Option<String>,
    Option<Uuid>,
);

/// An account price row: id, currency, price, valid from, valid to.
type AccountPriceRow = (
    Uuid,
    Option<String>,
    Option<String>,
    Option<NaiveDate>,
    Option<NaiveDate>,
);

/// A price break row: id, item, minimum quantity, price, discount percent.
type PriceBreakRow = (Uuid, Uuid, Option<String>, Option<String>, Option<String>);

/// Loads the account's prices, the price lists in `currency` with their
/// item and breaks for the product, and the units' conversion factors.
pub async fn load_price_inputs(
    conn: &mut PgConnection,
    account: Option<Uuid>,
    product: Uuid,
    currency: &str,
) -> Result<PriceInputs, AppError> {
    let mut inputs = PriceInputs::default();
    if let Some(account) = account {
        let rows: Vec<AccountPriceRow> =
            sqlx::query_as(
                "SELECT id, currency, price::text, valid_from::date, valid_to::date FROM account_price \
                  WHERE account_ref = $1 AND product_ref = $2 AND (is_active IS NULL OR is_active = true)",
            )
            .bind(account)
            .bind(product)
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::internal)?;
        inputs.account_prices = rows
            .into_iter()
            .map(|(id, cur, price, from, to)| AccountPrice {
                id,
                currency: cur.unwrap_or_default(),
                price: dec(price),
                valid: Validity { from, to },
            })
            .collect();
    }
    let lists: Vec<ListRow> = sqlx::query_as(
        "SELECT pl.id, pl.currency, pl.is_active_list, pl.valid_from::date, pl.valid_to::date, \
                i.id, COALESCE(i.list_price, i.price)::text, i.unit_ref \
           FROM price_list pl \
           LEFT JOIN price_list_item i ON i.price_list_ref = pl.id AND i.product_ref = $1 \
                                      AND (i.is_active IS NULL OR i.is_active = true) \
          WHERE upper(pl.currency) = upper($2) AND (pl.is_active IS NULL OR pl.is_active = true)",
    )
    .bind(product)
    .bind(currency)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let item_ids: Vec<Uuid> = lists.iter().filter_map(|l| l.5).collect();
    let breaks: Vec<PriceBreakRow> = sqlx::query_as(
        "SELECT id, price_list_item_ref, min_quantity::text, price::text, discount_percent::text \
               FROM price_break WHERE price_list_item_ref = ANY($1) \
                AND (is_active IS NULL OR is_active = true)",
    )
    .bind(&item_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let mut by_item: HashMap<Uuid, Vec<PriceBreak>> = HashMap::new();
    for (id, item, min, price, pct) in breaks {
        by_item.entry(item).or_default().push(PriceBreak {
            id,
            min_quantity: dec(min),
            price: opt_dec(price),
            discount_percent: opt_dec(pct),
        });
    }
    let mut units: Vec<Uuid> = lists.iter().filter_map(|l| l.7).collect();
    inputs.default_unit =
        sqlx::query_scalar::<_, Option<Uuid>>("SELECT default_unit_ref FROM product WHERE id = $1")
            .bind(product)
            .fetch_optional(&mut *conn)
            .await
            .map_err(AppError::internal)?
            .flatten();
    units.extend(inputs.default_unit);
    inputs.lists = lists
        .into_iter()
        .map(|(id, cur, active, from, to, item, price, unit)| PriceList {
            id,
            currency: cur.unwrap_or_default(),
            active: active == Some(true),
            valid: Validity { from, to },
            item: item.map(|item_id| ListItem {
                id: item_id,
                list_price: dec(price.clone()),
                unit,
                breaks: by_item.remove(&item_id).unwrap_or_default(),
            }),
        })
        .collect();
    let factors: Vec<(Uuid, Option<String>)> =
        sqlx::query_as("SELECT id, conversion_factor::text FROM unit WHERE id = ANY($1)")
            .bind(&units)
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::internal)?;
    inputs.factors = factors
        .into_iter()
        .filter_map(|(id, f)| opt_dec(f).map(|f| (id, f)))
        .collect();
    Ok(inputs)
}

/// What one of `product` costs `account` today when it buys `quantity`;
/// `None` without a price.
pub async fn unit_price(
    conn: &mut PgConnection,
    account: Option<Uuid>,
    product: Uuid,
    currency: &str,
    quantity: Decimal,
) -> Result<Option<ResolvedPrice>, AppError> {
    let inputs = load_price_inputs(conn, account, product, currency).await?;
    let request = PriceRequest {
        currency: currency.to_owned(),
        date: Utc::now().date_naive(),
        quantity,
        unit: None,
        default_unit: inputs.default_unit,
        account_price_list: None,
    };
    Ok(resolve(
        &request,
        &inputs.account_prices,
        &[],
        &inputs.lists,
        &inputs.factors,
    ))
}

/// A line of a quote or an order, as the document adds it up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SoldLine {
    pub quantity: Decimal,
    pub unit_price: Decimal,
    /// Off the line, an amount.
    pub discount: Decimal,
    /// The line's VAT percent, when it is known.
    pub vat_rate: Option<Decimal>,
    /// The VAT the line has, before the document's own discount.
    pub tax: Decimal,
}

impl SoldLine {
    /// Quantity times price, as the document shows it. Pure.
    pub fn gross(&self, places: u32) -> Decimal {
        round(self.quantity * self.unit_price, places)
    }

    /// What the line comes to before VAT, never below zero. Pure.
    pub fn net(&self, places: u32) -> Decimal {
        (self.gross(places) - self.discount).max(Decimal::ZERO)
    }

    /// The VAT due when the line comes to `net`: by its rate, else that part
    /// of the VAT it has. Pure.
    pub fn vat_on(&self, net: Decimal, places: u32) -> Decimal {
        let own = self.net(places);
        match self.vat_rate {
            Some(rate) => round(net * rate / Decimal::ONE_HUNDRED, places),
            None if own.is_zero() => Decimal::ZERO,
            None => round(self.tax * net / own, places),
        }
    }
}

/// How a document's own discount falls on its lines, each line's share. The
/// shares are cut from the running total, so they come to exactly the
/// discount and no line gives more than it has. Pure.
pub fn shares(lines: &[SoldLine], discount_percent: Decimal, places: u32) -> Vec<Decimal> {
    let part = discount_percent.clamp(Decimal::ZERO, Decimal::ONE_HUNDRED) / Decimal::ONE_HUNDRED;
    let mut running = Decimal::ZERO;
    let mut given = Decimal::ZERO;
    lines
        .iter()
        .map(|line| {
            running += line.net(places);
            let share = round(running * part, places) - given;
            given += share;
            share
        })
        .collect()
}

/// The quote's totals from its lines and its own discount percent. Pure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, ToSchema)]
pub struct QuoteTotals {
    #[schema(value_type = String)]
    pub subtotal: Decimal,
    #[schema(value_type = String)]
    pub discount_total: Decimal,
    #[schema(value_type = String)]
    pub vat_estimate: Decimal,
    #[schema(value_type = String)]
    pub grand_total: Decimal,
}

/// What the lines come to with the document's own discount, to `places`
/// decimals. Pure.
pub fn totals(lines: &[SoldLine], discount_percent: Decimal, places: u32) -> QuoteTotals {
    let mut sums = QuoteTotals::default();
    let mut net_total = Decimal::ZERO;
    for (line, share) in lines.iter().zip(shares(lines, discount_percent, places)) {
        let net = line.net(places) - share;
        sums.subtotal += line.gross(places);
        sums.vat_estimate += line.vat_on(net, places);
        net_total += net;
    }
    sums.discount_total = sums.subtotal - net_total;
    sums.grand_total = net_total + sums.vat_estimate;
    sums
}

fn data_uuid(data: &Value, key: &str) -> Option<Uuid> {
    data.get(key)
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
}

fn data_text(data: &Value, key: &str) -> Option<String> {
    match data.get(key) {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

/// A line to price again: id, product and its name, quantity, price, version.
type LineRow = (
    Uuid,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    i64,
);

/// The result of a reprice.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct QuoteRepriced {
    pub quote_id: Uuid,
    pub lines: usize,
    pub totals: QuoteTotals,
    pub row_version: i64,
}

/// Writes what was done to a quote in the transaction that did it.
async fn audited(
    tx: &mut attome_db::Tx<'_>,
    state: &EngineState,
    ctx: &SecurityContext,
    quote: Uuid,
    event: &'static str,
    comment: String,
) -> Result<(), AppError> {
    attome_audit::write_business_event_in_tx(
        tx,
        &attome_audit::audit_service(state),
        attome_audit::BusinessEvent::new(
            "quote",
            quote,
            attome_audit::AuditOperation::Update,
            event,
            ctx.user_id,
        )
        .comment(comment),
    )
    .await
    .map(drop)
}

/// Prices every line of a draft quote again and writes its totals.
pub async fn reprice(
    state: &EngineState,
    ctx: &SecurityContext,
    quote: Uuid,
    if_match: i64,
) -> Result<QuoteRepriced, AppError> {
    ctx.require("quote", "update")?;
    ctx.require("quote_line", "update")?;
    let read = attome_records::entity_crud::read_record(state, ctx, "quote", quote).await?;
    let data = read.data();
    let currency = data_text(data, "currency")
        .ok_or_else(|| AppError::Validation("the quote has no currency".into()))?;
    let places = attome_billing::tax::minor_units(&currency);
    let account = data_uuid(data, "account_ref");

    let (line_entity, _, line_attrs, _) =
        attome_records::entity_crud::resolve_entity(state, "quote_line").await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let (status, version): (Option<String>, i64) =
        sqlx::query_as("SELECT status, row_version FROM quote WHERE id = $1 FOR UPDATE")
            .bind(quote)
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    if status.as_deref().unwrap_or("draft") != "draft" {
        return Err(AppError::in_words(
            "Only a draft quote is priced again. Start a new version of this one.",
            "لا يُعاد تسعير إلا عرض سعر في حالة مسودة. ابدأ إصدارًا جديدًا من هذا العرض.",
        ));
    }
    if version != if_match {
        return Err(AppError::VersionConflict);
    }
    let lines: Vec<LineRow> = sqlx::query_as(
        "SELECT l.id, l.product_ref, p.name, l.quantity::text, l.unit_price::text, l.row_version \
           FROM quote_line l LEFT JOIN product p ON p.id = l.product_ref \
          WHERE l.quote_ref = $1 AND (l.is_active IS NULL OR l.is_active = true) \
          ORDER BY l.created_at, l.id",
    )
    .bind(quote)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let mut unpriced: Vec<String> = Vec::new();
    let mut changes: Vec<(Uuid, i64, Decimal)> = Vec::new();
    for (id, product, name, quantity, old, version) in &lines {
        let price = match product {
            Some(product) => {
                unit_price(&mut tx, account, *product, &currency, dec(quantity.clone())).await?
            }
            None => None,
        };
        let Some(price) = price.map(|p| round(p.price, places)) else {
            unpriced.push(name.clone().unwrap_or_else(|| "?".to_owned()));
            continue;
        };
        if opt_dec(old.clone()) != Some(price) {
            changes.push((*id, *version, price));
        }
    }
    if !unpriced.is_empty() {
        unpriced.dedup();
        return Err(AppError::in_words(
            format!(
                "There is no price in {currency} for {}. Add one to a price list, or type the \
                 price on the line.",
                unpriced.join(", ")
            ),
            format!(
                "لا يوجد سعر بعملة {currency} لـ {}. أضف السعر إلى قائمة أسعار أو اكتبه في البند.",
                unpriced.join("، ")
            ),
        ));
    }
    let comment = format!("{} of {} line(s)", changes.len(), lines.len());
    for (id, version, price) in changes {
        // The line works its amounts out from its price as it is saved.
        update_one_as(
            &mut tx,
            state,
            Principal::Staff(ctx),
            "quote_line",
            line_entity,
            id,
            &line_attrs,
            &Map::from_iter([("unit_price".to_owned(), number_of(price))]),
            Some(ctx.user_id),
            version,
            MutationMode::Strict,
        )
        .await?;
    }
    let settled = settle(&mut tx, state, &Quote, quote, Some(ctx.user_id)).await?;
    let sums = crate::line_totals::quote_sums(&mut tx, quote).await?;
    audited(&mut tx, state, ctx, quote, "sales.quote.repriced", comment).await?;
    attome_db::tx::commit(tx).await?;
    Ok(QuoteRepriced {
        quote_id: quote,
        lines: lines.len(),
        totals: sums.map(|(sums, _)| sums).unwrap_or_default(),
        row_version: settled.map_or(version, |s| s.to),
    })
}

/// The quote fields a new version carries over.
pub const VERSION_FIELDS: &[&str] = &[
    "name",
    "currency",
    "discount_percent",
    "expires_on",
    "account_ref",
    "opportunity_ref",
    "quote_number",
    "valid_from",
    "payment_terms",
    "terms",
    "subtotal",
    "discount_total",
    "vat_estimate",
    "grand_total",
];

/// The line fields a new version carries over.
pub const LINE_FIELDS: &[&str] = &[
    "product_ref",
    "quantity",
    "unit_price",
    "line_total",
    "discount_amount",
    "vat_category",
    "tax_amount",
];

/// The day in a stored date or time.
fn day(value: &Value) -> Option<NaiveDate> {
    value.as_str()?.get(..10)?.parse().ok()
}

/// The new version's quote fields. One that has expired starts again
/// `today`, for as long as it was valid before. Pure.
pub fn version_fields(old: &Value, version: i64, today: NaiveDate) -> Map<String, Value> {
    let mut out: Map<String, Value> = VERSION_FIELDS
        .iter()
        .filter_map(|k| {
            old.get(*k)
                .filter(|v| !v.is_null())
                .map(|v| ((*k).to_owned(), v.clone()))
        })
        .collect();
    let (from, until) = (day(&old["valid_from"]), day(&old["expires_on"]));
    if until.is_some_and(|until| until < today) {
        out.remove("valid_from");
        out.remove("expires_on");
        if let (Some(from), Some(until)) = (from, until) {
            out.insert("valid_from".into(), json!(today));
            out.insert("expires_on".into(), json!(today + (until - from)));
        }
    }
    out.insert("version".into(), json!(version));
    out.insert("status".into(), json!("draft"));
    out.insert("is_primary".into(), json!(false));
    out
}

/// A new version.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct QuoteVersioned {
    pub quote_id: Uuid,
    pub version: i64,
    pub lines: usize,
}

/// Copies the quote and its lines into a new draft version.
pub async fn new_version(
    state: &EngineState,
    ctx: &SecurityContext,
    quote: Uuid,
) -> Result<QuoteVersioned, AppError> {
    ctx.require("quote", "create")?;
    ctx.require("quote_line", "create")?;
    let read = attome_records::entity_crud::read_record(state, ctx, "quote", quote).await?;
    let old = read.data().clone();
    let number = data_text(&old, "quote_number");

    // Held until the new version is written, so two never take one number.
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    sqlx::query("SELECT id FROM quote WHERE id = $1 FOR UPDATE")
        .bind(quote)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    let latest: Option<i64> = match &number {
        Some(n) => sqlx::query_scalar(
            "SELECT max(version)::int8 FROM quote WHERE quote_number = $1 \
              AND (is_active IS NULL OR is_active = true)",
        )
        .bind(n)
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::internal)?,
        None => None,
    };
    let current = old.get("version").and_then(Value::as_f64).map(|v| v as i64);
    let version = latest.or(current).unwrap_or(1) + 1;
    let lines: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(l) FROM quote_line l WHERE quote_ref = $1 \
          AND (is_active IS NULL OR is_active = true) ORDER BY created_at, id",
    )
    .bind(quote)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let copies: Vec<Value> = lines
        .iter()
        .map(|line| {
            let fields = LINE_FIELDS.iter().filter_map(|k| {
                line.get(*k)
                    .filter(|v| !v.is_null())
                    .map(|v| ((*k).to_owned(), v.clone()))
            });
            Value::Object(fields.collect())
        })
        .collect();
    let made = attome_records::entity_crud::create_with_lines(
        state,
        ctx,
        "quote",
        Value::Object(version_fields(&old, version, Utc::now().date_naive())),
        "quote_line",
        "quote_ref",
        copies,
    )
    .await;
    tx.rollback().await.map_err(AppError::internal)?;
    Ok(QuoteVersioned {
        quote_id: made?,
        version,
        lines: lines.len(),
    })
}

/// The primary quote set.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct QuotePrimarySet {
    pub quote_id: Uuid,
    pub opportunity_id: Uuid,
    /// The deal's quotes that stopped being primary.
    pub unset: Vec<Uuid>,
    pub row_version: i64,
}

/// Makes the quote its deal's one primary quote.
pub async fn make_primary(
    state: &EngineState,
    ctx: &SecurityContext,
    quote: Uuid,
    if_match: i64,
) -> Result<QuotePrimarySet, AppError> {
    ctx.require("quote", "update")?;
    let read = attome_records::entity_crud::read_record(state, ctx, "quote", quote).await?;
    let deal = data_uuid(read.data(), "opportunity_ref")
        .ok_or_else(|| AppError::Validation("the quote is on no deal".into()))?;
    let (quote_entity, _, quote_attrs, _) =
        attome_records::entity_crud::resolve_entity(state, "quote").await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    sqlx::query("SELECT id FROM opportunity WHERE id = $1 FOR UPDATE")
        .bind(deal)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    let others: Vec<(Uuid, i64)> = sqlx::query_as(
        "SELECT id, row_version FROM quote WHERE opportunity_ref = $1 AND id <> $2 \
          AND is_primary = true AND (is_active IS NULL OR is_active = true)",
    )
    .bind(deal)
    .bind(quote)
    .fetch_all(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let mut off = Map::new();
    off.insert("is_primary".into(), json!(false));
    for (id, version) in &others {
        update_one_as(
            &mut tx,
            state,
            Principal::Staff(ctx),
            "quote",
            quote_entity,
            *id,
            &quote_attrs,
            &off,
            Some(ctx.user_id),
            *version,
            MutationMode::Strict,
        )
        .await?;
    }
    let mut on = Map::new();
    on.insert("is_primary".into(), json!(true));
    let result = update_one_as(
        &mut tx,
        state,
        Principal::Staff(ctx),
        "quote",
        quote_entity,
        quote,
        &quote_attrs,
        &on,
        Some(ctx.user_id),
        if_match,
        MutationMode::Strict,
    )
    .await?;
    let comment = format!("opportunity {deal}");
    audited(
        &mut tx,
        state,
        ctx,
        quote,
        "sales.quote.primary_set",
        comment,
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(QuotePrimarySet {
        quote_id: quote,
        opportunity_id: deal,
        unset: others.into_iter().map(|(id, _)| id).collect(),
        row_version: result
            .new_row
            .as_ref()
            .and_then(|r| r.get("row_version"))
            .and_then(Value::as_i64)
            .unwrap_or(if_match + 1),
    })
}

pub(crate) fn if_match(headers: &axum::http::HeaderMap) -> Result<i64, AppError> {
    headers
        .get(axum::http::header::IF_MATCH)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().trim_matches('"'))
        .and_then(|s| s.parse::<i64>().ok())
        .ok_or_else(|| AppError::Validation("If-Match: \"<row_version>\" is required".into()))
}

/// Prices a quote's lines.
///
/// Prices every line of a draft quote again through the account's prices and
/// the active price list in the quote's currency (with quantity breaks), and
/// writes the lines' amounts and the quote's totals. A product without a price
/// refuses the whole reprice. Send the quote's `row_version` in `If-Match`.
#[utoipa::path(
    post,
    path = "/api/v1/sales/quotes/{id}/reprice",
    operation_id = "post_sales_quote_reprice",
    tag = "sales",
    params(
        ("id" = Uuid, Path, description = "The quote"),
        ("If-Match" = String, Header, description = "The quote's row_version"),
    ),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "Repriced", body = QuoteRepriced),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 403, description = "Caller may not update quotes", body = attome_types::ErrorResponse),
        (status = 404, description = "No such quote the caller may read", body = attome_types::ErrorResponse),
        (status = 409, description = "The quote or a line changed since it was read", body = attome_types::ErrorResponse),
        (status = 422, description = "The quote is no draft, a product has no price, or If-Match is missing", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn post_sales_quote_reprice(
    axum::extract::State(state): axum::extract::State<EngineState>,
    ctx: attome_server::authz::Authorized<attome_server::authz::SelfService>,
    axum::extract::Path(quote): axum::extract::Path<Uuid>,
    headers: axum::http::HeaderMap,
) -> Result<axum::Json<QuoteRepriced>, AppError> {
    let expected = if_match(&headers)?;
    Ok(axum::Json(reprice(&state, &ctx, quote, expected).await?))
}

/// Starts a new version of a quote.
///
/// Copies the quote and its lines into a new draft with the next version
/// number and the same quote number; it is not primary. The earlier
/// version stays as it was.
#[utoipa::path(
    post,
    path = "/api/v1/sales/quotes/{id}/versions",
    operation_id = "post_sales_quote_version",
    tag = "sales",
    params(("id" = Uuid, Path, description = "The quote to copy")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Create)])))),
    responses(
        (status = 200, description = "The new version", body = QuoteVersioned),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 403, description = "Caller may not create quotes", body = attome_types::ErrorResponse),
        (status = 404, description = "No such quote the caller may read", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn post_sales_quote_version(
    axum::extract::State(state): axum::extract::State<EngineState>,
    ctx: attome_server::authz::Authorized<attome_server::authz::SelfService>,
    axum::extract::Path(quote): axum::extract::Path<Uuid>,
) -> Result<axum::Json<QuoteVersioned>, AppError> {
    Ok(axum::Json(new_version(&state, &ctx, quote).await?))
}

/// Makes a quote its deal's primary quote.
///
/// Clears the flag on the deal's other quotes, under the deal's lock. The
/// deal's lines follow the primary through the quote sync route. Send the
/// quote's `row_version` in `If-Match`.
#[utoipa::path(
    post,
    path = "/api/v1/sales/quotes/{id}/primary",
    operation_id = "post_sales_quote_primary",
    tag = "sales",
    params(
        ("id" = Uuid, Path, description = "The quote"),
        ("If-Match" = String, Header, description = "The quote's row_version"),
    ),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The quote is the deal's primary", body = QuotePrimarySet),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 403, description = "Caller may not update quotes", body = attome_types::ErrorResponse),
        (status = 404, description = "No such quote the caller may read", body = attome_types::ErrorResponse),
        (status = 409, description = "A quote changed since it was read", body = attome_types::ErrorResponse),
        (status = 422, description = "The quote is on no deal, or If-Match is missing", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn post_sales_quote_primary(
    axum::extract::State(state): axum::extract::State<EngineState>,
    ctx: attome_server::authz::Authorized<attome_server::authz::SelfService>,
    axum::extract::Path(quote): axum::extract::Path<Uuid>,
    headers: axum::http::HeaderMap,
) -> Result<axum::Json<QuotePrimarySet>, AppError> {
    let expected = if_match(&headers)?;
    Ok(axum::Json(
        make_primary(&state, &ctx, quote, expected).await?,
    ))
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(
        post_sales_quote_reprice,
        post_sales_quote_version,
        post_sales_quote_primary
    ),
    components(schemas(QuoteRepriced, QuoteVersioned, QuotePrimarySet, QuoteTotals))
)]
pub(crate) struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }

    #[test]
    fn quote_versions_copy_the_terms_as_a_draft() {
        let old = json!({
            "name": "Q-1", "currency": "SAR", "quote_number": "Q-0007", "version": 2,
            "status": "sent", "is_primary": true, "decided_at": "2026-10-01", "terms": null
        });
        let new = version_fields(&old, 3, day(&json!("2026-10-05")).unwrap());
        assert_eq!(new["version"], 3);
        assert_eq!(new["status"], "draft");
        assert_eq!(new["is_primary"], false);
        assert_eq!(new["quote_number"], "Q-0007");
        assert!(
            !new.contains_key("decided_at"),
            "a decision is not carried over"
        );
        assert!(
            !new.contains_key("terms"),
            "empty values are not carried over"
        );
    }

    #[test]
    fn a_new_version_of_an_expired_quote_starts_today() {
        let today = day(&json!("2026-12-24")).unwrap();
        let old =
            json!({ "valid_from": "2026-10-01T00:00:00Z", "expires_on": "2026-10-31T00:00:00Z" });
        let new = version_fields(&old, 2, today);
        assert_eq!(new["valid_from"], "2026-12-24");
        assert_eq!(new["expires_on"], "2027-01-23");
        let open = json!({ "valid_from": "2026-12-20", "expires_on": "2027-01-20" });
        assert_eq!(version_fields(&open, 2, today)["expires_on"], "2027-01-20");
        let bare = version_fields(&json!({ "expires_on": "2026-10-31" }), 2, today);
        assert!(!bare.contains_key("expires_on"));
    }

    fn sold(
        quantity: &str,
        price: &str,
        discount: &str,
        rate: Option<&str>,
        tax: &str,
    ) -> SoldLine {
        SoldLine {
            quantity: d(quantity),
            unit_price: d(price),
            discount: d(discount),
            vat_rate: rate.map(d),
            tax: d(tax),
        }
    }

    #[test]
    fn a_line_never_comes_to_less_than_nothing() {
        assert_eq!(sold("3", "100", "50", None, "0").net(2), d("250"));
        assert_eq!(sold("1", "10", "50", None, "0").net(2), d("0"));
        // A dinar has three decimals.
        assert_eq!(sold("3", "0.3335", "0", None, "0").net(3), d("1.001"));
    }

    // regression: VAT was charged on the part a quote's own discount took off.
    #[test]
    fn vat_is_due_on_what_the_discounts_leave() {
        let t = totals(
            &[
                sold("3", "100", "50", Some("15"), "37.5"),
                sold("1", "200", "0", Some("15"), "30"),
            ],
            d("10"),
            2,
        );
        // 500 before discounts; 50 off the lines, then 10% of 450.
        assert_eq!(t.subtotal, d("500"));
        assert_eq!(t.discount_total, d("95"));
        assert_eq!(t.vat_estimate, d("60.75"));
        assert_eq!(t.grand_total, d("465.75"));
        // VAT that was given as an amount shrinks the same way.
        let given = totals(&[sold("3", "100", "50", None, "37.5")], d("10"), 2);
        assert_eq!(given.vat_estimate, d("33.75"));
    }

    #[test]
    fn a_quote_discount_is_spread_to_the_last_cent() {
        let lines = [sold("1", "0.05", "0", None, "0"); 7];
        let parts = shares(&lines, d("33"), 2);
        assert_eq!(parts.iter().sum::<Decimal>(), d("0.12"), "33% of 0.35");
        assert!(parts.iter().all(|p| *p >= d("0") && *p <= d("0.05")));
        assert_eq!(
            shares(&lines, d("250"), 2).iter().sum::<Decimal>(),
            d("0.35")
        );
    }
}
