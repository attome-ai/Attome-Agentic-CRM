//! A draft invoice shows what issuing it would charge.
//!
//! - **A line works its own amounts out as it is saved** ([`LineAmounts`], a
//!   save-time check): the VAT rate of its category on the invoice's day, the
//!   VAT and the total, by the arithmetic of [`crate::tax`]. What a caller
//!   sends for those is replaced. Without a rate (no regions pack, or no rate
//!   for the day) the line is its net; issuing then still refuses.
//! - **The invoice's totals follow its lines** ([`Invoice`], through the
//!   shared after-commit hook), and its lines follow its currency and its
//!   day, which decide their VAT.
//! - **An issued invoice stays as it is**: no line is added, changed or taken
//!   away, and the invoice itself is not deleted. Corrections are credit and
//!   debit notes.
//!
//! Left alone: an invoice mirrored from another system (`external_mirror`)
//! and what an import loads, which have the amounts they had there; an invoice
//! without lines, whose amount was typed in; and every invoice where the
//! finance pack is installed without this one ([`is_installed`]).

use attome_core::EngineState;
use attome_core::record_check::{
    RecordCheck, RecordCheckFuture, RecordDelete, RecordDeleteFuture, RecordSave, is_history,
};
use attome_records::document_totals::{
    FollowFuture, LinedDocument, Totals, TotalsFuture, differing, follow,
};
use attome_records::money::{decimal_of, fill_amount, number_of};
use attome_server::security::SecurityContext;
use attome_types::AppError;
use chrono::{NaiveDate, Utc};
use rust_decimal::Decimal;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use std::str::FromStr;
use uuid::Uuid;

use crate::invoice::{category_of, vat_percent};
use crate::tax::{LineAmounts as Amounts, invoice_totals, line_amounts, minor_units};

/// The invoices of another system, kept here as they are there.
const MIRRORED: &str = "external_mirror";

/// What of a line may only change while its invoice is a draft.
const FIXED_ONCE_ISSUED: [&str; 14] = [
    "invoice_ref",
    "product_ref",
    "description",
    "unit",
    "quantity",
    "unit_price",
    "discount",
    "vat_category",
    "vat_rate",
    "vat_amount",
    "line_total",
    "period_from",
    "period_to",
    // A deleted line coming back.
    "is_active",
];

/// Whether invoices have lines here. The finance pack keeps invoices on its
/// own, without the columns this module reads.
fn is_installed(state: &EngineState) -> bool {
    state.entities.load().get("invoice_line").is_some()
}

fn stored(text: Option<String>) -> Decimal {
    text.and_then(|t| Decimal::from_str(t.trim()).ok())
        .unwrap_or(Decimal::ZERO)
}

fn uuid_of(body: &Map<String, Value>, field: &str) -> Option<Uuid> {
    body.get(field)
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id).ok())
}

/// An invoice as its lines need it.
#[derive(Debug, Clone, Default)]
struct Head {
    status: Option<String>,
    currency: Option<String>,
    source: Option<String>,
    number: Option<String>,
    supply_date: Option<NaiveDate>,
    issued_date: Option<NaiveDate>,
}

impl Head {
    fn is_draft(&self) -> bool {
        self.status.as_deref().unwrap_or("draft") == "draft"
    }

    fn is_mirrored(&self) -> bool {
        self.source.as_deref() == Some(MIRRORED)
    }

    /// Whether it ever went out: a draft that was voided did not.
    fn was_issued(&self) -> bool {
        !self.is_draft() && self.number.as_deref().is_some_and(|n| !n.trim().is_empty())
    }

    fn currency(&self) -> &str {
        self.currency
            .as_deref()
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .unwrap_or("SAR")
    }

    /// The day whose VAT rate applies.
    fn day(&self) -> NaiveDate {
        self.supply_date
            .or(self.issued_date)
            .unwrap_or_else(|| Utc::now().date_naive())
    }
}

type HeadRow = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<NaiveDate>,
    Option<NaiveDate>,
);

/// Reads the invoice, held as it is until the save commits: it is not issued
/// between the check and the write.
async fn head(conn: &mut PgConnection, invoice: Uuid) -> Result<Option<Head>, AppError> {
    let row: Option<HeadRow> = sqlx::query_as(
        "SELECT status, currency, source, invoice_number, supply_date::date, issued_date::date \
           FROM invoice WHERE id = $1 FOR SHARE",
    )
    .bind(invoice)
    .fetch_optional(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(row.map(
        |(status, currency, source, number, supply_date, issued_date)| Head {
            status,
            currency,
            source,
            number,
            supply_date,
            issued_date,
        },
    ))
}

/// A line as it is stored.
#[derive(Debug, Clone, Default)]
struct Line {
    invoice: Option<Uuid>,
    product: Option<Uuid>,
    quantity: Decimal,
    unit_price: Decimal,
    discount: Decimal,
    category: Option<String>,
}

type LineRow = (
    Option<Uuid>,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

async fn stored_line(conn: &mut PgConnection, line: Uuid) -> Result<Line, AppError> {
    let row: Option<LineRow> = sqlx::query_as(
        "SELECT invoice_ref, product_ref, quantity::text, unit_price::text, discount::text, \
                vat_category \
           FROM invoice_line WHERE id = $1",
    )
    .bind(line)
    .fetch_optional(conn)
    .await
    .map_err(AppError::internal)?;
    let Some((invoice, product, quantity, unit_price, discount, category)) = row else {
        return Ok(Line::default());
    };
    Ok(Line {
        invoice,
        product,
        quantity: stored(quantity),
        unit_price: stored(unit_price),
        discount: stored(discount),
        category,
    })
}

/// The VAT category a product is sold under, when the product says so.
pub async fn product_category(
    conn: &mut PgConnection,
    product: Uuid,
) -> Result<Option<String>, AppError> {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT to_jsonb(p) ->> 'vat_category' FROM product p WHERE id = $1",
    )
    .bind(product)
    .fetch_optional(conn)
    .await
    .map(Option::flatten)
    .map_err(AppError::internal)
}

fn line_is_final() -> AppError {
    AppError::in_words(
        "This invoice is no longer a draft, so its lines no longer change. An issued invoice is \
         corrected with a credit note or a debit note.",
        "لم تعد هذه الفاتورة مسودة، فلا تتغير بنودها. تُصحَّح الفاتورة الصادرة بإشعار دائن أو إشعار مدين.",
    )
}

/// The check on `invoice_line`.
#[derive(Debug, Clone, Copy, Default)]
pub struct LineAmounts;

async fn work_out(
    conn: &mut PgConnection,
    state: &EngineState,
    save: RecordSave<'_>,
) -> Result<Option<Map<String, Value>>, AppError> {
    let body = save.body;
    if is_history() || !(save.record_id.is_none() || touches(body)) {
        return Ok(None);
    }
    let line = match save.record_id {
        Some(id) => stored_line(conn, id).await?,
        None => Line::default(),
    };
    let Some(invoice) = uuid_of(body, "invoice_ref").or(line.invoice) else {
        return Ok(None);
    };
    let Some(document) = head(conn, invoice).await? else {
        return Ok(None);
    };
    if document.is_mirrored() {
        return Ok(None);
    }
    // A line leaving an issued invoice changes that one as well.
    let left = match line.invoice.filter(|from| *from != invoice) {
        Some(from) => head(conn, from).await?,
        None => None,
    };
    if !document.is_draft() || left.is_some_and(|from| !from.is_draft()) {
        return Err(line_is_final());
    }
    let sent = |field: &str, stored: Decimal| match body.get(field) {
        Some(value) => decimal_of(value).unwrap_or(Decimal::ZERO),
        None => stored,
    };
    let mut filled = Map::new();
    // Another product brings the category it is sold under.
    let product = uuid_of(body, "product_ref").or(line.product);
    let kept = line.category.filter(|_| product == line.product);
    let category = match (body.get("vat_category").and_then(Value::as_str), kept) {
        (Some(category), _) => category.to_owned(),
        (None, Some(category)) => category,
        (None, None) => {
            let own = match product {
                Some(product) => product_category(conn, product).await?,
                None => None,
            };
            let category = own.unwrap_or_else(|| "standard".to_owned());
            filled.insert("vat_category".into(), json!(category));
            category
        }
    };
    let rate = vat_percent(conn, state, category_of(Some(&category)), document.day()).await?;
    let amounts = line_amounts(
        sent("quantity", line.quantity),
        sent("unit_price", line.unit_price),
        sent("discount", line.discount),
        rate.unwrap_or(Decimal::ZERO),
        minor_units(document.currency()),
    );
    filled.insert("vat_rate".into(), rate.map_or(Value::Null, number_of));
    let registry = state.entities.load();
    let attrs = registry.get("invoice_line").map_or(&[][..], |m| &m.attrs);
    for (field, amount) in [("vat_amount", amounts.vat), ("line_total", amounts.total)] {
        fill_amount(&mut filled, attrs, field, amount, document.currency());
    }
    Ok(Some(filled))
}

/// Whether a save changes anything an issued invoice fixes, or that decides a
/// draft line's amounts. Pure.
fn touches(body: &Map<String, Value>) -> bool {
    FIXED_ONCE_ISSUED.iter().any(|f| body.contains_key(*f))
}

impl RecordCheck for LineAmounts {
    fn check<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        state: &'a EngineState,
        save: RecordSave<'a>,
    ) -> RecordCheckFuture<'a> {
        Box::pin(work_out(conn, state, save))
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
            let Some(invoice) = stored_line(conn, delete.record_id).await?.invoice else {
                return Ok(());
            };
            match head(conn, invoice).await? {
                Some(head) if !head.is_draft() && !head.is_mirrored() => Err(line_is_final()),
                _ => Ok(()),
            }
        })
    }
}

/// The check on `invoice`: an issued one is not deleted.
#[derive(Debug, Clone, Copy, Default)]
pub struct IssuedStays;

impl RecordCheck for IssuedStays {
    fn check<'a>(
        &'a self,
        _conn: &'a mut PgConnection,
        _state: &'a EngineState,
        _save: RecordSave<'a>,
    ) -> RecordCheckFuture<'a> {
        Box::pin(async { Ok(None) })
    }

    fn check_delete<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        state: &'a EngineState,
        delete: RecordDelete<'a>,
    ) -> RecordDeleteFuture<'a> {
        Box::pin(async move {
            if delete.undoes_load || !is_installed(state) {
                return Ok(());
            }
            match head(conn, delete.record_id).await? {
                Some(head) if head.was_issued() && !head.is_mirrored() => Err(AppError::in_words(
                    "An issued invoice is kept. Cancel it, which makes a credit note, instead of \
                     deleting it.",
                    "الفاتورة الصادرة تُحفظ ولا تُحذف. ألغِها، فيصدر بها إشعار دائن.",
                )),
                _ => Ok(()),
            }
        })
    }
}

/// An invoice and its lines, for the shared totals hook.
#[derive(Debug, Clone, Copy, Default)]
pub struct Invoice;

/// Whether the lines of an invoice decide what it comes to: it has some, and
/// it is not another system's.
async fn follows_its_lines(state: &EngineState, invoice: Uuid) -> Result<bool, AppError> {
    if !is_installed(state) {
        return Ok(false);
    }
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM invoice i JOIN invoice_line l ON l.invoice_ref = i.id \
                         WHERE i.id = $1 AND i.source IS DISTINCT FROM $2 \
                           AND (l.is_active IS NULL OR l.is_active = true))",
    )
    .bind(invoice)
    .bind(MIRRORED)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// The version, the source and the stored [`totals_of`] fields.
type TotalsRow = (
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// The fields of a draft that its lines decide, with what they come to;
/// `discount` is what the lines' discounts add up to. Nothing is paid on a
/// draft: what is open is the whole amount. The finance pack's `amount` is
/// what finance-only views show. Pure.
pub(crate) fn totals_of(totals: Amounts, discount: Decimal) -> [(&'static str, Decimal); 6] {
    [
        ("discount_total", discount),
        ("net_total", totals.net),
        ("vat_total", totals.vat),
        ("grand_total", totals.total),
        ("open_total", totals.total),
        ("amount", totals.total),
    ]
}

impl LinedDocument for Invoice {
    fn hook_name(&self) -> &'static str {
        "billing.totals_follow_lines"
    }

    fn document(&self) -> &'static str {
        "invoice"
    }

    fn line(&self) -> &'static str {
        "invoice_line"
    }

    fn link(&self) -> &'static str {
        "invoice_ref"
    }

    fn deciding(&self) -> &'static [&'static str] {
        &["currency", "supply_date", "issued_date"]
    }

    fn totals<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        state: &'a EngineState,
        id: Uuid,
    ) -> TotalsFuture<'a> {
        Box::pin(async move {
            if !is_installed(state) {
                return Ok(None);
            }
            let row: Option<TotalsRow> = sqlx::query_as(
                "SELECT row_version, source, discount_total::text, net_total::text, \
                        vat_total::text, grand_total::text, open_total::text, amount::text \
                   FROM invoice \
                  WHERE id = $1 AND COALESCE(status, 'draft') = 'draft' \
                    AND (is_active IS NULL OR is_active = true) FOR UPDATE",
            )
            .bind(id)
            .fetch_optional(&mut *conn)
            .await
            .map_err(AppError::internal)?;
            let Some((row_version, source, off, net, vat, grand, open, amount)) = row else {
                return Ok(None);
            };
            if source.as_deref() == Some(MIRRORED) {
                return Ok(None);
            }
            let lines: Vec<(Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
                "SELECT discount::text, vat_amount::text, line_total::text FROM invoice_line \
                  WHERE invoice_ref = $1 AND (is_active IS NULL OR is_active = true)",
            )
            .bind(id)
            .fetch_all(&mut *conn)
            .await
            .map_err(AppError::internal)?;
            let mut discount = Decimal::ZERO;
            let lines: Vec<Amounts> = lines
                .into_iter()
                .map(|(off, vat, total)| {
                    discount += stored(off);
                    let (vat, total) = (stored(vat), stored(total));
                    Amounts {
                        net: total - vat,
                        vat,
                        total,
                    }
                })
                .collect();
            let amounts = differing(
                totals_of(invoice_totals(&lines), discount),
                [off, net, vat, grand, open, amount],
            );
            Ok((!amounts.is_empty()).then_some(Totals {
                row_version,
                amounts,
            }))
        })
    }

    /// Its day and its currency decide the VAT of every line.
    fn decided<'a>(
        &'a self,
        state: &'a EngineState,
        id: Uuid,
        _moved: &'a [&'static str],
        actor: Option<Uuid>,
    ) -> FollowFuture<'a> {
        Box::pin(async move {
            if !follows_its_lines(state, id).await? {
                return Ok(());
            }
            let system =
                SecurityContext::system_synthetic(actor.unwrap_or(Uuid::nil()), "document totals");
            match crate::invoice::recompute_draft(state, &system, id).await {
                // Issued or deleted meanwhile.
                Ok(_)
                | Err(AppError::Conflict(_) | AppError::NotFound | AppError::Validation(_)) => {
                    Ok(())
                }
                // No VAT rate for the new day. Issuing is what insists on one,
                // and it says so to a person; until then the invoice comes to
                // what its lines say.
                Err(AppError::Translated { .. }) => follow(state, self, id, actor).await.map(drop),
                Err(error) => Err(error),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(text: &str) -> Decimal {
        Decimal::from_str(text).unwrap()
    }

    #[test]
    fn a_draft_that_was_voided_never_went_out() {
        let of = |status: &str, number: Option<&str>| Head {
            status: Some(status.into()),
            number: number.map(Into::into),
            ..Head::default()
        };
        assert!(Head::default().is_draft());
        assert!(!of("draft", Some("INV-1")).was_issued());
        assert!(of("issued", Some("INV-1")).was_issued());
        assert!(!of("void", None).was_issued());
        assert!(!of("void", None).is_draft());
    }

    #[test]
    fn only_what_an_issued_invoice_fixes_is_judged() {
        let body = |field: &str| Map::from_iter([(field.to_owned(), json!(1))]);
        assert!(touches(&body("quantity")));
        assert!(touches(&body("is_active")));
        assert!(!touches(&body("is_locked")));
        assert!(!touches(&body("delivery_note")));
    }

    #[test]
    fn a_draft_is_open_for_its_whole_amount() {
        let amounts = Amounts {
            net: d("240"),
            vat: d("28.5"),
            total: d("268.5"),
        };
        let totals = totals_of(amounts, d("60"));
        assert_eq!(totals[0], ("discount_total", d("60")));
        assert_eq!(totals[1], ("net_total", d("240")));
        assert_eq!(totals[4], ("open_total", d("268.5")));
        assert_eq!(totals[5], ("amount", d("268.5")));
    }
}
