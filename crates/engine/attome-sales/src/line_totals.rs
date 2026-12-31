//! A draft quote's or order's totals follow its lines.
//!
//! However a line was written (typed in, imported, sent through the API,
//! deleted), the shared after-commit hook
//! ([`attome_records::document_totals`]) adds the document up again with the
//! arithmetic of [`crate::quote::totals`]; it changes no price. Another
//! currency has other decimals, so there the lines are worked out again first.
//! Only a draft is touched. An order that came with a `source` (a guest's, an
//! outside shop's) was added up where it was placed and is left as it is.
//!
//! An order's shipping bears VAT at the standard rate, as the goods do.

use attome_billing::tax::round;
use attome_core::EngineState;
use attome_records::document_totals::{
    FollowFuture, LinedDocument, Totals, TotalsFuture, differing, follow,
};
use attome_records::entity_crud::update_record_for;
use attome_records::money::number_of;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::quote::{QuoteTotals, SoldLine, dec, opt_dec, totals};

/// A quote and its lines.
#[derive(Debug, Clone, Copy, Default)]
pub struct Quote;

/// An order and its lines.
#[derive(Debug, Clone, Copy, Default)]
pub struct Order;

/// `(quantity, unit price, discount, VAT percent, VAT)`.
type LineRow = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// A line as [`totals`] takes it.
pub(crate) fn sold(row: LineRow) -> SoldLine {
    let (quantity, unit_price, discount, vat_rate, tax) = row;
    SoldLine {
        quantity: dec(quantity),
        unit_price: dec(unit_price),
        discount: dec(discount),
        vat_rate: opt_dec(vat_rate),
        tax: dec(tax),
    }
}

/// The columns [`sold`] takes, of a line aliased `l`. The VAT percent comes
/// with a newer sales pack than the rest.
pub(crate) const SOLD_COLUMNS: &str = "l.quantity::text, l.unit_price::text, \
     l.discount_amount::text, to_jsonb(l) ->> 'vat_rate', l.tax_amount::text";

async fn lines(conn: &mut PgConnection, sql: &str, id: Uuid) -> Result<Vec<SoldLine>, AppError> {
    let rows: Vec<LineRow> = sqlx::query_as(sql)
        .bind(id)
        .fetch_all(conn)
        .await
        .map_err(AppError::internal)?;
    Ok(rows.into_iter().map(sold).collect())
}

/// The decimals of a document's currency.
pub(crate) fn places(currency: Option<&str>) -> u32 {
    attome_billing::tax::minor_units(currency.unwrap_or("SAR").trim())
}

/// A line of a document with its id, version, currency and total, then what
/// [`sold`] takes.
type StoredLine = (
    Uuid,
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// Works the lines `sql` finds of a document out again after it took another
/// currency. Each of their amounts was rounded to its decimals by itself, so
/// three at 33.35 stood there as 33 each and 100 together. Saving a line works
/// it out ([`crate::line_prices`]); one that somebody else saved meanwhile, or
/// that is no draft's any more, needs nothing.
async fn work_out_again(
    state: &EngineState,
    line: &str,
    sql: &str,
    document: Uuid,
    actor: Option<Uuid>,
) -> Result<(), AppError> {
    let rows: Vec<StoredLine> = sqlx::query_as(sql)
        .bind(document)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let system = SecurityContext::system_synthetic(actor.unwrap_or(Uuid::nil()), "document totals");
    for (id, version, currency, total, quantity, price, discount, vat_rate, tax) in rows {
        let stored = sold((quantity, price, discount, vat_rate, tax));
        let decimals = places(currency.as_deref());
        let net = stored.net(decimals);
        if dec(total) == net && stored.tax == stored.vat_on(net, decimals) {
            continue;
        }
        let body = json!({ "line_total": number_of(net) });
        let saved = update_record_for(state, &system, system.user_id, line, id, version, body);
        match saved.await {
            Ok(_)
            | Err(AppError::VersionConflict | AppError::NotFound | AppError::Translated { .. }) => {
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

type QuoteRow = (
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// Locks a draft quote and adds it up: what it comes to, and the amounts to
/// write when the stored ones differ. `None` when it is no draft.
pub(crate) async fn quote_sums(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<Option<(QuoteTotals, Option<Totals>)>, AppError> {
    let row: Option<QuoteRow> = sqlx::query_as(
        "SELECT row_version, currency, discount_percent::text, subtotal::text, \
                discount_total::text, vat_estimate::text, grand_total::text \
           FROM quote WHERE id = $1 AND COALESCE(status, 'draft') = 'draft' \
            AND (is_active IS NULL OR is_active = true) FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let Some((row_version, currency, percent, subtotal, discount, vat, grand)) = row else {
        return Ok(None);
    };
    let sql = format!(
        "SELECT {SOLD_COLUMNS} FROM quote_line l WHERE l.quote_ref = $1 \
            AND (l.is_active IS NULL OR l.is_active = true) ORDER BY l.created_at, l.id"
    );
    let lines = lines(conn, &sql, id).await?;
    let sums = totals(&lines, dec(percent), places(currency.as_deref()));
    let amounts = differing(
        [
            ("subtotal", sums.subtotal),
            ("discount_total", sums.discount_total),
            ("vat_estimate", sums.vat_estimate),
            ("grand_total", sums.grand_total),
        ],
        [subtotal, discount, vat, grand],
    );
    let changed = (!amounts.is_empty()).then_some(Totals {
        row_version,
        amounts,
    });
    Ok(Some((sums, changed)))
}

impl LinedDocument for Quote {
    fn hook_name(&self) -> &'static str {
        "sales.quote_totals_follow_lines"
    }

    fn document(&self) -> &'static str {
        "quote"
    }

    fn line(&self) -> &'static str {
        "quote_line"
    }

    fn link(&self) -> &'static str {
        "quote_ref"
    }

    fn deciding(&self) -> &'static [&'static str] {
        &["discount_percent", "currency"]
    }

    fn totals<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        _state: &'a EngineState,
        id: Uuid,
    ) -> TotalsFuture<'a> {
        Box::pin(async move { Ok(quote_sums(conn, id).await?.and_then(|(_, changed)| changed)) })
    }

    fn decided<'a>(
        &'a self,
        state: &'a EngineState,
        id: Uuid,
        moved: &'a [&'static str],
        actor: Option<Uuid>,
    ) -> FollowFuture<'a> {
        Box::pin(async move {
            if moved.contains(&"currency") {
                let sql = format!(
                    "SELECT l.id, l.row_version, d.currency, l.line_total::text, {SOLD_COLUMNS} \
                       FROM quote d JOIN quote_line l ON l.quote_ref = d.id \
                      WHERE d.id = $1 AND COALESCE(d.status, 'draft') = 'draft' \
                        AND (l.is_active IS NULL OR l.is_active = true)"
                );
                work_out_again(state, "quote_line", &sql, id, actor).await?;
            }
            follow(state, self, id, actor).await.map(drop)
        })
    }
}

type OrderRow = (
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// What an order comes to: its lines, its shipping and the VAT on both. Pure.
fn order_totals(lines: &[SoldLine], shipping: Decimal, rate: Decimal, places: u32) -> QuoteTotals {
    let mut sums = totals(lines, Decimal::ZERO, places);
    let vat = round(shipping * rate / Decimal::ONE_HUNDRED, places);
    sums.vat_estimate += vat;
    sums.grand_total += shipping + vat;
    sums
}

impl LinedDocument for Order {
    fn hook_name(&self) -> &'static str {
        "sales.order_totals_follow_lines"
    }

    fn document(&self) -> &'static str {
        "order"
    }

    fn line(&self) -> &'static str {
        "order_line"
    }

    fn link(&self) -> &'static str {
        "order_ref"
    }

    fn deciding(&self) -> &'static [&'static str] {
        &["shipping_total", "currency"]
    }

    fn totals<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        state: &'a EngineState,
        id: Uuid,
    ) -> TotalsFuture<'a> {
        Box::pin(async move {
            let row: Option<OrderRow> = sqlx::query_as(
                "SELECT o.row_version, o.currency, to_jsonb(o) ->> 'shipping_total', \
                        o.subtotal::text, o.discount_total::text, o.tax_total::text, \
                        o.grand_total::text \
                   FROM \"order\" o WHERE o.id = $1 AND COALESCE(o.status, 'draft') = 'draft' \
                    AND to_jsonb(o) ->> 'source' IS NULL \
                    AND (o.is_active IS NULL OR o.is_active = true) FOR UPDATE",
            )
            .bind(id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(AppError::internal)?;
            let Some((row_version, currency, shipping, subtotal, discount, tax, grand)) = row
            else {
                return Ok(None);
            };
            let sql = format!(
                "SELECT {SOLD_COLUMNS} FROM order_line l WHERE l.order_ref = $1 \
                    AND (l.is_active IS NULL OR l.is_active = true) ORDER BY l.created_at, l.id"
            );
            let lines = lines(conn, &sql, id).await?;
            let shipping = dec(shipping);
            let rate = match shipping.is_zero() {
                true => None,
                false => crate::line_prices::vat_percent(conn, state, "standard").await?,
            };
            let sums = order_totals(
                &lines,
                shipping,
                rate.unwrap_or(Decimal::ZERO),
                places(currency.as_deref()),
            );
            let amounts = differing(
                [
                    ("subtotal", sums.subtotal),
                    ("discount_total", sums.discount_total),
                    ("tax_total", sums.vat_estimate),
                    ("grand_total", sums.grand_total),
                ],
                [subtotal, discount, tax, grand],
            );
            Ok((!amounts.is_empty()).then_some(Totals {
                row_version,
                amounts,
            }))
        })
    }

    fn decided<'a>(
        &'a self,
        state: &'a EngineState,
        id: Uuid,
        moved: &'a [&'static str],
        actor: Option<Uuid>,
    ) -> FollowFuture<'a> {
        Box::pin(async move {
            if moved.contains(&"currency") {
                let sql = format!(
                    "SELECT l.id, l.row_version, d.currency, l.line_total::text, {SOLD_COLUMNS} \
                       FROM \"order\" d JOIN order_line l ON l.order_ref = d.id \
                      WHERE d.id = $1 AND COALESCE(d.status, 'draft') = 'draft' \
                        AND to_jsonb(d) ->> 'source' IS NULL \
                        AND (l.is_active IS NULL OR l.is_active = true)"
                );
                work_out_again(state, "order_line", &sql, id, actor).await?;
            }
            follow(state, self, id, actor).await.map(drop)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn d(text: &str) -> Decimal {
        Decimal::from_str(text).unwrap()
    }

    #[test]
    fn a_line_row_reads_as_it_is_stored() {
        let line = sold((
            Some("2".into()),
            Some("100.500000".into()),
            None,
            Some("15".into()),
            Some("30.15".into()),
        ));
        assert_eq!(line.net(2), d("201"));
        assert_eq!(line.vat_on(line.net(2), 2), d("30.15"));
        assert_eq!(sold((None, None, None, None, None)), SoldLine::default());
    }

    #[test]
    fn an_order_adds_its_shipping_and_the_vat_on_it() {
        let line = SoldLine {
            quantity: d("1"),
            unit_price: d("100"),
            vat_rate: Some(d("15")),
            ..SoldLine::default()
        };
        let sums = order_totals(&[line], d("20"), d("15"), 2);
        assert_eq!(sums.subtotal, d("100"));
        assert_eq!(sums.vat_estimate, d("18"));
        assert_eq!(sums.grand_total, d("138"));
        let untaxed = order_totals(&[line], d("20"), d("0"), 2);
        assert_eq!(untaxed.grand_total, d("135"));
    }
}
