//! The marketing engine (roadmap E6-T1).
//!
//! Marketing: campaigns, email, segments, journeys, forms and pages (E1-E31). The records are
//! metadata from the matching pack; this crate holds the engine code that acts on them as later
//! tasks add it. Gated on the `marketing` module.

pub mod ab_test;
pub mod abm;
pub mod address_check;
pub mod alerts;
pub mod attribution;
/// E15-T1: touchpoints and stored attribution credit for won opportunities.
pub mod attribution_store;
pub mod blocklist;
/// E1-T3: campaign members from a marketing list, and members by status.
pub mod campaign;
pub mod deliverability;
/// E6-T7: DMARC aggregate reports.
pub mod dmarc;
/// E25-T1: dynamic blocks chosen per recipient.
pub mod dynamic_blocks;
/// E4-T1: A/B tests of email campaigns, with their own open and click counts.
pub mod email_ab;
/// E16-T1: SMS campaigns with consent, an estimate and quiet hours.
/// E3-T1: email campaigns on the bulk stream, with one-click unsubscribe.
pub mod email_campaign;
/// E2-T2: email designs to email-safe HTML and plain text.
pub mod email_render;
pub mod events;
/// E10-T1: marketing forms and their public submission.
pub mod forms;
pub mod handoff_sla;
/// E24-T1: identity links and their deterministic rules.
pub mod identity;
pub mod journey;
pub mod landing;
pub mod list_routes;
pub mod loyalty;
pub mod model;
/// E9-T5: hand-off to sales when a nurtured person's score reaches the programme's threshold.
pub mod nurture_handoff;
/// E9-T8: hand-off accept and return, nurture history and programme statistics over HTTP.
pub mod nurture_routes;
/// E9-T3: the nurture step and the drip that sends each track on its cadence.
pub mod nurture_run;
pub mod nurture_tracks;
pub mod precheck;
/// E23-T2: profile events in batches, and a contact's traits rolled up from them.
pub mod profile;
/// E23-T1: profile events and their retention.
pub mod profile_events;
pub mod referral;
pub mod reputation;
pub mod segment;
/// E7-T8: whose access a segment refresh runs with; the wide-access grant.
pub mod segment_access;
pub mod segment_housekeeping;
pub mod segment_insight;
/// E7-T6: live segments re-checked from the change feed.
pub mod segment_live;
pub mod send_time;
pub mod sms_campaign;
pub mod social_publish;
/// E7-T5: static list members by hand, view, form, flow and import.
pub mod static_list;
/// E6-T9: the nightly sunset policy.
pub mod sunset;
pub mod tracking;
/// E14-T4: the website tracking script.
pub mod tracking_script;
pub mod webinar_sync;

/// Whether the marketing pack's `table` is here: the module can be on without
/// the pack, and a scheduled job then has nothing to do.
pub(crate) async fn table_installed(
    state: &attome_core::EngineState,
    table: &str,
) -> Result<bool, attome_types::AppError> {
    sqlx::query_scalar("SELECT to_regclass($1) IS NOT NULL")
        .bind(table)
        .fetch_one(&state.base.db)
        .await
        .map_err(attome_types::AppError::internal)
}

pub use model::MarketingModel;

/// This crate's advisory-lock namespace (`"attome-marketing/…"` keys), registered in
/// `crates/apps/attome/tests/advisory_lock_namespaces.rs`.
pub const ADVISORY_LOCK_NAMESPACE: i32 = 34;

/// This crate's slice of the workspace OpenAPI document, merged in by
/// `attome::openapi::document()`.
pub fn openapi() -> utoipa::openapi::OpenApi {
    let mut doc = <segment_insight::ApiDocFragment as utoipa::OpenApi>::openapi();
    doc.merge(<events::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<sms_campaign::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<email_campaign::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<deliverability::routes::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<static_list::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<list_routes::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<nurture_routes::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<journey::routes::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<campaign::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<profile::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<identity::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<attribution_store::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<forms::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<dynamic_blocks::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<tracking_script::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<tracking::collect::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<tracking::alerts::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<tracking::report::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc.merge(<landing::ApiDocFragment as utoipa::OpenApi>::openapi());
    doc
}
