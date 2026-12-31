//! D10-T2: sales orders from accepted quotes and won deals, and their
//! confirmation.
//!
//! - **From a quote** (`POST /api/v1/sales/quotes/{id}/order`): an
//!   `accepted` quote becomes a `draft` order with the quote's account,
//!   currency and payment terms, and one order line per quote line (product,
//!   quantity, price, VAT category and the quote line it came from). The
//!   quote's own discount falls on the lines ([`crate::quote::shares`]), so
//!   the order comes to what the customer accepted.
//! - **From a won deal** (`POST /api/v1/sales/opportunities/{id}/order`): a
//!   `closed_won` opportunity with an accepted primary quote orders that
//!   quote; without one, its own lines are copied (the sales price as the
//!   unit price, and what the deal took off as the line's discount) and the
//!   order names the opportunity.
//!
//! An order and its lines are written together or not at all.
//!
//! Either way the source orders once: an order already made from it is
//! returned, and the work is serialised per source by
//! `pg_try_advisory_xact_lock(ADVISORY_LOCK_NAMESPACE,
//! hashtext('attome-sales/order:{kind}:{id}'))`, a held lock being a
//! conflict, never a wait. Records are written through the generic mutation
//! path as the caller, so record rules, numbering and audit apply.
//!
//! - **Confirm** (`POST /api/v1/sales/orders/{id}/confirm`): a `draft`
//!   order with lines is added up once more and passes the account's credit
//!   check for its grand total (F5,
//!   `attome_billing::payment::credit::credit_check`), or is refused with
//!   the reason. Its lines are then locked (`is_locked`, which the pack's
//!   `order_line_locked_after_confirm` rule turns into fixed prices), an
//!   invoice request goes to billing (F4-T9, keyed on the order, so a retry
//!   asks once) with each line's price, discount and VAT category and a line
//!   for the shipping, and the order moves to `confirmed` through its state
//!   model, after which `order_locked_after_confirm` locks it. The
//!   `sales.order.confirmed` business event and the status are what
//!   fulfilment (F6) and contracts (W1-T13) read. Each step is safe to
//!   repeat, so a confirm that failed half way is simply retried.

use attome_audit::AuditOperation;
use attome_billing::requests::RequestLine;
use attome_billing::tax::priced_to;
use attome_core::EngineState;
use attome_records::document_totals::follow;
use attome_records::money::number_of;
use attome_server::authz::{Authorized, Privilege, PrivilegeKey};
use attome_server::security::SecurityContext;
use attome_types::{AppError, ErrorResponse};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use rust_decimal::Decimal;
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::str::FromStr;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::line_totals::{Order, SOLD_COLUMNS, places, sold};
use crate::quote::{SoldLine, dec, opt_dec, shares};

/// Most lines one order takes.
pub const MAX_LINES: i64 = 500;
/// The invoice request's `source_kind`.
pub const INVOICE_SOURCE: &str = "order";

/// `order.create`: may create orders.
#[derive(Debug)]
pub struct OrderCreate;

impl PrivilegeKey for OrderCreate {
    const KEY: &'static str = "order.create";
}

/// `order.update`: may change orders.
#[derive(Debug)]
pub struct OrderUpdate;

impl PrivilegeKey for OrderUpdate {
    const KEY: &'static str = "order.update";
}

/// An order made, or the one already made from the same source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct OrderMade {
    pub order_id: Uuid,
    /// False when the source had already been ordered.
    pub created: bool,
    pub lines: usize,
}

/// A confirmed order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct OrderConfirmed {
    pub order_id: Uuid,
    pub status: String,
    /// The billing invoice request it handed off; `None` when the order's
    /// `billing_rule` is `on_shipment` or `on_delivery` (F6-T13: fulfilment
    /// asks billing per shipment line instead).
    pub invoice_request_id: Option<Uuid>,
}

/// One line to copy onto an order.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LineCopy {
    pub product_ref: Option<Uuid>,
    pub description: Option<String>,
    pub vat_category: Option<String>,
    pub sold: SoldLine,
    pub quote_line_ref: Option<Uuid>,
}

/// An order line's body for the generic create, but for the order it is on;
/// `places` are the currency's decimals. Its VAT is worked out as it is
/// saved ([`crate::line_prices`]); the one sent stays while no rate is known.
/// Pure.
pub fn line_body(line: &LineCopy, places: u32) -> Value {
    let mut body = Map::new();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            body.insert(key.into(), value);
        }
    };
    let amount = |value: Decimal| (!value.is_zero()).then(|| number_of(value));
    put("product_ref", line.product_ref.map(|id| json!(id)));
    put("description", line.description.clone().map(Value::String));
    put("vat_category", line.vat_category.clone().map(Value::String));
    put("quantity", Some(number_of(line.sold.quantity)));
    put("unit_price", Some(number_of(line.sold.unit_price)));
    put("discount_amount", amount(line.sold.discount));
    put("tax_amount", amount(line.sold.tax));
    put("line_total", Some(number_of(line.sold.net(places))));
    put("quote_line_ref", line.quote_line_ref.map(|id| json!(id)));
    Value::Object(body)
}

/// A stored numeric's text as a JSON number. Pure.
pub fn number(text: &str) -> Option<Value> {
    serde_json::Number::from_str(text.trim())
        .ok()
        .map(Value::Number)
}

/// What a confirm checks before it changes anything. Pure.
pub fn confirmable(status: Option<&str>, lines: usize) -> Result<(), AppError> {
    match status {
        Some("draft") | None => {}
        Some(_) => return Err(AppError::Conflict("only a draft order can be confirmed")),
    }
    if lines == 0 {
        return Err(AppError::in_words(
            "This order has no lines yet. Add one before you confirm it.",
            "لا بنود في هذا الطلب بعد. أضف بندًا قبل تأكيده.",
        ));
    }
    Ok(())
}

fn lock_key(kind: &str, id: Uuid) -> String {
    format!("attome-sales/order:{kind}:{id}")
}

/// Takes the source's lock in `tx`; a held lock is a conflict.
async fn lock(tx: &mut attome_db::Tx<'_>, key: &str) -> Result<(), AppError> {
    let got: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, hashtext($2))")
        .bind(crate::ADVISORY_LOCK_NAMESPACE)
        .bind(key)
        .fetch_one(&mut **tx)
        .await
        .map_err(AppError::internal)?;
    if got {
        Ok(())
    } else {
        Err(AppError::Conflict(
            "busy_now: this order is being made or confirmed",
        ))
    }
}

/// The quote fields an order takes over: status, account, currency, name,
/// payment terms, the quote's own discount percent.
type QuoteRow = (
    Option<String>,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// A quote's line: id, product, VAT category, then [`SOLD_COLUMNS`].
type QuoteLineRow = (
    Uuid,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// A quote's lines as the order has them: each with its share of the quote's
/// own discount. Pure.
fn ordered(rows: Vec<QuoteLineRow>, discount_percent: Decimal, places: u32) -> Vec<LineCopy> {
    let lines: Vec<SoldLine> = rows
        .iter()
        .map(|(_, _, _, quantity, price, discount, rate, tax)| {
            sold((
                quantity.clone(),
                price.clone(),
                discount.clone(),
                rate.clone(),
                tax.clone(),
            ))
        })
        .collect();
    let shares = shares(&lines, discount_percent, places);
    rows.into_iter()
        .zip(lines)
        .zip(shares)
        .map(|((row, line), share)| {
            let net = line.net(places) - share;
            let (unit_price, discount) = priced_to(line.quantity, line.unit_price, net, places);
            LineCopy {
                product_ref: row.1,
                description: None,
                vat_category: row.2,
                sold: SoldLine {
                    unit_price,
                    discount,
                    tax: line.vat_on(net, places),
                    ..line
                },
                quote_line_ref: Some(row.0),
            }
        })
        .collect()
}

/// The order already made from a source, if any.
async fn existing(state: &EngineState, column: &str, id: Uuid) -> Result<Option<Uuid>, AppError> {
    let sql = format!(
        "SELECT id FROM \"order\" WHERE {} = $1 AND (is_active IS NULL OR is_active = true) \
         ORDER BY created_at LIMIT 1",
        attome_core::quote_ident(column)
    );
    sqlx::query_scalar(&sql)
        .bind(id)
        .fetch_optional(&state.base.db)
        .await
        .map_err(AppError::internal)
}

/// Writes the order and its lines as the caller, and adds them up.
async fn write_order(
    state: &EngineState,
    ctx: &SecurityContext,
    head: Value,
    lines: &[LineCopy],
    places: u32,
) -> Result<Uuid, AppError> {
    let bodies = lines.iter().map(|line| line_body(line, places)).collect();
    let order = attome_records::entity_crud::create_with_lines(
        state,
        ctx,
        "order",
        head,
        "order_line",
        "order_ref",
        bodies,
    )
    .await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_audit::write_business_event_in_tx(
        &mut tx,
        &attome_audit::audit_service(state),
        attome_audit::BusinessEvent::new(
            "order",
            order,
            AuditOperation::Create,
            "sales.order.created",
            ctx.user_id,
        )
        .comment(format!("{} line(s)", lines.len())),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    // The hook does this a moment later; whoever opens the order now sees it
    // added up.
    if let Err(error) = follow(state, &Order, order, Some(ctx.user_id)).await {
        tracing::warn!(%order, %error, "a new order's totals wait for the hook");
    }
    Ok(order)
}

/// Makes the order for an accepted quote, once.
pub async fn order_from_quote(
    state: &EngineState,
    ctx: &SecurityContext,
    quote: Uuid,
) -> Result<OrderMade, AppError> {
    attome_records::entity_crud::read_record_bulk(state, ctx, "quote", quote).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    lock(&mut tx, &lock_key("quote", quote)).await?;
    let made = order_quote_locked(state, ctx, quote, None).await;
    attome_db::tx::commit(tx).await?;
    made
}

/// The body of [`order_from_quote`], under the source's lock.
async fn order_quote_locked(
    state: &EngineState,
    ctx: &SecurityContext,
    quote: Uuid,
    opportunity: Option<Uuid>,
) -> Result<OrderMade, AppError> {
    if let Some(order) = existing(state, "quote_ref", quote).await? {
        return Ok(OrderMade {
            order_id: order,
            created: false,
            lines: 0,
        });
    }
    let row: Option<QuoteRow> = sqlx::query_as(
        "SELECT status::text, account_ref, currency, name, payment_terms, discount_percent::text \
           FROM quote WHERE id = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(quote)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let (status, account, currency, name, terms, discount) = row.ok_or(AppError::NotFound)?;
    if status.as_deref() != Some("accepted") {
        return Err(AppError::Conflict("only an accepted quote can be ordered"));
    }
    let rows: Vec<QuoteLineRow> = sqlx::query_as(&format!(
        "SELECT l.id, l.product_ref, to_jsonb(l) ->> 'vat_category', {SOLD_COLUMNS} \
           FROM quote_line l WHERE l.quote_ref = $1 \
            AND (l.is_active IS NULL OR l.is_active = true) \
          ORDER BY l.created_at, l.id LIMIT $2"
    ))
    .bind(quote)
    .bind(MAX_LINES)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let places = places(currency.as_deref());
    let lines = ordered(rows, dec(discount), places);
    let mut head = json!({
        "name": name.unwrap_or_else(|| "Order".to_owned()),
        "status": "draft",
        "ordered_on": chrono::Utc::now().date_naive(),
        "account_ref": account,
        "quote_ref": quote,
        "currency": currency,
        "payment_terms": terms,
    });
    if let Some(opportunity) = opportunity {
        head["opportunity_ref"] = json!(opportunity);
    }
    let order = write_order(state, ctx, head, &lines, places).await?;
    tracing::info!(%order, %quote, lines = lines.len(), "order made from a quote");
    Ok(OrderMade {
        order_id: order,
        created: true,
        lines: lines.len(),
    })
}

/// The opportunity fields an order copies: stage, account, currency, name.
type OpportunityOrderRow = (Option<String>, Option<Uuid>, Option<String>, Option<String>);

/// Makes the order for a won opportunity, once.
pub async fn order_from_opportunity(
    state: &EngineState,
    ctx: &SecurityContext,
    opportunity: Uuid,
) -> Result<OrderMade, AppError> {
    attome_records::entity_crud::read_record_bulk(state, ctx, "opportunity", opportunity).await?;
    let row: Option<OpportunityOrderRow> = sqlx::query_as(
        "SELECT stage::text, account_ref, currency, name FROM opportunity \
              WHERE id = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(opportunity)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let (stage, account, currency, name) = row.ok_or(AppError::NotFound)?;
    if stage.as_deref() != Some("closed_won") {
        return Err(AppError::Conflict("only a won opportunity can be ordered"));
    }
    let quote: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM quote WHERE opportunity_ref = $1 AND status::text = 'accepted' \
           AND (is_active IS NULL OR is_active = true) \
         ORDER BY is_primary DESC NULLS LAST, created_at DESC LIMIT 1",
    )
    .bind(opportunity)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    lock(&mut tx, &lock_key("opportunity", opportunity)).await?;
    let made = match quote {
        Some(quote) => {
            let mut quote_tx = attome_db::tx::begin(&state.base.db).await?;
            lock(&mut quote_tx, &lock_key("quote", quote)).await?;
            let made = order_quote_locked(state, ctx, quote, Some(opportunity)).await;
            attome_db::tx::commit(quote_tx).await?;
            made
        }
        None => order_lines_locked(state, ctx, opportunity, account, currency, name).await,
    };
    attome_db::tx::commit(tx).await?;
    made
}

/// A deal's line: product, description, quantity, price, line total.
type DealLineRow = (
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// A deal's line as the order has it. What it came to on the deal stays; the
/// part the deal took off shows as the line's discount. Pure.
fn dealt(row: DealLineRow, places: u32) -> LineCopy {
    let (product_ref, description, quantity, price, total) = row;
    let quantity = opt_dec(quantity).unwrap_or(Decimal::ONE);
    let price = dec(price);
    let total = opt_dec(total).unwrap_or(quantity * price);
    let (unit_price, discount) = priced_to(quantity, price, total, places);
    LineCopy {
        product_ref,
        description,
        sold: SoldLine {
            quantity,
            unit_price,
            discount,
            ..SoldLine::default()
        },
        ..LineCopy::default()
    }
}

/// A won deal without an accepted quote: its own lines become the order.
async fn order_lines_locked(
    state: &EngineState,
    ctx: &SecurityContext,
    opportunity: Uuid,
    account: Option<Uuid>,
    currency: Option<String>,
    name: Option<String>,
) -> Result<OrderMade, AppError> {
    if let Some(order) = existing(state, "opportunity_ref", opportunity).await? {
        return Ok(OrderMade {
            order_id: order,
            created: false,
            lines: 0,
        });
    }
    let places = places(currency.as_deref());
    let lines: Vec<LineCopy> = sqlx::query_as::<_, DealLineRow>(
        "SELECT product_ref, COALESCE(description, name), quantity::text, \
                COALESCE(sales_price, list_price)::text, line_total::text \
           FROM opportunity_line \
          WHERE opportunity_ref = $1 AND (is_active IS NULL OR is_active = true) \
          ORDER BY sort_order NULLS LAST, created_at, id LIMIT $2",
    )
    .bind(opportunity)
    .bind(MAX_LINES)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .into_iter()
    .map(|row| dealt(row, places))
    .collect();
    if lines.is_empty() {
        return Err(AppError::Validation(
            "the opportunity has no lines and no accepted quote to order".into(),
        ));
    }
    let head = json!({
        "name": name.unwrap_or_else(|| "Order".to_owned()),
        "status": "draft",
        "ordered_on": chrono::Utc::now().date_naive(),
        "account_ref": account,
        "opportunity_ref": opportunity,
        "currency": currency,
    });
    let order = write_order(state, ctx, head, &lines, places).await?;
    tracing::info!(%order, %opportunity, lines = lines.len(), "order made from a won deal");
    Ok(OrderMade {
        order_id: order,
        created: true,
        lines: lines.len(),
    })
}

/// Confirms a draft order: credit check, price lock, invoice request, then
/// the status.
pub async fn confirm(
    state: &EngineState,
    ctx: &SecurityContext,
    order: Uuid,
) -> Result<OrderConfirmed, AppError> {
    attome_records::entity_crud::read_record_bulk(state, ctx, "order", order).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    lock(&mut tx, &lock_key("confirm", order)).await?;
    let confirmed = confirm_locked(state, ctx, order).await;
    attome_db::tx::commit(tx).await?;
    confirmed
}

/// The order as confirm reads it: status, account, currency, total, number,
/// shipping, billing rule, version.
type OrderRow = (
    Option<String>,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    i64,
);

/// An order line as confirm reads it: id, version, lock, product, its words,
/// VAT category, quantity, price, discount, total.
type ConfirmLineRow = (
    Uuid,
    i64,
    Option<bool>,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn confirm_locked(
    state: &EngineState,
    ctx: &SecurityContext,
    order: Uuid,
) -> Result<OrderConfirmed, AppError> {
    // What is checked, billed and confirmed is what the lines come to now.
    follow(state, &Order, order, Some(ctx.user_id)).await?;
    let db = &state.base.db;
    let row: Option<OrderRow> = sqlx::query_as(
        "SELECT o.status::text, o.account_ref, o.currency, o.grand_total::text, o.order_number, \
                to_jsonb(o) ->> 'shipping_total', to_jsonb(o) ->> 'billing_rule', \
                o.row_version::bigint \
           FROM \"order\" o WHERE o.id = $1 AND (o.is_active IS NULL OR o.is_active = true)",
    )
    .bind(order)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let (status, account, currency, grand, order_number, shipping, rule, version) =
        row.ok_or(AppError::NotFound)?;
    let lines: Vec<ConfirmLineRow> = sqlx::query_as(
        "SELECT l.id, l.row_version::bigint, l.is_locked, l.product_ref, \
                COALESCE(l.description, p.name), to_jsonb(l) ->> 'vat_category', \
                l.quantity::text, l.unit_price::text, l.discount_amount::text, \
                l.line_total::text \
           FROM order_line l LEFT JOIN product p ON p.id = l.product_ref \
          WHERE l.order_ref = $1 AND (l.is_active IS NULL OR l.is_active = true) \
          ORDER BY l.created_at, l.id LIMIT $2",
    )
    .bind(order)
    .bind(MAX_LINES)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    confirmable(status.as_deref(), lines.len())?;
    let account = account.ok_or_else(|| AppError::Validation("the order has no account".into()))?;
    let currency =
        currency.ok_or_else(|| AppError::Validation("the order has no currency".into()))?;
    let places = places(Some(&currency));
    let label = order_number.unwrap_or_else(|| order.to_string());
    let mut billed = lines
        .iter()
        .enumerate()
        .map(|(i, line)| request_line(&label, i, line, places))
        .collect::<Result<Vec<_>, _>>()?;
    billed.extend(RequestLine::shipping(state, dec(shipping), places));
    let credit = attome_billing::payment::credit::credit_check(state, account, dec(grand)).await?;
    if !credit.allowed {
        return Err(attome_billing::payment::credit::refusal(
            credit.reason.as_deref(),
        ));
    }
    for (id, line_version, locked, ..) in &lines {
        if *locked != Some(true) {
            attome_records::entity_crud::update_record_for(
                state,
                ctx,
                ctx.user_id,
                "order_line",
                *id,
                *line_version,
                json!({ "is_locked": true }),
            )
            .await?;
        }
    }
    // F6-T13: an order billed on shipment or delivery asks nothing here.
    let requested = if bills_at_confirm(rule.as_deref()) {
        let request = attome_billing::requests::InvoiceRequest {
            source_kind: INVOICE_SOURCE.to_owned(),
            source_ref: order.to_string(),
            idempotency_key: order.to_string(),
            account_ref: account,
            currency,
            request_date: None,
            lines: billed,
        };
        Some(
            attome_billing::requests::submit_request(state, ctx, &request)
                .await?
                .request_id,
        )
    } else {
        None
    };
    attome_records::entity_crud::update_record_for(
        state,
        ctx,
        ctx.user_id,
        "order",
        order,
        version,
        json!({ "status": "confirmed" }),
    )
    .await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    attome_audit::write_business_event_in_tx(
        &mut tx,
        &attome_audit::audit_service(state),
        attome_audit::BusinessEvent::new(
            "order",
            order,
            AuditOperation::Update,
            "sales.order.confirmed",
            ctx.user_id,
        )
        .comment(match requested {
            Some(id) => format!("invoice request {id}"),
            None => "billed per shipment".to_owned(),
        }),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    tracing::info!(%order, request = ?requested, "order confirmed");
    Ok(OrderConfirmed {
        order_id: order,
        status: "confirmed".to_owned(),
        invoice_request_id: requested,
    })
}

/// Whether an order with this `billing_rule` asks billing at confirm: every
/// rule but `on_shipment` and `on_delivery`, which fulfilment bills per
/// shipment line (F6-T13). Pure.
pub fn bills_at_confirm(rule: Option<&str>) -> bool {
    !matches!(rule.map(str::trim), Some("on_shipment" | "on_delivery"))
}

/// One order line as an invoice request line, which comes to the same amount.
fn request_line(
    label: &str,
    index: usize,
    line: &ConfirmLineRow,
    places: u32,
) -> Result<RequestLine, AppError> {
    let (_, _, _, product_ref, words, category, quantity, price, discount, total) = line;
    let words = words
        .clone()
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| format!("{label} line {}", index + 1));
    let quantity = opt_dec(quantity.clone())
        .filter(|q| !q.is_zero())
        .unwrap_or(Decimal::ONE);
    let price = opt_dec(price.clone());
    let total = opt_dec(total.clone());
    if price.is_none() && total.is_none() {
        return Err(AppError::in_words(
            format!("{words} has no price. Enter one on its line."),
            format!("لا سعر لـ {words}. أدخله في بنده."),
        ));
    }
    let sold = SoldLine {
        quantity,
        unit_price: price.unwrap_or_default(),
        discount: dec(discount.clone()),
        ..SoldLine::default()
    };
    let net = total.unwrap_or_else(|| sold.net(places));
    Ok(RequestLine {
        vat_category: category.clone(),
        product_ref: *product_ref,
        ..RequestLine::coming_to(words, quantity, sold.unit_price, net, places)
    })
}

/// Order an accepted quote
///
/// A draft sales order with the quote's account, currency, payment terms, totals and one line per quote
/// line. A quote orders once. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/sales/quotes/{id}/order",
    tag = "sales",
    params(("id" = Uuid, Path, description = "The accepted quote")),
    responses(
        (status = 201, description = "The order is made, or the one already made from this quote is returned", body = OrderMade),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller may not create orders or read the quote", body = ErrorResponse),
        (status = 404, description = "No such quote", body = ErrorResponse),
        (status = 409, description = "The quote is not accepted, or it is being ordered", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Create)])))),
)]
pub(crate) async fn post_sales_quote_order(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<OrderCreate>>,
    Path(quote): Path<Uuid>,
) -> Result<(StatusCode, Json<OrderMade>), AppError> {
    Ok((
        StatusCode::CREATED,
        Json(order_from_quote(&state, &ctx, quote).await?),
    ))
}

/// Order a won deal
///
/// A draft sales order from a `closed_won` opportunity: from its accepted primary quote when it has
/// one, otherwise from its own lines. A deal orders once. Needs the order create privilege. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/sales/opportunities/{id}/order",
    tag = "sales",
    params(("id" = Uuid, Path, description = "The won opportunity")),
    responses(
        (status = 201, description = "The order is made from the accepted quote or the deal's lines, or the one already made is returned", body = OrderMade),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller may not create orders or read the opportunity", body = ErrorResponse),
        (status = 404, description = "No such opportunity", body = ErrorResponse),
        (status = 409, description = "The opportunity is not won, or it is being ordered", body = ErrorResponse),
        (status = 422, description = "No lines and no accepted quote to order", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Create)])))),
)]
pub(crate) async fn post_sales_opportunity_order(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<OrderCreate>>,
    Path(opportunity): Path<Uuid>,
) -> Result<(StatusCode, Json<OrderMade>), AppError> {
    Ok((
        StatusCode::CREATED,
        Json(order_from_opportunity(&state, &ctx, opportunity).await?),
    ))
}

/// Confirm a sales order
///
/// Confirms a draft order. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/sales/orders/{id}/confirm",
    tag = "sales",
    params(("id" = Uuid, Path, description = "The draft order")),
    responses(
        (status = 200, description = "The order passed the credit check, its prices are locked, billing has its invoice request and it is confirmed", body = OrderConfirmed),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller may not change this order", body = ErrorResponse),
        (status = 404, description = "No such order", body = ErrorResponse),
        (status = 409, description = "The order is not a draft, or it is being confirmed", body = ErrorResponse),
        (status = 422, description = "No lines, no account or currency, a line without a price, or the credit check refused (the reason is given)", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update)])))),
)]
pub(crate) async fn post_sales_order_confirm(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<OrderUpdate>>,
    Path(order): Path<Uuid>,
) -> Result<Json<OrderConfirmed>, AppError> {
    Ok(Json(confirm(&state, &ctx, order).await?))
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(
        post_sales_quote_order,
        post_sales_opportunity_order,
        post_sales_order_confirm
    ),
    components(schemas(OrderMade, OrderConfirmed))
)]
pub(crate) struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> Decimal {
        Decimal::from_str(text).unwrap()
    }

    fn quoted(quantity: &str, price: &str, discount: Option<&str>, rate: &str) -> QuoteLineRow {
        (
            Uuid::now_v7(),
            Some(Uuid::now_v7()),
            Some("standard".into()),
            Some(quantity.into()),
            Some(price.into()),
            discount.map(Into::into),
            Some(rate.into()),
            None,
        )
    }

    #[test]
    fn order_from_quote_copies_each_line() {
        let row = quoted("2", "150.50", Some("1"), "15");
        let (quote_line, product) = (row.0, row.1);
        let lines = ordered(vec![row], Decimal::ZERO, 2);
        let body = line_body(&lines[0], 2);
        assert_eq!(body["product_ref"], json!(product));
        assert_eq!(body["quantity"], json!(2));
        assert_eq!(body["unit_price"].as_f64(), Some(150.5));
        assert_eq!(body["discount_amount"], json!(1));
        assert_eq!(body["line_total"], json!(300));
        assert_eq!(body["tax_amount"], json!(45));
        assert_eq!(body["vat_category"], "standard");
        assert_eq!(body["quote_line_ref"], json!(quote_line));
        assert!(body.get("description").is_none(), "absent stays absent");
    }

    // regression: the order of a quote with its own discount asked for the
    // full price of every line.
    #[test]
    fn an_order_comes_to_what_its_quote_came_to() {
        let rows = vec![
            quoted("3", "100", Some("50"), "15"),
            quoted("1", "200", None, "15"),
        ];
        let quote_lines: Vec<SoldLine> = rows
            .iter()
            .cloned()
            .map(|(_, _, _, q, p, off, rate, tax)| sold((q, p, off, rate, tax)))
            .collect();
        let quote = crate::quote::totals(&quote_lines, d("10"), 2);
        let lines = ordered(rows, d("10"), 2);
        assert_eq!(lines[0].sold.discount, d("75"));
        assert_eq!(lines[1].sold.discount, d("20"));
        let sold: Vec<SoldLine> = lines.iter().map(|l| l.sold).collect();
        assert_eq!(crate::quote::totals(&sold, Decimal::ZERO, 2), quote);
        assert_eq!(quote.grand_total, d("465.75"));
    }

    // regression: the order of a quote whose prices are finer than the
    // currency came to 5,000 where the customer had accepted 4,500.
    #[test]
    fn an_order_keeps_a_price_finer_than_the_currency() {
        let of = |quantity: &str, price: &str| {
            ordered(vec![quoted(quantity, price, None, "15")], Decimal::ZERO, 2)[0].sold
        };
        let line = of("100000", "0.045");
        assert_eq!((line.unit_price, line.discount), (d("0.045"), d("0")));
        assert_eq!((line.net(2), line.tax), (d("4500"), d("675")));
        // A quote from before prices were kept to six decimals.
        let line = of("1440", "0.69444444444444");
        assert_eq!(line.unit_price, d("0.694444"));
        assert_eq!(line.net(2), d("1000"));
        let line = of("1440000", "0.69444444444444");
        assert_eq!(line.net(2), d("1000000"));
        assert!(line.unit_price.normalize().scale() <= 6, "{line:?}");
    }

    #[test]
    fn a_deals_line_keeps_what_it_came_to() {
        let line = dealt(
            (
                None,
                Some("Support".into()),
                Some("3".into()),
                Some("40".into()),
                Some("90".into()),
            ),
            2,
        );
        assert_eq!(line.sold.unit_price, d("40"));
        assert_eq!(line.sold.discount, d("30"));
        assert_eq!(line.sold.net(2), d("90"));
        let bare = dealt((None, None, None, Some("12.5".into()), None), 2);
        assert_eq!((bare.sold.quantity, bare.sold.net(2)), (d("1"), d("12.5")));
        assert_eq!(number("12.30").and_then(|n| n.as_f64()), Some(12.3));
        assert_eq!(number("not a number"), None);
    }

    #[test]
    fn order_from_quote_confirm_needs_a_draft_with_lines() {
        assert!(confirmable(Some("draft"), 1).is_ok());
        let confirmed = confirmable(Some("confirmed"), 1);
        assert!(matches!(confirmed, Err(AppError::Conflict(_))));
        let empty = confirmable(Some("draft"), 0);
        assert!(matches!(empty, Err(AppError::Translated { .. })));
    }

    fn ordered_line(
        quantity: &str,
        price: Option<&str>,
        discount: Option<&str>,
        total: Option<&str>,
    ) -> ConfirmLineRow {
        (
            Uuid::now_v7(),
            1,
            None,
            None,
            None,
            Some("reduced".into()),
            Some(quantity.into()),
            price.map(Into::into),
            discount.map(Into::into),
            total.map(Into::into),
        )
    }

    // regression: the invoice had a net price rounded to the cent, so three
    // for 100 came to 99.99.
    #[test]
    fn an_invoice_line_comes_to_what_its_order_line_came_to() {
        let line = ordered_line("3", Some("40"), Some("30"), Some("90"));
        let asked = request_line("SO-1", 0, &line, 2).unwrap();
        assert_eq!(asked.unit_price.as_f64(), Some(40.0));
        assert_eq!(asked.discount.and_then(|n| n.as_f64()), Some(30.0));
        assert_eq!(asked.quantity.as_f64(), Some(3.0));
        assert_eq!(asked.vat_category.as_deref(), Some("reduced"));
        assert_eq!(asked.description, "SO-1 line 1");

        let rounded = ordered_line("3", Some("33.33"), None, Some("100"));
        let asked = request_line("SO-1", 0, &rounded, 2).unwrap();
        assert_eq!(asked.unit_price.as_f64(), Some(33.333));
        assert!(asked.discount.is_none());

        let priced = ordered_line("2", Some("7.25"), None, None);
        let asked = request_line("SO-1", 1, &priced, 2).unwrap();
        assert_eq!(asked.unit_price.as_f64(), Some(7.25));
        assert!(asked.discount.is_none());
        let unpriced = ordered_line("1", None, None, None);
        assert!(request_line("SO-1", 2, &unpriced, 2).is_err());
    }
}
