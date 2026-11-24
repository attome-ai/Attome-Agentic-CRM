//! AG5-T2, AG6-T1: the privacy pack's transfer rules decide a record of
//! processing's save. A transfer abroad under the Saudi PDPL names how it is
//! allowed; under the UAE's law only adequacy or an Article 23 case does;
//! under Egypt's law it records its PDPC licence. An activity that stays in
//! the country needs none of it. A PDPL legitimate interest is assessed
//! first. The rules read the record's `cross_border`
//! flag (shown as Transferred Abroad).

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

/// Saves one processing activity with `fields`; the status and body.
async fn save(app: &TestApp, fields: Value) -> (StatusCode, Value) {
    let mut body = json!({ "name": "Payroll", "purpose": "Pay staff", "lawful_basis": "contract" });
    for (key, value) in fields.as_object().unwrap() {
        body[key] = value.clone();
    }
    app.request(Method::POST, "/api/v1/processing_activity", Some(body))
        .await
}

async fn refused(app: &TestApp, fields: Value) {
    let (status, body) = save(app, fields.clone()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{fields}: {body}");
    assert_eq!(body["error"], "rule_violation", "{fields}: {body}");
}

async fn saved(app: &TestApp, fields: Value) {
    let (status, body) = save(app, fields.clone()).await;
    assert_eq!(status, StatusCode::CREATED, "{fields}: {body}");
}

// feature: AG5, AG6
// negative: POST /api/v1/processing_activity
#[test]
fn transfers_abroad_follow_each_laws_rule() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["privacy"]).await;

        // Saudi Arabia: a transfer abroad names its mechanism; a safeguard
        // also needs its risk assessment.
        refused(
            &app,
            json!({ "jurisdiction": "pdpl", "cross_border": true }),
        )
        .await;
        refused(
            &app,
            json!({ "jurisdiction": "pdpl", "cross_border": true,
                    "transfer_mechanism": "standard_contractual_clauses" }),
        )
        .await;
        saved(
            &app,
            json!({ "jurisdiction": "pdpl", "cross_border": true,
                    "transfer_mechanism": "standard_contractual_clauses",
                    "transfer_risk_assessed_on": "2026-11-01T00:00:00Z" }),
        )
        .await;
        saved(
            &app,
            json!({ "jurisdiction": "pdpl", "cross_border": true, "transfer_mechanism": "adequacy" }),
        )
        .await;
        saved(
            &app,
            json!({ "jurisdiction": "pdpl", "cross_border": false }),
        )
        .await;

        // A PDPL legitimate interest is assessed before it is relied on.
        refused(
            &app,
            json!({ "jurisdiction": "pdpl", "lawful_basis": "legitimate_interest" }),
        )
        .await;
        saved(
            &app,
            json!({ "jurisdiction": "pdpl", "lawful_basis": "legitimate_interest",
                    "legitimate_interest_assessed": true }),
        )
        .await;

        // The UAE: a mechanism, and one of the UAE's own.
        refused(
            &app,
            json!({ "jurisdiction": "uae_pdpl", "cross_border": true }),
        )
        .await;
        refused(
            &app,
            json!({ "jurisdiction": "uae_pdpl", "cross_border": true,
                    "transfer_mechanism": "binding_common_rules" }),
        )
        .await;
        saved(
            &app,
            json!({ "jurisdiction": "uae_pdpl", "cross_border": true,
                    "transfer_mechanism": "express_consent" }),
        )
        .await;

        // Egypt: a transfer abroad records its PDPC licence.
        refused(
            &app,
            json!({ "jurisdiction": "egypt_pdpl", "cross_border": true,
                    "transfer_mechanism": "pdpc_licence" }),
        )
        .await;
        saved(
            &app,
            json!({ "jurisdiction": "egypt_pdpl", "cross_border": true,
                    "transfer_mechanism": "pdpc_licence", "transfer_licence_ref": "PDPC-2026-0042" }),
        )
        .await;
    });
}
