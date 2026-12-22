//! A draft quote's or order's totals follow its lines.
//!
//! `POST .../quotes/{id}/reprice` prices the lines and writes the totals, but
//! a document whose lines were typed in, imported or sent through the API
//! kept empty totals until somebody pressed it. This after-commit hook adds
//! the lines up as they are, with the same arithmetic ([`quote::totals`]);
//! it changes no price. Only a draft is touched, and of the orders only one
//! typed in directly: an order made from a quote or a deal took its totals
//! from there. Unchanged totals are not written, so the document's version
//! moves only when an amount does.

use std::str::FromStr;

use attome_core::EngineState;
use attome_core::record_hooks::{HookEvent, HookFuture, HookOutcome, HookStage, RecordHook};
use attome_records::entity_mutation::{MutationMode, Principal, update_one_as};
use attome_server::security::SecurityContext;
use attome_types::AppError;
use rust_decimal::Decimal;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::quote::totals;

/// How a document names its parts.
struct Document {
    entity: &'static str,
    line: &'static str,
    parent: &'static str,
    tax: &'static str,
    /// Selects the drafts this hook owns, and their discount percent and
    /// shipping.
    head_sql: &'static str,
    lines_sql: &'static str,
}

const DOCUMENTS: [Document; 2] = [
    Document {
        entity: "quote",
        line: "quote_line",
        parent: "quote_ref",
        tax: "vat_estimate",
        head_sql: "SELECT row_version, discount_percent::text, NULL::text, subtotal::text, \
                          discount_total::text, vat_estimate::text, grand_total::text \
                     FROM quote WHERE id = $1 AND COALESCE(status::text, 'draft') = 'draft' \
                      AND (is_active IS NULL OR is_active = true) FOR UPDATE",
        lines_sql: "SELECT quantity::text, unit_price::text, discount_amount::text, tax_amount::text \
                      FROM quote_line WHERE quote_ref = $1 \
                       AND (is_active IS NULL OR is_active = true)",
    },
    Document {
        entity: "order",
        line: "order_line",
        parent: "order_ref",
        tax: "tax_total",
        head_sql: "SELECT row_version, NULL::text, shipping_total::text, subtotal::text, \
                          discount_total::text, tax_total::text, grand_total::text \
                     FROM \"order\" WHERE id = $1 AND COALESCE(status::text, 'draft') = 'draft' \
                      AND quote_ref IS NULL AND opportunity_ref IS NULL \
                      AND (is_active IS NULL OR is_active = true) FOR UPDATE",
        lines_sql: "SELECT quantity::text, unit_price::text, discount_amount::text, tax_amount::text \
                      FROM order_line WHERE order_ref = $1 \
                       AND (is_active IS NULL OR is_active = true)",
    },
];

/// `(row version, discount %, shipping, subtotal, discount, tax, total)`.
type Head = (
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);
/// `(quantity, unit price, discount, tax)`.
type Line = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn amount(raw: Option<&str>) -> Option<Decimal> {
    raw.and_then(|s| Decimal::from_str(s.trim()).ok())
}

/// The amounts to write, or `None` when the stored ones already say so. Pure.
fn changed(tax_field: &str, head: &Head, lines: &[Line]) -> Option<Map<String, Value>> {
    let (_, percent, shipping, subtotal, discount, tax, total) = head;
    let zero = |raw: &Option<String>| amount(raw.as_deref()).unwrap_or(Decimal::ZERO);
    let priced: Vec<_> = lines
        .iter()
        .map(|(q, p, d, t)| (zero(q), zero(p), zero(d), zero(t)))
        .collect();
    let sums = totals(&priced, zero(percent));
    let grand_total = sums.grand_total + zero(shipping).round_dp(2);
    let wanted = [
        ("subtotal", sums.subtotal, subtotal),
        ("discount_total", sums.discount_total, discount),
        (tax_field, sums.vat_estimate, tax),
        ("grand_total", grand_total, total),
    ];
    if wanted
        .iter()
        .all(|(_, value, stored)| amount(stored.as_deref()) == Some(*value))
    {
        return None;
    }
    Some(
        wanted
            .into_iter()
            .map(|(field, value, _)| (field.to_owned(), json!(value.to_string())))
            .collect(),
    )
}

async fn follow(
    state: &EngineState,
    document: &Document,
    id: Uuid,
    actor: Option<Uuid>,
) -> Result<(), AppError> {
    let (entity_id, _, attrs, _) =
        attome_records::entity_crud::resolve_entity(state, document.entity).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let head: Option<Head> = sqlx::query_as(document.head_sql)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    let Some(head) = head else {
        return Ok(());
    };
    let lines: Vec<Line> = sqlx::query_as(document.lines_sql)
        .bind(id)
        .fetch_all(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    let Some(patch) = changed(document.tax, &head, &lines) else {
        return Ok(());
    };
    let system = SecurityContext::system_synthetic(actor.unwrap_or(Uuid::nil()), "document totals");
    update_one_as(
        &mut tx,
        state,
        Principal::Staff(&system),
        document.entity,
        entity_id,
        id,
        &attrs,
        &patch,
        actor,
        head.0,
        MutationMode::Strict,
    )
    .await?;
    attome_db::tx::commit(tx).await
}

/// The after-commit hook on quote and order lines.
#[derive(Debug, Clone, Copy, Default)]
pub struct TotalsFollowLines;

impl RecordHook for TotalsFollowLines {
    fn name(&self) -> &str {
        "sales.totals_follow_lines"
    }

    fn entity(&self) -> &str {
        "quote_line"
    }

    fn watches(&self, entity: &str) -> bool {
        DOCUMENTS.iter().any(|d| d.line == entity)
    }

    fn stage(&self) -> HookStage {
        HookStage::AfterCommit
    }

    fn run<'a>(&'a self, state: &'a EngineState, event: HookEvent<'a>) -> HookFuture<'a> {
        Box::pin(async move {
            let Some(document) = DOCUMENTS.iter().find(|d| d.line == event.entity) else {
                return Ok(HookOutcome::Continue);
            };
            let parent = |row: &Map<String, Value>| {
                row.get(document.parent)
                    .and_then(Value::as_str)
                    .and_then(|s| Uuid::parse_str(s).ok())
            };
            let now = parent(event.values);
            // A line moved to another document leaves the old one's totals.
            let before = event.previous.and_then(parent).filter(|p| Some(*p) != now);
            for id in now.into_iter().chain(before) {
                follow(state, document, id, event.actor).await?;
            }
            Ok(HookOutcome::Continue)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Option<String> {
        Some(s.to_owned())
    }

    /// The amount a patch writes; its text may carry any number of zeros.
    fn written(patch: &Map<String, Value>, field: &str) -> Option<Decimal> {
        amount(patch[field].as_str())
    }

    #[test]
    fn totals_are_written_once_and_only_when_they_differ() {
        let lines = vec![
            (text("2"), text("100"), None, text("30")),
            (text("1"), text("50.5"), text("0.5"), None),
        ];
        let empty: Head = (1, None, None, None, None, None, None);
        let patch = changed("vat_estimate", &empty, &lines).expect("the totals are empty");
        assert_eq!(written(&patch, "subtotal"), amount(Some("250.5")));
        assert_eq!(written(&patch, "grand_total"), amount(Some("280")));

        let stored: Head = (
            2,
            None,
            None,
            text("250.500000"),
            text("0.5"),
            text("30"),
            text("280"),
        );
        assert_eq!(changed("vat_estimate", &stored, &lines), None);
    }

    #[test]
    fn an_order_adds_its_shipping() {
        let lines = vec![(text("1"), text("100"), None, text("15"))];
        let head: Head = (1, None, text("20"), None, None, None, None);
        let patch = changed("tax_total", &head, &lines).expect("the totals are empty");
        assert_eq!(written(&patch, "tax_total"), amount(Some("15")));
        assert_eq!(written(&patch, "grand_total"), amount(Some("135")));
    }
}
