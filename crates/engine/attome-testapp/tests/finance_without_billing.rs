//! The finance pack keeps invoices on its own. What the billing pack adds to
//! them (lines, the totals that follow them, what an issued invoice fixes)
//! stays out of the way where that pack is not installed.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_billing::invoice_lines::Invoice;
use attome_records::document_totals::LinedDocument;
use attome_records::entity_crud::{create_record_for, delete_record_for, update_record_for};
use attome_records::entity_mutation::{DeleteKind, DeleteOrigin};
use attome_testapp::TestApp;
use serde_json::json;

// feature: F4
// regression: without the billing pack an invoice could not be deleted, and
// its totals failed after every change of its day: the server looked for
// columns that only that pack has.
#[test]
fn an_invoice_changes_and_goes_without_the_billing_pack() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "finance"]).await;
        let (state, user) = (&app.state, app.admin.id);
        let ctx = attome_security::resolve_uncached(app.db(), user)
            .await
            .expect("the administrator's rights");
        let body = json!({ "invoice_number": "F-1", "status": "draft", "amount": 500 });
        let (invoice, _) = create_record_for(state, &ctx, user, "invoice", body)
            .await
            .expect("an invoice");
        let version: i64 = sqlx::query_scalar("SELECT row_version FROM invoice WHERE id = $1")
            .bind(invoice)
            .fetch_one(app.db())
            .await
            .expect("its version");
        let moved = json!({ "issued_date": "2026-12-01" });
        update_record_for(state, &ctx, user, "invoice", invoice, version, moved)
            .await
            .expect("another day");
        Invoice
            .decided(state, invoice, &["issued_date"], Some(user))
            .await
            .expect("there are no lines to add up");
        let amount: String =
            sqlx::query_scalar("SELECT trim_scale(amount)::text FROM invoice WHERE id = $1")
                .bind(invoice)
                .fetch_one(app.db())
                .await
                .expect("its amount");
        assert_eq!(amount, "500");

        let origin = DeleteOrigin::new(DeleteKind::Request);
        delete_record_for(state, &ctx, user, "invoice", invoice, None, &origin)
            .await
            .expect("it goes to the recycle bin");
    });
}
