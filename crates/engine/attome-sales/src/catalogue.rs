//! The product picker (roadmap D6-T5): the products on a price list that a
//! line can use on a date, with their list price and quantity breaks,
//! searched by name or by SKU. Only products the caller may read are
//! listed (the product entity's record rules filter the query), and the
//! search terms are bound, never written into the SQL.

use attome_core::EngineState;
use attome_security::{RecordAction, resolve_entity_access_level};
use attome_server::authz::{Authorized, Privilege, PrivilegeKey};
use attome_types::{AppError, ErrorResponse, PaginatedResponse};
use axum::{
    Json,
    extract::{Path, Query, State},
};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

/// `product.read`: may read products.
#[derive(Debug)]
pub struct ProductRead;

impl PrivilegeKey for ProductRead {
    const KEY: &'static str = "product.read";
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ProductPickerQuery {
    /// Part of the product's English or Arabic name, or of its SKU.
    pub q: Option<String>,
    /// An exact SKU or barcode.
    pub sku: Option<String>,
    /// Only these products: their ids, separated by commas, at most 200.
    pub product: Option<String>,
    /// The date the line is for; today when absent.
    pub on: Option<NaiveDate>,
    /// One-based: page 1 is the first page.
    #[param(minimum = 1)]
    pub page: Option<i64>,
    /// Rows per page.
    pub page_size: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PriceBreak {
    pub min_quantity: Option<String>,
    pub price: Option<String>,
    pub discount_percent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct SalesProductPrice {
    pub product_id: Uuid,
    pub name: Option<String>,
    pub name_ar: Option<String>,
    pub sku: Option<String>,
    pub unit_ref: Option<Uuid>,
    pub list_price: Option<String>,
    pub breaks: Vec<PriceBreak>,
}

/// A name search as a LIKE pattern with its wildcards escaped.
pub fn like_pattern(q: &str) -> String {
    let escaped = q
        .trim()
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

/// The most products one call may name: as many as a page holds.
const MOST_PRODUCTS: usize = 200;

/// The ids in a list separated by commas; `None` without one.
fn products_in(list: Option<&str>) -> Result<Option<Vec<Uuid>>, AppError> {
    let ids = list
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(Uuid::parse_str)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| AppError::Validation("product: not a list of ids".into()))?;
    if ids.len() > MOST_PRODUCTS {
        return Err(AppError::Validation(format!(
            "product: at most {MOST_PRODUCTS} at once"
        )));
    }
    Ok((!ids.is_empty()).then_some(ids))
}

/// Pick products from a price list
///
/// The products on the price list a line can use on a date, with list price and quantity breaks,
/// searched by name or SKU; only products the caller may read.
#[utoipa::path(
    get,
    path = "/api/v1/sales/price-lists/{id}/products",
    tag = "sales",
    params(("id" = Uuid, Path, description = "The price list"), ProductPickerQuery),
    responses(
        (status = 200, description = "The products a line can use on the date, with list prices and breaks", body = PaginatedResponse<SalesProductPrice>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks product.read", body = ErrorResponse),
        (status = 404, description = "No such price list", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
pub(crate) async fn get_sales_price_list_products(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<ProductRead>>,
    Path(price_list): Path<Uuid>,
    Query(q): Query<ProductPickerQuery>,
) -> Result<Json<PaginatedResponse<SalesProductPrice>>, AppError> {
    let on = q.on.unwrap_or_else(|| Utc::now().date_naive());
    let products = products_in(q.product.as_deref())?;
    let page = q.page.unwrap_or(1).max(1);
    let page_size = q.page_size.unwrap_or(50).clamp(1, 200);
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM price_list WHERE id = $1 \
             AND (is_active IS NULL OR is_active = true))",
    )
    .bind(price_list)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if !exists {
        return Err(AppError::NotFound);
    }
    let product_entity = state
        .entities
        .load()
        .get("product")
        .map(|m| m.entity_id)
        .ok_or(AppError::NotFound)?;
    let level = resolve_entity_access_level(
        &state.base.db,
        ctx.user_id,
        product_entity,
        "product",
        RecordAction::Read,
    )
    .await?;
    // $1 list, $2 date, $3 what its name or SKU has in it, $4 sku, $5 products; record rules from $6.
    // D-369/D-371: the read scope a record read takes.
    let scope_attrs = state
        .entities
        .load()
        .get_by_id(product_entity)
        .map(|meta| meta.attrs.clone())
        .unwrap_or_default();
    let predicate = attome_security::read_scope(
        &state.base.db,
        &ctx,
        product_entity,
        "product",
        level,
        &scope_attrs,
        "p",
        6,
    )
    .await?;
    let rls = predicate.as_ref().map_or("", |p| p.sql.as_str());
    let next = 6 + attome_security::scope_bind_count(predicate.as_ref());
    let from = format!(
        "FROM price_list_item i \
         JOIN price_list l ON l.id = i.price_list_ref \
         JOIN product p ON p.id = i.product_ref \
         WHERE i.price_list_ref = $1 \
           AND (i.is_active IS NULL OR i.is_active = true) \
           AND (p.is_active IS NULL OR p.is_active = true) \
           AND COALESCE(p.is_orderable, true) \
           AND (l.valid_from IS NULL OR l.valid_from::date <= $2) \
           AND (l.valid_to IS NULL OR l.valid_to::date >= $2) \
           AND ($3::text IS NULL OR p.name ILIKE $3 OR p.name_ar ILIKE $3 OR p.sku ILIKE $3) \
           AND ($4::text IS NULL OR p.sku = $4) \
           AND ($5::uuid[] IS NULL OR p.id = ANY($5)) {rls}"
    );
    let pattern =
        q.q.as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(like_pattern);
    let sku = q
        .sku
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let count_sql = format!("SELECT COUNT(*) {from}");
    let mut count = sqlx::query_scalar::<_, i64>(&count_sql)
        .bind(price_list)
        .bind(on)
        .bind(&pattern)
        .bind(&sku)
        .bind(&products);
    let sql = format!(
        "SELECT row_to_json(r) FROM (SELECT p.id AS product_id, p.name, p.name_ar, p.sku, \
                COALESCE(i.unit_ref, p.default_unit_ref) AS unit_ref, \
                COALESCE(i.list_price, i.price)::text AS list_price, \
                COALESCE((SELECT json_agg(json_build_object( \
                    'min_quantity', b.min_quantity::text, 'price', b.price::text, \
                    'discount_percent', b.discount_percent::text) ORDER BY b.min_quantity) \
                  FROM price_break b WHERE b.price_list_item_ref = i.id \
                    AND (b.is_active IS NULL OR b.is_active = true)), '[]'::json) AS breaks \
         {from} ORDER BY p.name, p.id, i.id LIMIT ${next} OFFSET ${}) r",
        next + 1
    );
    let mut rows = sqlx::query_scalar::<_, serde_json::Value>(&sql)
        .bind(price_list)
        .bind(on)
        .bind(&pattern)
        .bind(&sku)
        .bind(&products);
    if let Some(p) = &predicate {
        count = attome_security::bind_read_scope(count, p);
        rows = attome_security::bind_read_scope(rows, p);
    }
    let total = count
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let rows = rows
        .bind(page_size)
        .bind((page - 1) * page_size)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let items = rows
        .into_iter()
        .filter_map(|row| {
            let text = |k: &str| row.get(k).and_then(|v| v.as_str()).map(str::to_owned);
            let uuid = |k: &str| {
                row.get(k)
                    .and_then(|v| v.as_str())
                    .and_then(|s| Uuid::parse_str(s).ok())
            };
            Some(SalesProductPrice {
                product_id: uuid("product_id")?,
                name: text("name"),
                name_ar: text("name_ar"),
                sku: text("sku"),
                unit_ref: uuid("unit_ref"),
                list_price: text("list_price"),
                breaks: row
                    .get("breaks")
                    .cloned()
                    .and_then(|b| serde_json::from_value(b).ok())
                    .unwrap_or_default(),
            })
        })
        .collect();
    Ok(Json(PaginatedResponse::new(items, total, page, page_size)))
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(get_sales_price_list_products),
    components(schemas(SalesProductPrice, PriceBreak))
)]
pub(crate) struct ApiDocFragment;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_wildcards_are_escaped() {
        assert_eq!(like_pattern(" cable "), "%cable%");
        assert_eq!(like_pattern("50%_off"), "%50\\%\\_off%");
        assert_eq!(like_pattern("a\\b"), "%a\\\\b%");
    }

    #[test]
    fn products_are_named_by_their_ids() {
        let (a, b) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let found = |list: &str| products_in(Some(list)).unwrap();
        assert_eq!(found(&format!("{a}, {b},")), Some(vec![a, b]));
        assert_eq!(found(" "), None);
        assert_eq!(products_in(None).unwrap(), None);
        assert!(products_in(Some("cable")).is_err());
        let most = vec![a.to_string(); MOST_PRODUCTS];
        assert_eq!(found(&most.join(",")).unwrap().len(), MOST_PRODUCTS);
        assert!(products_in(Some(&format!("{},{b}", most.join(",")))).is_err());
    }
}
