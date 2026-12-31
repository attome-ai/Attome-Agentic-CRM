//! What a line of a quote or an order costs, worked out as it is saved.
//!
//! - **Price.** A line saved without a unit price gets the account's price for
//!   the product, else the active price list's (D8, [`crate::quote::unit_price`]);
//!   without one the save asks for it. A line that changes its product is
//!   priced again unless the price is sent with it. It may be finer than the
//!   currency ([`piece_price`]); only what the line comes to is rounded.
//! - **VAT.** By the line's category, else its product's, else standard; the
//!   rate is the regions pack's, else the shop's own (`commerce.vat_rate`).
//!   While neither gives one, the VAT that was sent stays.
//! - **Amounts.** The line's total and VAT are worked out from those by the
//!   arithmetic of [`crate::quote`]; what a caller sends for them is replaced.
//! - **Only a draft changes.** The lines of a sent quote or a confirmed order
//!   stay as the customer saw them: no line is added, changed or taken away.
//!
//! Left alone: the lines of an order that came with a `source` (a guest's, an
//! outside shop's), which are as the customer placed them, and what an import
//! loads.

use attome_core::EngineState;
use attome_core::money::piece_price;
use attome_core::record_check::{
    RecordCheck, RecordCheckFuture, RecordDelete, RecordDeleteFuture, RecordSave, is_history,
};
use attome_records::money::{decimal_of, fill_amount, number_of};
use attome_security::SecurityContextExt;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use attome_types::types::FieldError;
use chrono::Utc;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::quote::{SoldLine, dec, unit_price};

/// What decides a line's amounts, or may only change on a draft.
const FIXED_ONCE_SENT: [&str; 11] = [
    "quote_ref",
    "order_ref",
    "product_ref",
    "description",
    "quantity",
    "unit_price",
    "discount_amount",
    "vat_category",
    "tax_amount",
    "line_total",
    // A deleted line coming back.
    "is_active",
];

/// A document whose lines are priced here.
#[derive(Debug)]
struct Document {
    line: &'static str,
    link: &'static str,
    head_sql: &'static str,
    line_sql: &'static str,
    /// The refusal once it is no draft, in English and Arabic.
    settled: (&'static str, &'static str),
}

const QUOTE: Document = Document {
    line: "quote_line",
    link: "quote_ref",
    head_sql: "SELECT status, currency, account_ref, NULL::text FROM quote \
                WHERE id = $1 FOR SHARE",
    line_sql: "SELECT l.quote_ref, l.product_ref, l.quantity::text, l.unit_price::text, \
                      l.discount_amount::text, l.tax_amount::text, to_jsonb(l) ->> 'vat_category' \
                 FROM quote_line l WHERE l.id = $1",
    settled: (
        "This quote is no longer a draft, so its lines no longer change. Start a new version of \
         it to change them.",
        "لم يعد عرض السعر هذا مسودة، فلا تتغير بنوده. ابدأ إصدارًا جديدًا منه لتغييرها.",
    ),
};

const ORDER: Document = Document {
    line: "order_line",
    link: "order_ref",
    head_sql: "SELECT o.status, o.currency, o.account_ref, to_jsonb(o) ->> 'source' \
                 FROM \"order\" o WHERE o.id = $1 FOR SHARE",
    line_sql: "SELECT l.order_ref, l.product_ref, l.quantity::text, l.unit_price::text, \
                      l.discount_amount::text, l.tax_amount::text, to_jsonb(l) ->> 'vat_category' \
                 FROM order_line l WHERE l.id = $1",
    settled: (
        "This order is no longer a draft, so its lines no longer change.",
        "لم يعد هذا الطلب مسودة، فلا تتغير بنوده.",
    ),
};

impl Document {
    fn refusal(&self) -> AppError {
        AppError::in_words(self.settled.0, self.settled.1)
    }
}

/// The save-time check on `quote_line` or `order_line`.
#[derive(Debug)]
pub struct LinePrices(&'static Document);

impl LinePrices {
    /// The check on a quote's lines.
    pub const fn quote() -> Self {
        Self(&QUOTE)
    }

    /// The check on an order's lines.
    pub const fn order() -> Self {
        Self(&ORDER)
    }
}

/// Status, currency, account and source of a document.
type HeadRow = (Option<String>, Option<String>, Option<Uuid>, Option<String>);

/// Reads the document, held as it is until the save commits: it is not sent
/// between the check and the write.
async fn head(
    conn: &mut PgConnection,
    document: &Document,
    id: Uuid,
) -> Result<Option<HeadRow>, AppError> {
    sqlx::query_as(document.head_sql)
        .bind(id)
        .fetch_optional(conn)
        .await
        .map_err(AppError::internal)
}

fn is_draft(head: &HeadRow) -> bool {
    head.0.as_deref().unwrap_or("draft") == "draft"
}

/// Document, product, quantity, price, discount, VAT and VAT category.
type LineRow = (
    Option<Uuid>,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn stored_line(
    conn: &mut PgConnection,
    document: &Document,
    id: Uuid,
) -> Result<LineRow, AppError> {
    let row: Option<LineRow> = sqlx::query_as(document.line_sql)
        .bind(id)
        .fetch_optional(conn)
        .await
        .map_err(AppError::internal)?;
    Ok(row.unwrap_or_default())
}

/// The VAT percent a category carries today: the regions pack's rate, else
/// the shop's own for the standard one. `None` while no rate is known.
pub(crate) async fn vat_percent(
    conn: &mut PgConnection,
    state: &EngineState,
    category: &str,
) -> Result<Option<Decimal>, AppError> {
    let today = Utc::now().date_naive();
    let named = attome_billing::invoice::category_of(Some(category));
    let rate = attome_billing::invoice::vat_percent(conn, state, named, today).await?;
    let shop = crate::guest_checkout::vat_rate(state) * Decimal::ONE_HUNDRED;
    Ok(rate.or((category == "standard" && !shop.is_zero()).then_some(shop)))
}

/// Whether a save changes anything a sent document fixes, or that decides a
/// draft line's amounts. Pure.
fn touches(body: &Map<String, Value>) -> bool {
    FIXED_ONCE_SENT.iter().any(|f| body.contains_key(*f))
}

fn uuid_of(body: &Map<String, Value>, field: &str) -> Option<Uuid> {
    body.get(field)
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id).ok())
}

async fn work_out(
    document: &Document,
    conn: &mut PgConnection,
    state: &EngineState,
    save: RecordSave<'_>,
) -> Result<Option<Map<String, Value>>, AppError> {
    let body = save.body;
    if is_history() || !(save.record_id.is_none() || touches(body)) {
        return Ok(None);
    }
    let (from, old_product, quantity, price, discount, tax, category) = match save.record_id {
        Some(id) => stored_line(conn, document, id).await?,
        None => LineRow::default(),
    };
    let Some(parent) = uuid_of(body, document.link).or(from) else {
        return Ok(None);
    };
    let Some(sold_in) = head(conn, document, parent).await? else {
        return Ok(None);
    };
    // A line leaving a sent quote changes that one as well.
    let left = match from.filter(|from| *from != parent) {
        Some(from) => head(conn, document, from).await?,
        None => None,
    };
    if !is_draft(&sold_in) || left.is_some_and(|from| !is_draft(&from)) {
        return Err(document.refusal());
    }
    let (_, currency, account, source) = sold_in;
    if source.is_some() {
        return Ok(None);
    }
    let currency = currency.unwrap_or_else(|| "SAR".to_owned());
    let places = attome_billing::tax::minor_units(&currency);
    let sent = |field: &str, stored: Option<String>| match body.get(field) {
        Some(value) => decimal_of(value).unwrap_or(Decimal::ZERO),
        None => dec(stored),
    };
    let product = uuid_of(body, "product_ref").or(old_product);
    let other_product = product != old_product;
    let quantity = sent("quantity", quantity);

    let typed = match body.get("unit_price") {
        Some(value) => decimal_of(value),
        None if other_product => None,
        None => price.map(|p| dec(Some(p))),
    };
    let price = match (typed, product) {
        (Some(price), _) => price,
        (None, Some(product)) => unit_price(conn, account, product, &currency, quantity)
            .await?
            .map(|found| found.price)
            .ok_or_else(|| no_price(&currency))?,
        (None, None) => return Err(no_price(&currency)),
    };
    let category = match body.get("vat_category").and_then(Value::as_str) {
        Some(category) => category.to_owned(),
        None => match category.filter(|_| !other_product) {
            Some(category) => category,
            None => match product {
                Some(product) => {
                    attome_billing::invoice_lines::product_category(conn, product).await?
                }
                None => None,
            }
            .unwrap_or_else(|| "standard".to_owned()),
        },
    };
    let line = SoldLine {
        quantity,
        unit_price: piece_price(price),
        discount: sent("discount_amount", discount),
        vat_rate: vat_percent(conn, state, &category).await?,
        tax: sent("tax_amount", tax),
    };
    let net = line.net(places);
    let vat = match line.vat_rate {
        Some(_) => line.vat_on(net, places),
        None => line.tax,
    };

    let registry = state.entities.load();
    let attrs = registry.get(document.line).map_or(&[][..], |m| &m.attrs);
    let mut filled = Map::new();
    for (field, amount) in [
        ("unit_price", line.unit_price),
        ("line_total", net),
        ("tax_amount", vat),
    ] {
        fill_amount(&mut filled, attrs, field, amount, &currency);
    }
    let known = |field: &str| attrs.iter().any(|a| a.logicalname == field);
    if known("vat_category") {
        filled.insert("vat_category".to_owned(), json!(category));
    }
    if known("vat_rate") {
        let rate = line.vat_rate.map_or(Value::Null, number_of);
        filled.insert("vat_rate".to_owned(), rate);
    }
    Ok(Some(filled))
}

fn no_price(currency: &str) -> AppError {
    AppError::FieldValidation(vec![FieldError {
        field: "unit_price".to_owned(),
        code: "no_price".to_owned(),
        message: format!(
            "There is no price in {currency} for this product. Enter a unit price, or add the \
             product to a price list."
        ),
    }])
}

impl RecordCheck for LinePrices {
    fn check<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        state: &'a EngineState,
        save: RecordSave<'a>,
    ) -> RecordCheckFuture<'a> {
        Box::pin(work_out(self.0, conn, state, save))
    }

    fn check_delete<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        _state: &'a EngineState,
        delete: RecordDelete<'a>,
    ) -> RecordDeleteFuture<'a> {
        Box::pin(async move {
            if delete.undoes_load {
                return Ok(());
            }
            let Some(parent) = stored_line(conn, self.0, delete.record_id).await?.0 else {
                return Ok(());
            };
            match head(conn, self.0, parent).await? {
                Some(head) if !is_draft(&head) => Err(self.0.refusal()),
                _ => Ok(()),
            }
        })
    }
}

/// What a product costs a customer today, for a line as it is typed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ProductPrice {
    pub product_id: Uuid,
    pub currency: String,
    /// The quantity it is for: a price list may have steps.
    pub quantity: String,
    /// For one, a decimal in text; absent when no price list has it. It may
    /// have more decimals than the currency, six at most.
    pub unit_price: Option<String>,
    /// Where it comes from: `account`, `contract` or `price_list`.
    pub source: Option<String>,
    /// The VAT category the product is sold under.
    pub vat_category: String,
    /// Its percent today, a decimal in text; absent while no rate is known.
    pub vat_rate: Option<String>,
}

/// Who asks, for how much, in which currency.
#[derive(Debug, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct PriceQuery {
    /// The customer: their own price comes before the price list's.
    account: Option<Uuid>,
    /// ISO 4217, three letters.
    currency: String,
    /// Default 1.
    quantity: Option<String>,
}

/// `product.read`: may see products.
#[derive(Debug)]
pub struct ProductRead;

impl attome_server::authz::PrivilegeKey for ProductRead {
    const KEY: &'static str = "product.read";
}

/// Whether the caller may see prices: whoever writes the lines of quotes,
/// orders or invoices needs them there; anyone else needs the right to read
/// the price lists, and a customer's own prices when one is named.
fn may_see_prices(ctx: &SecurityContext, for_customer: bool) -> bool {
    let writes_lines = ["quote_line", "order_line", "invoice_line"]
        .iter()
        .any(|line| ctx.allows(line, "create") || ctx.allows(line, "update"));
    writes_lines
        || (ctx.allows("price_list_item", "read")
            && (!for_customer || ctx.allows("account_price", "read")))
}

/// Price a product for a customer
///
/// The unit price a quote or order line for this product would get today: the customer's own price,
/// else the active price list's in the currency, with its quantity steps; and the VAT it is sold under.
/// Needs to read products, and the account when one is named; and to write the lines of quotes, orders or
/// invoices, or else to read price list items and, for an account, its prices.
#[utoipa::path(
    get,
    path = "/api/v1/sales/products/{id}/price",
    operation_id = "get_sales_product_price",
    tag = "sales",
    params(("id" = Uuid, Path, description = "The product"), PriceQuery),
    responses(
        (status = 200, description = "The price, or none on any list", body = ProductPrice),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 403, description = "Caller may not read products or see prices", body = attome_types::ErrorResponse),
        (status = 404, description = "No such product or account the caller may read", body = attome_types::ErrorResponse),
        (status = 422, description = "The currency or the quantity is not readable", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn get_sales_product_price(
    axum::extract::State(state): axum::extract::State<EngineState>,
    ctx: attome_server::authz::Authorized<attome_server::authz::Privilege<ProductRead>>,
    axum::extract::Path(product): axum::extract::Path<Uuid>,
    axum::extract::Query(query): axum::extract::Query<PriceQuery>,
) -> Result<axum::Json<ProductPrice>, AppError> {
    if !may_see_prices(&ctx, query.account.is_some()) {
        return Err(AppError::Forbidden);
    }
    let currency = query.currency.trim().to_ascii_uppercase();
    if !attome_core::money::is_code(&currency) {
        return Err(AppError::Validation(
            "currency is a three-letter ISO code".into(),
        ));
    }
    let quantity = match query.quantity.as_deref().map(str::trim) {
        None | Some("") => Decimal::ONE,
        Some(text) => text
            .parse::<Decimal>()
            .map_err(|_| AppError::Validation("quantity is a number".into()))?,
    };
    use attome_records::entity_crud::referenced_record_visible;
    if !referenced_record_visible(&state, &ctx, "product", product).await? {
        return Err(AppError::NotFound);
    }
    if let Some(account) = query.account
        && !referenced_record_visible(&state, &ctx, "account", account).await?
    {
        return Err(AppError::NotFound);
    }
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    // An administrator passes the checks above for a record that is not there.
    let there: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM product WHERE id = $1 AND is_active IS DISTINCT FROM false) \
            AND ($2::uuid IS NULL OR EXISTS ( \
                SELECT 1 FROM account WHERE id = $2 AND is_active IS DISTINCT FROM false))",
    )
    .bind(product)
    .bind(query.account)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if !there {
        return Err(AppError::NotFound);
    }
    let found = unit_price(&mut conn, query.account, product, &currency, quantity).await?;
    let vat_category = attome_billing::invoice_lines::product_category(&mut conn, product)
        .await?
        .unwrap_or_else(|| "standard".to_owned());
    let vat_rate = vat_percent(&mut conn, &state, &vat_category).await?;
    use crate::price_resolution::PriceSource;
    Ok(axum::Json(ProductPrice {
        product_id: product,
        currency,
        quantity: quantity.normalize().to_string(),
        unit_price: found.as_ref().map(|p| piece_price(p.price).to_string()),
        source: found.map(|p| {
            match p.source {
                PriceSource::AccountPrice { .. } => "account",
                PriceSource::Contract { .. } => "contract",
                PriceSource::PriceList { .. } => "price_list",
            }
            .to_owned()
        }),
        vat_category,
        vat_rate: vat_rate.map(|r| r.normalize().to_string()),
    }))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(get_sales_product_price), components(schemas(ProductPrice)))]
pub(crate) struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_a_sent_document_fixes_is_judged() {
        let body = |field: &str| Map::from_iter([(field.to_owned(), json!(1))]);
        assert!(touches(&body("quantity")));
        assert!(touches(&body("discount_amount")));
        assert!(touches(&body("is_active")), "a line that comes back");
        assert!(!touches(&body("is_locked")), "confirming locks the lines");
        assert!(!touches(&body("warehouse_note")));
    }

    // regression: whoever could read products and accounts could ask what a
    // customer pays.
    #[test]
    fn prices_are_for_whoever_sells_or_reads_the_price_lists() {
        let may = |privileges: &[&str], for_customer: bool| {
            let held = privileges.iter().map(|one| (*one).to_owned()).collect();
            may_see_prices(&SecurityContext::human(Uuid::now_v7(), held), for_customer)
        };
        assert!(!may(&["product.read", "account.read"], false));
        assert!(may(&["quote_line.create"], true));
        assert!(may(&["invoice_line.update"], true));
        assert!(may(&["price_list_item.read"], false));
        assert!(!may(&["price_list_item.read"], true), "their own prices");
        assert!(may(&["price_list_item.read", "account_price.read"], true));
    }

    #[test]
    fn a_document_without_a_status_is_a_draft() {
        let of = |status: Option<&str>| (status.map(Into::into), None, None, None);
        assert!(is_draft(&of(None)));
        assert!(is_draft(&of(Some("draft"))));
        assert!(!is_draft(&of(Some("sent"))));
        assert!(!is_draft(&of(Some("cancelled"))));
    }

    #[test]
    fn a_refusal_speaks_both_languages() {
        let AppError::Translated {
            message,
            translations,
        } = QUOTE.refusal()
        else {
            panic!("a translated refusal");
        };
        assert!(message.contains("new version"));
        assert!(translations["ar"].contains("إصدارًا جديدًا"));
    }
}
