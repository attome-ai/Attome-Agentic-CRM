//! A deal's lines saved as a whole (roadmap D6-T10): somebody types into the
//! table of a deal's lines and saves it once. Everything is written in one
//! transaction, under the deal's lock and with its `If-Match` row version, or
//! nothing is. The lines stand in the order they came in, one that did not
//! come is removed, and the deal's price list and its discount on all of them
//! are set with them.
//!
//! A new line, and one that gets another product, takes the list price of the
//! deal's price list; a line that keeps its product keeps the list price it
//! was added with.

use std::collections::{HashMap, HashSet};

use attome_audit::AuditOperation;
use attome_core::EngineState;
use attome_security::RecordAction;
use attome_server::authz::{Authorized, Privilege};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::opportunity_lines::{
    MAX_LINES_PAGE, SalesLinesChanged, begin_change, changed, check_kind, if_match, list_prices,
    not_listed, optional_dec, optional_percent, refused, reprice_in_tx, require,
};
use crate::split_store::OpportunityUpdate;

/// One of the deal's lines.
#[derive(Debug, Deserialize, ToSchema)]
pub struct SalesLineRow {
    /// The line it is; a new one without it.
    #[serde(default)]
    pub id: Option<Uuid>,
    pub product_ref: Uuid,
    /// Decimal text; 1 when absent.
    #[serde(default)]
    pub quantity: Option<String>,
    /// Decimal text; the list price counts when absent.
    #[serde(default)]
    pub sales_price: Option<String>,
    /// Decimal text, 0 to 100.
    #[serde(default)]
    pub discount_percent: Option<String>,
    /// Decimal text, off the price of one, after the percent.
    #[serde(default)]
    pub discount_amount: Option<String>,
    /// `one_time` (default) or `recurring`.
    #[serde(default)]
    pub line_kind: Option<String>,
    /// `monthly` or `yearly`, for a recurring line.
    #[serde(default)]
    pub recurrence: Option<String>,
    #[serde(default)]
    pub term_months: Option<i32>,
}

/// All lines of a deal.
#[derive(Debug, Deserialize, ToSchema)]
pub struct SalesLinesBody {
    /// The deal's lines from now on, in this order; up to 500.
    pub lines: Vec<SalesLineRow>,
    /// The price list new lines take their prices from; the deal's own when absent.
    #[serde(default)]
    pub price_list_ref: Option<Uuid>,
    /// The discount on the whole deal: decimal text, 0 to 100; none when absent.
    #[serde(default)]
    pub deal_discount_percent: Option<String>,
}

/// A checked line, as [`WRITE`] reads it.
#[derive(Debug, Serialize)]
struct Row<'a> {
    id: Uuid,
    product_ref: Uuid,
    quantity: String,
    list_price: Option<String>,
    sales_price: Option<String>,
    discount_percent: Option<String>,
    discount_amount: Option<String>,
    line_kind: &'a str,
    recurrence: Option<&'a str>,
    term_months: Option<i32>,
    sort_order: usize,
}

const WRITE: &str = "INSERT INTO opportunity_line \
       (id, opportunity_ref, product_ref, name, quantity, list_price, sales_price, \
        discount_percent, discount_amount, line_kind, recurrence, term_months, sort_order, \
        owner_ref) \
     SELECT l.id, o.id, l.product_ref, p.name, l.quantity, l.list_price, l.sales_price, \
            l.discount_percent, l.discount_amount, l.line_kind, l.recurrence, l.term_months, \
            l.sort_order, o.owner_ref \
     FROM jsonb_to_recordset($2) AS l(id uuid, product_ref uuid, quantity numeric, \
              list_price numeric, sales_price numeric, discount_percent numeric, \
              discount_amount numeric, line_kind text, recurrence text, term_months numeric, \
              sort_order numeric) \
     JOIN opportunity o ON o.id = $1 LEFT JOIN product p ON p.id = l.product_ref \
     ON CONFLICT (id) DO UPDATE SET product_ref = EXCLUDED.product_ref, \
         name = COALESCE(EXCLUDED.name, opportunity_line.name), quantity = EXCLUDED.quantity, \
         list_price = EXCLUDED.list_price, sales_price = EXCLUDED.sales_price, \
         discount_percent = EXCLUDED.discount_percent, \
         discount_amount = EXCLUDED.discount_amount, line_kind = EXCLUDED.line_kind, \
         recurrence = EXCLUDED.recurrence, term_months = EXCLUDED.term_months, \
         sort_order = EXCLUDED.sort_order, modified_at = now(), \
         row_version = opportunity_line.row_version + 1";

/// What a line that stays keeps, or is compared with.
#[derive(Debug)]
struct Stored {
    product: Option<Uuid>,
    list_price: Option<String>,
    recurring: bool,
}

/// Id, product, list price and kind.
type StoredRow = (Uuid, Option<Uuid>, Option<String>, Option<String>);

async fn stored_lines(
    tx: &mut attome_db::Tx<'_>,
    opportunity: Uuid,
) -> Result<HashMap<Uuid, Stored>, AppError> {
    let rows: Vec<StoredRow> = sqlx::query_as(
        "SELECT id, product_ref, list_price::text, line_kind FROM opportunity_line \
         WHERE opportunity_ref = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(opportunity)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .map(|(id, product, list_price, kind)| {
            let recurring = kind.as_deref() == Some("recurring");
            (
                id,
                Stored {
                    product,
                    list_price,
                    recurring,
                },
            )
        })
        .collect())
}

/// Refuses a price list that is not there.
async fn check_price_list(tx: &mut attome_db::Tx<'_>, id: Uuid) -> Result<(), AppError> {
    let found: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM price_list \
             WHERE id = $1 AND (is_active IS NULL OR is_active = true))",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    if found {
        return Ok(());
    }
    Err(refused(
        "price_list_ref",
        "invalid",
        "There is no such price list.".into(),
    ))
}

/// What can be told without the database: how many lines there are, that each
/// is there once, and that its kind is one.
fn check(lines: &[SalesLineRow]) -> Result<(), AppError> {
    if i64::try_from(lines.len()).is_ok_and(|n| n > MAX_LINES_PAGE) {
        return Err(AppError::Validation(format!(
            "a deal has at most {MAX_LINES_PAGE} lines"
        )));
    }
    let mut seen = HashSet::new();
    if !lines
        .iter()
        .filter_map(|line| line.id)
        .all(|id| seen.insert(id))
    {
        return Err(AppError::Validation("a line is in lines twice".into()));
    }
    lines
        .iter()
        .try_for_each(|line| check_kind(line.line_kind.as_deref(), line.recurrence.as_deref()))
}

/// Set all lines of a deal
///
/// Writes the deal's lines as they are sent, in that order, with its price list and the discount on
/// the whole deal; a line that is not sent is removed. All of it is written or nothing, with the
/// deal's totals, amount and split amounts. Needs the deal's `If-Match` row version and update
/// rights on it. Audited.
#[utoipa::path(
    put,
    path = "/api/v1/sales/opportunities/{id}/lines",
    tag = "sales",
    params(
        ("id" = Uuid, Path, description = "The opportunity"),
        ("If-Match" = String, Header, description = "The opportunity's row_version, quoted"),
    ),
    request_body = SalesLinesBody,
    responses(
        (status = 200, description = "The lines are written and the deal repriced", body = SalesLinesChanged),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller may not update this opportunity", body = ErrorResponse),
        (status = 404, description = "No such opportunity, or a line that is not one of its lines", body = ErrorResponse),
        (status = 409, description = "Stale row_version, or the deal is being changed", body = ErrorResponse),
        (status = 422, description = "If-Match missing, a bad value, or product_not_on_price_list", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update)])))),
)]
pub(crate) async fn put_sales_lines(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<OpportunityUpdate>>,
    Path(opportunity): Path<Uuid>,
    headers: HeaderMap,
    Json(body): Json<SalesLinesBody>,
) -> Result<Json<SalesLinesChanged>, AppError> {
    let expected = if_match(&headers)?;
    check(&body.lines)?;
    let discount = optional_percent(
        "deal_discount_percent",
        body.deal_discount_percent.as_deref(),
    )?;
    require(&state, &ctx, opportunity, RecordAction::Update).await?;
    let may_recur = state
        .feature_flags()
        .is_on(crate::flags::RECURRING_LINES, &ctx)
        .await;
    let (mut tx, mut price_list, currency) = begin_change(&state, opportunity, expected).await?;
    if let Some(other) = body.price_list_ref.filter(|id| Some(*id) != price_list) {
        check_price_list(&mut tx, other).await?;
        price_list = Some(other);
    }
    let stored = stored_lines(&mut tx, opportunity).await?;

    let old_of = |line: &SalesLineRow| line.id.and_then(|id| stored.get(&id));
    // A line that is about the same product as before.
    let kept =
        |line: &SalesLineRow| old_of(line).filter(|old| old.product == Some(line.product_ref));
    let to_price: Vec<Uuid> = body
        .lines
        .iter()
        .filter(|line| kept(line).is_none())
        .map(|line| line.product_ref)
        .collect();
    let prices = list_prices(&mut tx, price_list, currency.as_deref(), &to_price).await?;
    let mut rows = Vec::with_capacity(body.lines.len());
    for (at, line) in body.lines.iter().enumerate() {
        let field = |name: &str| format!("lines[{at}].{name}");
        let old = old_of(line);
        if line.id.is_some() && old.is_none() {
            return Err(AppError::NotFound);
        }
        let line_kind = line.line_kind.as_deref().unwrap_or("one_time");
        if line_kind == "recurring" && !may_recur && !old.is_some_and(|old| old.recurring) {
            return Err(AppError::Validation(
                "recurring lines are not switched on (sales.recurring_lines)".into(),
            ));
        }
        let list_price = match kept(line) {
            Some(old) => old.list_price.clone(),
            None => {
                let price = prices.get(&line.product_ref);
                let price = price.ok_or_else(|| not_listed(&field("product_ref")))?;
                Some(price.to_string())
            }
        };
        let [quantity, sales_price, discount_amount] = [
            ("quantity", &line.quantity),
            ("sales_price", &line.sales_price),
            ("discount_amount", &line.discount_amount),
        ]
        .map(|(name, text)| optional_dec(&field(name), text.as_deref()));
        rows.push(Row {
            id: line.id.unwrap_or_else(Uuid::now_v7),
            product_ref: line.product_ref,
            quantity: quantity?.unwrap_or_else(|| "1".into()),
            list_price,
            sales_price: sales_price?,
            discount_percent: optional_percent(
                &field("discount_percent"),
                line.discount_percent.as_deref(),
            )?,
            discount_amount: discount_amount?,
            line_kind,
            recurrence: line.recurrence.as_deref(),
            term_months: line.term_months,
            sort_order: at + 1,
        });
    }

    let gone: Vec<Uuid> = stored
        .keys()
        .copied()
        .filter(|id| !rows.iter().any(|row| row.id == *id))
        .collect();
    sqlx::query(
        "UPDATE opportunity_line SET is_active = false, modified_at = now(), \
             row_version = row_version + 1 WHERE id = ANY($1)",
    )
    .bind(&gone)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    // A split of a removed line has nothing left to divide.
    sqlx::query("DELETE FROM opportunity_split WHERE line_ref = ANY($1)")
        .bind(&gone)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    sqlx::query(WRITE)
        .bind(opportunity)
        .bind(serde_json::to_value(&rows).map_err(AppError::internal)?)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    sqlx::query(
        "UPDATE opportunity SET deal_discount_percent = $2::numeric, price_list_ref = $3 \
         WHERE id = $1",
    )
    .bind(opportunity)
    .bind(discount)
    .bind(price_list)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let totals = reprice_in_tx(&mut tx, opportunity).await?;
    attome_audit::write_business_event_in_tx(
        &mut tx,
        &attome_audit::audit_service(&state),
        attome_audit::BusinessEvent::new(
            "opportunity",
            opportunity,
            AuditOperation::Update,
            "sales.lines_set",
            ctx.user_id,
        ),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(Json(changed(opportunity, None, totals)))
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(put_sales_lines),
    components(schemas(SalesLinesBody, SalesLineRow))
)]
pub(crate) struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    fn line(id: Option<Uuid>, kind: Option<&str>) -> SalesLineRow {
        SalesLineRow {
            id,
            product_ref: Uuid::now_v7(),
            quantity: None,
            sales_price: None,
            discount_percent: None,
            discount_amount: None,
            line_kind: kind.map(str::to_owned),
            recurrence: None,
            term_months: None,
        }
    }

    #[test]
    fn a_line_comes_once_and_is_of_a_known_kind() {
        let id = Uuid::now_v7();
        assert!(check(&[line(Some(id), None), line(None, None), line(None, None)]).is_ok());
        assert!(check(&[line(Some(id), None), line(Some(id), None)]).is_err());
        assert!(check(&[line(None, Some("lease"))]).is_err());
    }
}
