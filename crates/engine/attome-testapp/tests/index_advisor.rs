//! AA3-T1: the index advisor reads the booted platform's views. A view
//! stores its entity's id in `entity_logical_name`, so the advisor joins the
//! entity to get its name; reading that column as text failed every nightly
//! trigram sweep ("mismatched types ... UUID"), seen in the AK1-T1
//! time-to-CRM run.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    reason = "test code: a failed step should panic with its message"
)]

use attome_testapp::TestApp;

// feature: AA3
#[test]
fn the_advisor_reads_the_platform_views() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let views: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM view WHERE is_active IS NOT FALSE")
                .fetch_one(app.db())
                .await
                .expect("count views");
        assert!(views > 0, "the booted platform has views to read");
        let advice = attome_metadata::provision::index_advisor::advise(app.db())
            .await
            .expect("the advisor reads the views");
        for (entity, field) in &advice {
            assert!(
                !uuid_like(entity),
                "advice names an entity, not an id: {entity}.{field}"
            );
        }
    });
}

fn uuid_like(text: &str) -> bool {
    text.len() == 36 && text.chars().filter(|c| *c == '-').count() == 4
}
