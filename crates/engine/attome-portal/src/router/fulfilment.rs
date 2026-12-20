//! F6-T15: where is my order.
//!
//! `GET /{keyword}/api/v1/fulfilment/orders/{order_id}` answers a signed-in
//! portal user an order's lines with their status, shipments and tracking
//! numbers (`attome_fulfilment::customer_updates::portal_order`), only for
//! an order of their own account: the account comes from the portal user's
//! contact, never from the request. 404 while the fulfilment module or the
//! setting `fulfilment.portal` is off, for a user with no account, and for
//! any other account's order alike, so the route reveals nothing.

use attome_core::EngineState;
use attome_fulfilment::order_view::OrderFulfilment;
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::get,
};
use uuid::Uuid;

use super::{authenticate, portal_for};

/// Where is my order
///
/// F6-T15: one of the signed-in person's own account's orders, line by line, with the shipments
/// and tracking numbers carrying each line.
#[utoipa::path(
    get,
    path = "/{keyword}/api/v1/fulfilment/orders/{order_id}",
    operation_id = "portal_fulfilment_order",
    tag = "fulfilment",
    params(
        ("keyword" = String, Path, description = "The portal"),
        ("order_id" = Uuid, Path, description = "The sales order"),
    ),
    responses(
        (status = 200, description = "The order's lines and shipments", body = OrderFulfilment),
        (status = 401, description = "Not signed in to the portal", body = ErrorResponse),
        (status = 404, description = "No such order of the person's account, or the route is off", body = ErrorResponse),
    ),
)]
async fn portal_order(
    State(state): State<EngineState>,
    Path((keyword, order_id)): Path<(String, Uuid)>,
    headers: HeaderMap,
) -> Result<Json<OrderFulfilment>, AppError> {
    crate::customer_tasks::fulfilment_on(&state)?;
    let portal = portal_for(&state, &keyword).await?;
    let principal = authenticate(&state, &portal, &headers, false).await?;
    crate::customer_tasks::order(&state, &principal, order_id)
        .await
        .map(Json)
}

pub(super) fn routes() -> Router<EngineState> {
    Router::new().route(
        "/{keyword}/api/v1/fulfilment/orders/{order_id}",
        get(portal_order),
    )
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(portal_order), components(schemas(OrderFulfilment)))]
pub(super) struct FulfilmentApiDoc;
