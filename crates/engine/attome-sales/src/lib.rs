//! The sales engine (roadmap D6-T1): the Rust behind the sales pack
//! (`packs/sales`), for what metadata alone cannot express. The sales
//! records themselves (opportunities, quotes, products, price lists) are
//! metadata from the pack; this crate holds the engines that act on them as
//! later sales tasks add them (D21 call lists and dialer, D6 quote lines and
//! schedules, D23-D25 forecasting and territories). Gated on the `sales`
//! module.

/// F8-T9: abandoned carts handed to marketing journeys.
pub mod abandoned_cart;
pub mod attainment;
/// D20-T2: public booking links.
pub mod booking;
/// D25-T7: buyer feedback after a close.
pub mod buyer_feedback;
pub mod catalogue;
/// F7-T1: the portal shop: catalogue visibility, cart, checkout to an order.
pub mod commerce;
pub mod competitor_drafts;
pub mod competitor_mentions;
pub mod competitor_routes;
pub mod competitors;
pub mod cpq;
pub mod cpq_pricing;
pub mod deal_risk;
pub mod dialer;
pub mod discount_policy;
pub mod enrichment;
pub mod flags;
pub mod forecast;
/// F8-T7: checkout without an account, proved by a code to the phone.
pub mod guest_checkout;
/// D3-T2: converting a lead into an account, a contact and an opportunity, and undoing it.
pub mod lead_convert;
pub mod leavers;
/// What a line of a quote or an order costs, worked out as it is saved.
pub mod line_prices;
/// A draft quote's or order's totals follow its lines.
pub mod line_totals;
pub mod model;
/// D6-T10: all lines of a deal, saved at once.
pub mod opportunity_line_set;
pub mod opportunity_lines;
/// D10-T2: orders from accepted quotes and won deals, and their confirmation.
pub mod order;
pub mod orgchart;
pub mod owner_change;
/// D26-T2: the plays that apply to a deal.
pub mod plays;
pub mod price_resolution;
pub mod pricing;
/// F8-T6: promotions and coupons in the shop's pricing order.
pub mod promotion;
pub mod quote;
/// D9-T3: quote acceptance by guest link.
pub mod quote_accept;
/// F2-T1: quote submission under the discount policy.
pub mod quote_submit;
pub mod quote_sync;
/// F8-T8: verified-buyer product reviews, behind a person.
pub mod review;
/// F8-T8: risky orders, held for a person.
pub mod risk;
pub mod schedules;
pub mod scoring;
pub mod scoring_run;
/// F8-T7 (part): shipping options for a cart and an address.
pub mod shipping;
/// F8-T5: one shop connection's sync as a background job.
pub mod shop_run;
/// F8-T2: shop orders, customers and products written once per source id.
pub mod shop_sync;
pub mod split_store;
pub mod splits;
pub mod team;
pub mod team_defaults;
/// D13-T3: territory realignment.
pub mod territory;
pub mod undo;
pub mod win_loss;

pub use model::SalesModel;

/// This crate's advisory-lock namespace (`"attome-sales/…"` keys), registered
/// in `crates/apps/attome/tests/advisory_lock_namespaces.rs`.
pub const ADVISORY_LOCK_NAMESPACE: i32 = 32;

/// This crate's slice of the workspace OpenAPI document, merged in by
/// `attome::openapi::document()`.
pub fn openapi() -> utoipa::openapi::OpenApi {
    let mut doc = <dialer::claim::ApiDocFragment as utoipa::OpenApi>::openapi();
    doc.merge(<split_store::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<team::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<team_defaults::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<owner_change::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<opportunity_lines::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<opportunity_line_set::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<catalogue::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<schedules::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<quote_sync::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<quote::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<line_prices::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<quote_submit::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<order::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<undo::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<lead_convert::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<dialer::outcome::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<dialer::skip::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<dialer::build::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<dialer::telephony::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<territory::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<competitor_routes::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<buyer_feedback::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<plays::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<cpq::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<orgchart::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc
}
