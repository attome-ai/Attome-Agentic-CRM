//! F6-T13: an order billed on shipment or on delivery asks billing (F4) for
//! exactly what shipped or arrived.
//!
//! An order's `billing_rule` (sales pack 0027) is `on_confirm` (the default:
//! the order confirm asks billing for the whole order, D10-T2),
//! `on_shipment` or `on_delivery`. [`sweep`] reads the change feed with its
//! own cursor ([`CONSUMER`]); for each shipment that changed it runs
//! [`bill_shipment`], which sends one invoice request per shipment line for
//! the shipped quantity once the shipment has left (`on_shipment`) or
//! arrived (`on_delivery`), and one for the order's shipping with the first
//! of them. Each request is keyed (`ship:{shipment_line_id}:{rule}`,
//! `ship:{order_id}:shipping`) under `source_kind = shipment_line`, so
//! a rerun, a second node or a shipment that changes again asks once
//! (`attome_billing::requests::submit_request` stores a key once). Nothing
//! here writes an invoice; billing's request sweep makes the drafts.
//!
//! A shipment line costs its part of what its order line came to, discount
//! included ([`part`]). The parts are cut from the running quantity, so an
//! order line sent in three shipments is billed for exactly its total.
//!
//! The cursor moves only after every shipment of the batch was handled. A
//! shipment billing refuses for good (no account, a bad currency, a line
//! with no price) is logged with the reason and passed over, so one bad
//! order cannot hold up the feed; any other failure leaves the cursor where
//! it was and the next sweep retries the batch.

use std::collections::HashSet;
use std::str::FromStr;

use attome_billing::requests::{InvoiceRequest, RequestLine, submit_request};
use attome_billing::tax::{minor_units, round};
use attome_core::EngineState;
use attome_core::change_feed::{self, ChangeOperation};
use attome_types::AppError;
use chrono::Utc;
use rust_decimal::Decimal;
use uuid::Uuid;

/// The change-feed consumer.
pub const CONSUMER: &str = "attome-fulfilment/billing";
/// The job's name.
pub const JOB: &str = "fulfilment_billing";
/// The invoice requests' `source_kind`.
pub const SOURCE_KIND: &str = "shipment_line";
/// Change events read per sweep.
const BATCH: i64 = 500;
/// Shipment lines billed per shipment.
const MAX_LINES: i64 = 500;

/// Shipment statuses that mean the goods have left.
const LEFT: [&str; 7] = [
    "picked_up",
    "in_transit",
    "out_for_delivery",
    "delivered",
    "failed_attempt",
    "refused",
    "returned",
];

/// The billing rule a shipment is due under now, if any: `on_shipment` once
/// it has left (`shipped_on` set or a status past booking), `on_delivery`
/// once it is delivered. Any other rule (`on_confirm`, unset) bills at
/// confirm, not here. Pure.
pub fn due_rule(rule: Option<&str>, status: Option<&str>, shipped: bool) -> Option<&'static str> {
    match rule.map(str::trim) {
        Some("on_shipment") if shipped || status.is_some_and(|s| LEFT.contains(&s)) => {
            Some("on_shipment")
        }
        Some("on_delivery") if status == Some("delivered") => Some("on_delivery"),
        _ => None,
    }
}

/// The request key of one shipment line under one rule. Pure.
pub fn idempotency_key(shipment_line: Uuid, rule: &str) -> String {
    format!("ship:{shipment_line}:{rule}")
}

/// The request key of an order's shipping, which is billed once. Pure.
pub fn shipping_key(order: Uuid) -> String {
    format!("ship:{order}:shipping")
}

/// What an order line was sold for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Ordered {
    pub quantity: Option<Decimal>,
    pub unit_price: Option<Decimal>,
    /// Without VAT, the discount taken off.
    pub total: Option<Decimal>,
}

/// What `shipped` of an order line comes to when `so_far` of it has been sent
/// with it: its part of the line's total, else the quantity at the unit price.
/// `None` for a line without a price. Pure.
pub fn part(line: Ordered, shipped: Decimal, so_far: Decimal, places: u32) -> Option<Decimal> {
    let net = match (line.total, line.quantity.filter(|q| *q > Decimal::ZERO)) {
        (Some(total), Some(ordered)) => {
            let sent = |quantity: Decimal| round(total * quantity / ordered, places);
            sent(so_far) - sent(so_far - shipped)
        }
        _ => round(line.unit_price? * shipped, places),
    };
    (net >= Decimal::ZERO).then_some(net)
}

/// The shipment and its fulfilment order's sales order. The order's rule and
/// shipping are read from `to_jsonb`, so a deployment without the newer
/// fields reads none rather than failing.
#[derive(sqlx::FromRow)]
struct ShipmentRow {
    status: Option<String>,
    has_left: bool,
    order_id: Uuid,
    billing_rule: Option<String>,
    shipping: Option<String>,
    account: Option<Uuid>,
    currency: Option<String>,
    owner: Option<Uuid>,
    order_number: Option<String>,
}

/// One shipment line with what its order line says of it.
#[derive(sqlx::FromRow)]
struct LineRow {
    id: Uuid,
    shipped: Option<String>,
    /// Sent of the order line up to and with this shipment line.
    so_far: Option<String>,
    product: Option<Uuid>,
    words: Option<String>,
    vat_category: Option<String>,
    quantity: Option<String>,
    unit_price: Option<String>,
    total: Option<String>,
}

fn decimal(text: Option<&str>) -> Option<Decimal> {
    text.and_then(|t| Decimal::from_str(t.trim()).ok())
}

/// Sends billing the requests a shipment is due; returns how many were new.
pub async fn bill_shipment(state: &EngineState, shipment: Uuid) -> Result<usize, AppError> {
    let db = &state.base.db;
    let row: Option<ShipmentRow> = sqlx::query_as(
        "SELECT s.status::text AS status, s.shipped_on IS NOT NULL AS has_left, o.id AS order_id, \
                to_jsonb(o) ->> 'billing_rule' AS billing_rule, \
                to_jsonb(o) ->> 'shipping_total' AS shipping, \
                o.account_ref AS account, o.currency::text AS currency, \
                COALESCE(o.owner_ref, o.created_by) AS owner, o.order_number AS order_number \
           FROM shipment s \
           JOIN fulfilment_order f ON f.id = s.fulfilment_order_ref \
           JOIN \"order\" o ON o.id = f.order_ref \
          WHERE s.id = $1 \
            AND (s.is_active IS NULL OR s.is_active = true) \
            AND (f.is_active IS NULL OR f.is_active = true) \
            AND (o.is_active IS NULL OR o.is_active = true)",
    )
    .bind(shipment)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let Some(row) = row else {
        return Ok(0);
    };
    let order = row.order_id;
    let Some(rule) = due_rule(
        row.billing_rule.as_deref(),
        row.status.as_deref(),
        row.has_left,
    ) else {
        return Ok(0);
    };
    let account = row
        .account
        .ok_or_else(|| AppError::Validation(format!("order {order} has no account")))?;
    let currency = row
        .currency
        .map(|c| c.trim().to_ascii_uppercase())
        .filter(|c| c.len() == 3)
        .ok_or_else(|| AppError::Validation(format!("order {order} has no currency")))?;
    let owner = row
        .owner
        .ok_or_else(|| AppError::Validation(format!("order {order} has no owner")))?;

    let lines: Vec<LineRow> = sqlx::query_as(
        "WITH sent AS ( \
             SELECT sl.id, sl.shipment_ref, sl.quantity, fl.order_line_ref, \
                    sum(sl.quantity) OVER (PARTITION BY fl.order_line_ref ORDER BY sl.id) AS so_far \
               FROM fulfilment_order f \
               JOIN fulfilment_order_line fl ON fl.fulfilment_order_ref = f.id \
               JOIN shipment_line sl ON sl.fulfilment_order_line_ref = fl.id \
              WHERE f.order_ref = $2 AND (sl.is_active IS NULL OR sl.is_active = true)) \
         SELECT sent.id, sent.quantity::text AS shipped, sent.so_far::text AS so_far, \
                ol.product_ref AS product, COALESCE(ol.description, p.name) AS words, \
                to_jsonb(ol) ->> 'vat_category' AS vat_category, ol.quantity::text AS quantity, \
                ol.unit_price::text AS unit_price, ol.line_total::text AS total \
           FROM sent \
           LEFT JOIN order_line ol ON ol.id::text = sent.order_line_ref \
                AND (ol.is_active IS NULL OR ol.is_active = true) \
           LEFT JOIN product p ON p.id = ol.product_ref \
          WHERE sent.shipment_ref = $1 ORDER BY sent.id LIMIT $3",
    )
    .bind(shipment)
    .bind(order)
    .bind(MAX_LINES)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    if lines.is_empty() {
        return Ok(0);
    }

    let ctx = state.base.security.resolve_strict(owner).await?;
    let label = row.order_number.unwrap_or_else(|| order.to_string());
    let places = minor_units(&currency);
    let today = Utc::now().date_naive();
    let mut asked: Vec<(String, String, RequestLine)> = Vec::with_capacity(lines.len() + 1);
    for (n, line) in lines.into_iter().enumerate() {
        let Some(shipped) = decimal(line.shipped.as_deref()).filter(|q| *q > Decimal::ZERO) else {
            continue;
        };
        let so_far = decimal(line.so_far.as_deref()).unwrap_or(shipped);
        let ordered = Ordered {
            quantity: decimal(line.quantity.as_deref()),
            unit_price: decimal(line.unit_price.as_deref()),
            total: decimal(line.total.as_deref()),
        };
        let net = part(ordered, shipped, so_far, places)
            .ok_or_else(|| AppError::Validation(format!("order {label}: a line has no price")))?;
        let words = line
            .words
            .filter(|d| !d.trim().is_empty())
            .unwrap_or_else(|| format!("{label} line {}", n + 1));
        let price = ordered.unit_price.unwrap_or_default();
        asked.push((
            line.id.to_string(),
            idempotency_key(line.id, rule),
            RequestLine {
                vat_category: line.vat_category,
                product_ref: line.product,
                ..RequestLine::coming_to(words, shipped, price, net, places)
            },
        ));
    }
    if asked.is_empty() {
        return Ok(0);
    }
    let shipping = decimal(row.shipping.as_deref()).unwrap_or_default();
    asked.extend(
        RequestLine::shipping(state, shipping, places)
            .map(|line| (order.to_string(), shipping_key(order), line)),
    );
    let mut created = 0;
    for (source_ref, idempotency_key, line) in asked {
        let request = InvoiceRequest {
            source_kind: SOURCE_KIND.to_owned(),
            source_ref,
            idempotency_key,
            account_ref: account,
            currency: currency.clone(),
            request_date: Some(today),
            lines: vec![line],
        };
        if submit_request(state, &ctx, &request).await?.created {
            created += 1;
        }
    }
    if created > 0 {
        tracing::info!(%shipment, %order, rule, created, "shipment billing requested");
    }
    Ok(created)
}

/// Bills every shipment that changed since the last sweep; returns how many
/// requests were new.
pub async fn sweep(state: &EngineState) -> Result<usize, AppError> {
    let events = {
        let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
        change_feed::read_batch(&mut conn, CONSUMER, BATCH).await?
    };
    let Some(last) = events.last().cloned() else {
        return Ok(0);
    };
    let mut created = 0;
    let mut seen = HashSet::new();
    for e in &events {
        if e.entity_logicalname != "shipment"
            || !matches!(
                e.operation(),
                Some(ChangeOperation::Create | ChangeOperation::Update)
            )
            || !seen.insert(e.record_id)
        {
            continue;
        }
        match bill_shipment(state, e.record_id).await {
            Ok(n) => created += n,
            Err(
                AppError::Validation(reason)
                | AppError::Translated {
                    message: reason, ..
                },
            ) => {
                tracing::warn!(shipment = %e.record_id, %reason, "shipment billing: not requested");
            }
            Err(error) => return Err(error),
        }
    }
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    change_feed::advance(&mut conn, CONSUMER, &last).await?;
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn due_follows_the_rule_and_the_shipment() {
        assert_eq!(due_rule(None, Some("delivered"), true), None);
        assert_eq!(due_rule(Some("on_confirm"), Some("delivered"), true), None);
        assert_eq!(due_rule(Some("on_shipment"), Some("booked"), false), None);
        assert_eq!(
            due_rule(Some("on_shipment"), Some("booked"), true),
            Some("on_shipment")
        );
        assert_eq!(
            due_rule(Some("on_shipment"), Some("in_transit"), false),
            Some("on_shipment")
        );
        assert_eq!(
            due_rule(Some("on_delivery"), Some("in_transit"), true),
            None
        );
        assert_eq!(
            due_rule(Some("on_delivery"), Some("delivered"), true),
            Some("on_delivery")
        );
    }

    fn d(text: &str) -> Decimal {
        Decimal::from_str(text).unwrap()
    }

    #[test]
    fn a_part_costs_its_share_of_the_line() {
        let line = |quantity: &str, price: Option<&str>, total: Option<&str>| Ordered {
            quantity: Some(d(quantity)),
            unit_price: price.map(d),
            total: total.map(d),
        };
        // Two of the three, the line's discount in their share.
        let discounted = line("3", Some("50"), Some("120"));
        assert_eq!(part(discounted, d("2"), d("2"), 2), Some(d("80")));
        assert_eq!(part(discounted, d("1"), d("3"), 2), Some(d("40")));
        // Without a total, or a quantity to share it over, the price counts.
        assert_eq!(
            part(line("3", Some("50"), None), d("2"), d("2"), 2),
            Some(d("100"))
        );
        assert_eq!(
            part(line("0", Some("50"), Some("90")), d("2"), d("2"), 2),
            Some(d("100"))
        );
        assert_eq!(part(Ordered::default(), d("1"), d("1"), 2), None);
        assert_eq!(
            part(line("0", Some("-1"), None), d("1"), d("1"), 2),
            None,
            "no negative price"
        );
    }

    // regression: each part was rounded for itself, so three shipments of a
    // line of 100 were billed 99.99.
    #[test]
    fn the_parts_of_a_line_add_up_to_it() {
        let line = Ordered {
            quantity: Some(d("3")),
            unit_price: Some(d("33.33")),
            total: Some(d("100")),
        };
        let parts: Vec<Decimal> = ["1", "2", "3"]
            .into_iter()
            .filter_map(|so_far| part(line, d("1"), d(so_far), 2))
            .collect();
        assert_eq!(parts, [d("33.33"), d("33.34"), d("33.33")]);
        assert_eq!(parts.iter().sum::<Decimal>(), d("100"));
    }

    #[test]
    fn what_is_asked_has_its_own_key() {
        let id = Uuid::nil();
        assert_eq!(
            idempotency_key(id, "on_shipment"),
            format!("ship:{id}:on_shipment")
        );
        assert_eq!(shipping_key(id), format!("ship:{id}:shipping"));
    }
}
