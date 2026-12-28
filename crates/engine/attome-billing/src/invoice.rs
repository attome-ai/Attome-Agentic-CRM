//! Draft invoice totals (roadmap F4-T5): each line priced by the tax engine
//! ([`crate::tax`]) and the invoice's stored totals summed from the rounded
//! lines, so a draft always shows what issuing it would charge.
//!
//! - Only a draft is recomputed; an issued invoice keeps its lines and totals
//!   for life (corrections are credit and debit notes), so any other status
//!   answers `409`.
//! - A line works its amounts out as it is saved and the totals follow
//!   (`crate::invoice_lines`), so this mostly finds nothing to do. Issuing
//!   still runs it: it is what insists on a VAT rate for every line.
//! - Lines and the invoice are written through the generic record update
//!   (`attome_records::entity_crud::update_record_for`) with their current
//!   `row_version`, so field rules, audit and change events apply as for any
//!   edit. Nothing is written when a value already matches; when the totals
//!   hook wrote the same document meanwhile, it is read again.
//! - Rates come from the regions pack's `region_tax_rate` records through the
//!   process-wide [`TaxRateCache`]. The seller is the deployment's country
//!   (`billing.seller_country`, default `SA`). The buyer is treated as in the
//!   same country until accounts record one, so reverse charge is not applied
//!   yet; the buyer's VAT number only marks them as registered.

use std::str::FromStr;
use std::sync::OnceLock;

use attome_core::EngineState;
use attome_records::document_totals::differing;
use attome_records::money::number_of;
use attome_security::SecurityContextExt;
use attome_server::security::SecurityContext;
use attome_types::AppError;
use chrono::{NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::invoice_lines::totals_of;
use crate::tax::{
    TaxContext, TaxRateCache, TaxRateRow, VatCategory, determine, invoice_totals, line_amounts,
    minor_units,
};

/// The deployment's country, for the seller side of tax.
pub const SELLER_COUNTRY_SETTING: &str = "billing.seller_country";

/// The seller country when the setting is unset.
pub const DEFAULT_SELLER_COUNTRY: &str = "SA";

/// The process-wide tax-rate cache (see [`TaxRateCache`]'s doc for its
/// source, TTL and invalidation).
pub fn tax_rates() -> &'static TaxRateCache {
    static CACHE: OnceLock<TaxRateCache> = OnceLock::new();
    CACHE.get_or_init(TaxRateCache::default)
}

/// A draft's recomputed totals.
#[derive(Debug, Clone, PartialEq, Serialize, ToSchema)]
pub struct InvoiceTotals {
    pub invoice_id: Uuid,
    pub currency: String,
    /// Decimal amounts, as text.
    pub net_total: String,
    pub vat_total: String,
    pub grand_total: String,
    pub lines: usize,
}

/// A line category as the regions pack and the invoice line store it.
pub fn category_of(code: Option<&str>) -> VatCategory {
    match code.unwrap_or("standard") {
        "reduced" => VatCategory::Reduced,
        "zero_rated" => VatCategory::ZeroRated,
        "exempt" => VatCategory::Exempt,
        "out_of_scope" => VatCategory::OutOfScope,
        _ => VatCategory::Standard,
    }
}

fn decimal(text: Option<&str>) -> Decimal {
    text.and_then(|t| Decimal::from_str(t.trim()).ok())
        .unwrap_or(Decimal::ZERO)
}

/// The seller country: the setting, else [`DEFAULT_SELLER_COUNTRY`].
pub fn seller_country(state: &EngineState) -> String {
    attome_core::setting_registry()
        .get(SELLER_COUNTRY_SETTING)
        .and_then(|descriptor| {
            let (value, _) = state.settings.load().resolve(descriptor, None, None);
            value
                .as_str()
                .map(str::trim)
                .filter(|s| s.len() == 2)
                .map(str::to_ascii_uppercase)
        })
        .unwrap_or_else(|| DEFAULT_SELLER_COUNTRY.to_owned())
}

type RateRow = (String, Option<String>, String, NaiveDate, Option<NaiveDate>);

pub(crate) async fn load_rates(
    conn: &mut sqlx::PgConnection,
) -> Result<std::sync::Arc<Vec<TaxRateRow>>, AppError> {
    tax_rates()
        .get_or_load(|| async move {
            let installed: bool =
                sqlx::query_scalar("SELECT to_regclass('region_tax_rate') IS NOT NULL")
                    .fetch_one(&mut *conn)
                    .await?;
            if !installed {
                return Ok::<_, sqlx::Error>(Vec::new());
            }
            let rows: Vec<RateRow> = sqlx::query_as(
                "SELECT country_code, category, rate::text, effective_from::date, \
                        effective_to::date \
                 FROM region_tax_rate \
                 WHERE (is_active IS NULL OR is_active = true) \
                   AND country_code IS NOT NULL AND rate IS NOT NULL \
                   AND effective_from IS NOT NULL",
            )
            .fetch_all(&mut *conn)
            .await?;
            Ok(rows
                .into_iter()
                .map(|(country, category, rate, from, to)| TaxRateRow {
                    country,
                    category: category_of(category.as_deref()),
                    rate_pct: decimal(Some(&rate)),
                    effective_from: from,
                    effective_to: to,
                })
                .collect())
        })
        .await
        .map_err(|e| AppError::internal(e.to_string()))
}

/// The VAT percent of `category` on `day` where this deployment sells, to a
/// buyer there; `None` while no rate is known (no regions pack, or no rate for
/// that day).
pub async fn vat_percent(
    conn: &mut sqlx::PgConnection,
    state: &EngineState,
    category: VatCategory,
    day: NaiveDate,
) -> Result<Option<Decimal>, AppError> {
    let seller = seller_country(state);
    let rates = load_rates(conn).await?;
    let sale = TaxContext {
        seller_country: seller.clone(),
        buyer_country: seller,
        buyer_vat_registered: false,
        category,
        on_date: day,
    };
    Ok(determine(&sale, &rates).ok().map(|d| d.rate_pct))
}

/// The VAT categories a line may have, as the packs name them.
pub const VAT_CATEGORIES: [&str; 5] = [
    "standard",
    "reduced",
    "zero_rated",
    "exempt",
    "out_of_scope",
];

/// What VAT a line carries on a day, by its category.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct VatRates {
    /// Where the deployment sells: ISO 3166-1, two letters.
    pub country: String,
    pub day: NaiveDate,
    /// The categories with a known rate that day.
    pub rates: Vec<VatRate>,
}

/// One category's rate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct VatRate {
    /// `standard`, `reduced`, `zero_rated`, `exempt` or `out_of_scope`.
    pub category: String,
    /// Percent, a decimal in text (`15`).
    pub percent: String,
}

/// Every category's rate on `day`.
pub async fn vat_rates(state: &EngineState, day: NaiveDate) -> Result<VatRates, AppError> {
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    let mut rates = Vec::with_capacity(VAT_CATEGORIES.len());
    for category in VAT_CATEGORIES {
        if let Some(percent) =
            vat_percent(&mut conn, state, category_of(Some(category)), day).await?
        {
            rates.push(VatRate {
                category: category.to_owned(),
                percent: percent.normalize().to_string(),
            });
        }
    }
    Ok(VatRates {
        country: seller_country(state),
        day,
        rates,
    })
}

type DraftRow = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<NaiveDate>,
    Option<NaiveDate>,
    i64,
);

type LineRow = (
    Uuid,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    i64,
);

/// An invoice's stored net, VAT, grand and open totals and the finance
/// pack's amount, as text.
type TotalsRow = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn changed(old: Option<&str>, new: Decimal) -> bool {
    old.and_then(|o| Decimal::from_str(o.trim()).ok()) != Some(new)
}

/// How often a draft is read again when somebody wrote it meanwhile.
const RECOMPUTE_ATTEMPTS: usize = 3;

/// Recomputes a draft invoice's lines and totals as `ctx`.
pub async fn recompute_draft(
    state: &EngineState,
    ctx: &SecurityContext,
    invoice_id: Uuid,
) -> Result<InvoiceTotals, AppError> {
    for _ in 1..RECOMPUTE_ATTEMPTS {
        match recompute_once(state, ctx, invoice_id).await {
            Err(AppError::VersionConflict) => {}
            answer => return answer,
        }
    }
    recompute_once(state, ctx, invoice_id).await
}

async fn recompute_once(
    state: &EngineState,
    ctx: &SecurityContext,
    invoice_id: Uuid,
) -> Result<InvoiceTotals, AppError> {
    let db = &state.base.db;
    let row: Option<DraftRow> = sqlx::query_as(
        "SELECT status, currency, buyer_vat_number, supply_date::date, issued_date::date, \
                row_version \
         FROM invoice WHERE id = $1 AND (is_active IS NULL OR is_active = true)",
    )
    .bind(invoice_id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let Some((status, currency, buyer_vat, supply_date, issued_date, invoice_version)) = row else {
        return Err(AppError::NotFound);
    };
    ctx.require("invoice", "update")?;
    ctx.require("invoice_line", "update")?;
    if status.as_deref().unwrap_or("draft") != "draft" {
        return Err(AppError::Conflict("only a draft invoice is recomputed"));
    }
    let currency = currency
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(|| "SAR".to_owned());
    let units = minor_units(&currency);
    let on_date = supply_date
        .or(issued_date)
        .unwrap_or_else(|| Utc::now().date_naive());
    let seller = seller_country(state);
    let rates = {
        let mut conn = db.acquire().await.map_err(AppError::internal)?;
        load_rates(&mut conn).await?
    };

    let lines: Vec<LineRow> = sqlx::query_as(
        "SELECT id, quantity::text, unit_price::text, discount::text, vat_category, \
                vat_rate::text, vat_amount::text, line_total::text, row_version \
         FROM invoice_line \
         WHERE invoice_ref = $1 AND (is_active IS NULL OR is_active = true) \
         ORDER BY id",
    )
    .bind(invoice_id)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;

    let mut amounts = Vec::with_capacity(lines.len());
    let mut discounts = Decimal::ZERO;
    for (id, qty, price, discount, category, old_rate, old_vat, old_total, version) in lines {
        let tax_ctx = TaxContext {
            seller_country: seller.clone(),
            buyer_country: seller.clone(),
            buyer_vat_registered: buyer_vat.as_deref().is_some_and(|v| !v.trim().is_empty()),
            category: category_of(category.as_deref()),
            on_date,
        };
        let decision = determine(&tax_ctx, &rates).map_err(|e| match e {
            crate::tax::TaxError::NoRate { country, on_date } => AppError::in_words(
                format!(
                    "No VAT rate is set for {country} on {on_date}. Add it to the tax rates first."
                ),
                format!("لا نسبة ضريبة محددة لـ {country} في {on_date}. أضفها إلى نسب الضريبة أولًا."),
            ),
        })?;
        let line = line_amounts(
            decimal(qty.as_deref()),
            decimal(price.as_deref()),
            decimal(discount.as_deref()),
            decision.rate_pct,
            units,
        );
        discounts += decimal(discount.as_deref());
        amounts.push(line);
        let mut patch = Map::new();
        if changed(old_rate.as_deref(), decision.rate_pct) {
            patch.insert("vat_rate".into(), number_of(decision.rate_pct));
        }
        if changed(old_vat.as_deref(), line.vat) {
            patch.insert("vat_amount".into(), number_of(line.vat));
        }
        if changed(old_total.as_deref(), line.total) {
            patch.insert("line_total".into(), number_of(line.total));
        }
        if !patch.is_empty() {
            attome_records::entity_crud::update_record_for(
                state,
                ctx,
                ctx.user_id,
                "invoice_line",
                id,
                version,
                Value::Object(patch),
            )
            .await?;
        }
    }

    let totals = invoice_totals(&amounts);
    let current: Option<TotalsRow> = sqlx::query_as(
        "SELECT discount_total::text, net_total::text, vat_total::text, grand_total::text, \
                open_total::text, amount::text \
             FROM invoice WHERE id = $1",
    )
    .bind(invoice_id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let patch = differing(
        totals_of(totals, discounts),
        current.unwrap_or_default().into(),
    );
    if !patch.is_empty() {
        attome_records::entity_crud::update_record_for(
            state,
            ctx,
            ctx.user_id,
            "invoice",
            invoice_id,
            invoice_version,
            Value::Object(patch),
        )
        .await?;
    }
    Ok(InvoiceTotals {
        invoice_id,
        currency,
        net_total: totals.net.to_string(),
        vat_total: totals.vat.to_string(),
        grand_total: totals.total.to_string(),
        lines: amounts.len(),
    })
}

/// `invoice.update`: may change invoices.
#[derive(Debug)]
pub struct InvoiceUpdate;

impl attome_server::authz::PrivilegeKey for InvoiceUpdate {
    const KEY: &'static str = "invoice.update";
}

/// Recompute a draft invoice
///
/// Prices each line through the tax engine and stores the invoice totals summed from the rounded
/// lines; only a draft (409 otherwise). Needs update rights on invoices. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/billing/invoices/{id}/recompute",
    tag = "billing",
    params(("id" = Uuid, Path, description = "The draft invoice")),
    responses(
        (status = 200, description = "The draft's lines and totals, recomputed", body = InvoiceTotals),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
        (status = 403, description = "Caller may not update invoices", body = attome_types::ErrorResponse),
        (status = 404, description = "No such invoice", body = attome_types::ErrorResponse),
        (status = 409, description = "The invoice is not a draft, or a line changed meanwhile", body = attome_types::ErrorResponse),
        (status = 422, description = "No VAT rate applies to a line", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::BusinessEvent, attome_audit::AuditOperation::Update)])))),
)]
pub(crate) async fn post_recompute(
    axum::extract::State(state): axum::extract::State<EngineState>,
    ctx: attome_server::authz::Authorized<attome_server::authz::Privilege<InvoiceUpdate>>,
    axum::extract::Path(invoice_id): axum::extract::Path<Uuid>,
) -> Result<axum::Json<InvoiceTotals>, AppError> {
    Ok(axum::Json(recompute_draft(&state, &ctx, invoice_id).await?))
}

/// The day whose rates are asked for.
#[derive(Debug, serde::Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct VatRatesQuery {
    /// Default today.
    day: Option<NaiveDate>,
}

/// List the VAT rates of a day
///
/// The percent each VAT category carries where this deployment sells, for working out a line as it is
/// typed. A category without a known rate is left out. Any signed-in user.
#[utoipa::path(
    get,
    path = "/api/v1/billing/vat-rates",
    tag = "billing",
    params(VatRatesQuery),
    responses(
        (status = 200, description = "The rates of the day", body = VatRates),
        (status = 401, description = "Missing or invalid credentials", body = attome_types::ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn get_vat_rates(
    axum::extract::State(state): axum::extract::State<EngineState>,
    _ctx: attome_server::authz::Authorized<attome_server::authz::SelfService>,
    axum::extract::Query(query): axum::extract::Query<VatRatesQuery>,
) -> Result<axum::Json<VatRates>, AppError> {
    let day = query.day.unwrap_or_else(|| Utc::now().date_naive());
    Ok(axum::Json(vat_rates(&state, day).await?))
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(post_recompute, get_vat_rates),
    components(schemas(InvoiceTotals, VatRates, VatRate))
)]
pub(crate) struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_categories_map_onto_the_tax_engine() {
        assert_eq!(category_of(Some("zero_rated")), VatCategory::ZeroRated);
        assert_eq!(category_of(Some("exempt")), VatCategory::Exempt);
        assert_eq!(category_of(Some("out_of_scope")), VatCategory::OutOfScope);
        assert_eq!(category_of(Some("reduced")), VatCategory::Reduced);
        assert_eq!(category_of(None), VatCategory::Standard);
    }

    #[test]
    fn only_a_different_amount_is_a_change() {
        assert!(!changed(Some("15.00"), Decimal::from_str("15").unwrap()));
        assert!(changed(Some("14.99"), Decimal::from_str("15").unwrap()));
        assert!(changed(None, Decimal::ZERO));
    }
}
