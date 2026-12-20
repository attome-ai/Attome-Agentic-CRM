//! A pack installs through the changeset ledger, and installing it again
//! changes nothing (the core CRM at first start, `attome init --pack crm`).

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;

/// Applies every changeset of `packs/<pack>` twice, as a repeated install
/// would, then checks each of `entities` is registered and the pack is in
/// the ledger.
async fn installs_once(app: &TestApp, pack: &str, entities: &[&str]) {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../packs")
        .join(pack)
        .join("changesets");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .flatten()
        .map(|e| e.path())
        .collect();
    files.sort();
    for _ in 0..2 {
        for file in &files {
            let value: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(file).expect("read"))
                    .expect("pack changeset JSON");
            attome_api::changeset::boot::apply_pack_document(&app.state, &value)
                .await
                .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
        }
    }
    for entity in entities {
        let registered: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM entity_info WHERE logicalname = $1 AND is_active IS NOT FALSE)",
        )
        .bind(entity)
        .fetch_one(app.db())
        .await
        .expect("read entity_info");
        assert!(registered, "{entity} is installed by the {pack} pack");
    }
    let applied: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM changeset_apply WHERE scope = $1 AND status IN ('succeeded', 'adopted')",
    )
    .bind(pack)
    .fetch_one(app.db())
    .await
    .expect("count ledger rows");
    assert!(applied >= 1, "the {pack} pack is in the ledger");
}

#[test]
fn the_crm_pack_installs_once() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(
            &app,
            "crm",
            &[
                "account",
                "contact",
                "lead",
                "opportunity",
                "contact_account_role",
                "account_team_member",
                "customer_address",
            ],
        )
        .await;
        let sensitive: Vec<String> = sqlx::query_scalar(
            "SELECT a.logicalname FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref WHERE e.logicalname = 'contact' AND a.is_sensitive ORDER BY a.logicalname",
        )
        .fetch_all(app.db())
        .await
        .expect("read contact fields");
        for field in ["birth_date", "iqama_no", "national_id"] {
            assert!(
                sensitive.iter().any(|f| f == field),
                "contact.{field} is sensitive"
            );
        }
    });
}

/// D5-T1, D8-T1: the sales pack, on top of the crm pack, adds pipelines with
/// stages as records (seeded for every pipeline), contact roles on deals and
/// the catalogue and pricing entities.
#[test]
fn the_sales_pack_installs_once_on_the_crm_pack() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(&app, "crm", &["opportunity"]).await;
        installs_once(
            &app,
            "sales",
            &[
                "product",
                "price_list",
                "opportunity_stage",
                "opportunity_contact_role",
                "unit_group",
                "unit",
                "product_family",
                "price_break",
                "account_price",
                "related_product",
            ],
        )
        .await;
        let stages: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM opportunity_stage WHERE is_active = true AND pipeline = 'new_business'",
        )
        .fetch_one(app.db())
        .await
        .expect("count stages");
        assert_eq!(stages, 6, "every pipeline has its six default stages, once");
    });
}

/// The MENA base library (A1-T12): party, person with the four-part Arabic
/// name and national identifiers, organisation, Saudi national address,
/// work item and agreement.
#[test]
fn the_library_core_pack_installs_once() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(
            &app,
            "library-core",
            &[
                "party",
                "person",
                "organisation",
                "address",
                "work_item",
                "agreement",
            ],
        )
        .await;
        // AJ5-T1: the National Address check fills these.
        let coordinates: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref              WHERE e.logicalname = 'address' AND a.logicalname IN ('region', 'latitude', 'longitude')",
        )
        .fetch_one(app.db())
        .await
        .expect("read address fields");
        assert_eq!(
            coordinates, 3,
            "the address carries its region and coordinates"
        );
        let sensitive: Vec<String> = sqlx::query_scalar(
            "SELECT a.logicalname FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
             WHERE e.logicalname = 'person' AND a.is_sensitive ORDER BY a.logicalname",
        )
        .fetch_all(app.db())
        .await
        .expect("read person fields");
        for id in ["emirates_id", "iqama_number", "national_id"] {
            assert!(
                sensitive.iter().any(|f| f == id),
                "person.{id} is sensitive"
            );
        }
    });
}

/// E1-T1, E7-T1, E9-T1: the marketing pack, on top of the crm pack, adds
/// campaigns, lists, events and nurture programmes, and a lifecycle stage on
/// leads.
#[test]
fn the_marketing_pack_installs_once_on_the_crm_pack() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(&app, "crm", &["lead", "contact"]).await;
        // Nurture journeys are workflow definitions; the server applies the
        // workflow platform definition at boot, this test app does not.
        attome_api::changeset::boot::apply_platform_definition(&app.state, "attome-workflow")
            .await
            .expect("workflow platform definition");
        // Social posts (changeset 0009) name the integration engine's systems.
        attome_api::changeset::boot::apply_platform_definition(&app.state, "attome-integration")
            .await
            .expect("integration platform definition");
        installs_once(
            &app,
            "marketing",
            &[
                "campaign",
                "marketing_list",
                "marketing_nurture_program",
                "marketing_nurture_track",
                "marketing_nurture_content",
                "marketing_tracked_site",
                "marketing_visit_summary",
                "marketing_watched_page",
            ],
        )
        .await;
        let lead_fields: Vec<String> = sqlx::query_scalar(
            "SELECT a.logicalname FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
             WHERE e.logicalname = 'lead' ORDER BY a.logicalname",
        )
        .fetch_all(app.db())
        .await
        .expect("read lead fields");
        for field in ["campaign_ref", "lifecycle_stage", "wake_up_on"] {
            assert!(lead_fields.iter().any(|f| f == field), "lead.{field}");
        }
    });
}

/// F10-T13: the commission pack's pay roles; every amount is sensitive and
/// readable only through the Commission Amounts profile.
#[test]
fn the_commission_pack_installs_once_with_masked_amounts() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(&app, "crm", &["account"]).await;
        installs_once(
            &app,
            "commission",
            &["comp_plan", "comp_statement_line", "comp_payout"],
        )
        .await;
        let open: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
             WHERE e.logicalname IN ('comp_credit', 'comp_statement_line', 'comp_payout') \
               AND a.logicalname = 'amount' AND NOT a.is_sensitive",
        )
        .fetch_one(app.db())
        .await
        .expect("read amount fields");
        assert_eq!(open, 0, "pay amounts are sensitive");
        let roles: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM role WHERE name IN \
             ('Commission Seller', 'Commission Manager', 'Sales Ops', 'Commission Finance')",
        )
        .fetch_one(app.db())
        .await
        .expect("count roles");
        assert_eq!(roles, 4, "the four pay roles, once");
    });
}

/// D21-T10: the calling metric queries run against the installed dialer
/// entities.
#[test]
fn the_calling_metric_queries_run() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(&app, "crm", &["lead"]).await;
        installs_once(&app, "sales", &["call_attempt", "call_list_member"]).await;
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packs/sales/changesets/0013-sales-calling-metrics.json");
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&file).expect("read")).expect("json");
        let mut ran = 0;
        for op in doc["operations"].as_array().expect("operations") {
            if op["op"] != "upsert_query" {
                continue;
            }
            let sql = op["args"]["definition"]["sql"].as_str().expect("sql");
            sqlx::query(sql)
                .fetch_all(app.db())
                .await
                .unwrap_or_else(|e| panic!("{sql}: {e}"));
            ran += 1;
        }
        assert_eq!(ran, 5, "the five calling metric queries");
    });
}

/// I8-T1, H6-T1: the asset-management pack on the crm pack, with the
/// software end-of-support dataset seeded once.
#[test]
fn the_asset_management_pack_installs_once_with_its_software_dataset() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(&app, "crm", &["account", "contact"]).await;
        installs_once(
            &app,
            "asset-management",
            &[
                "asset",
                "asset_type",
                "software_product",
                "software_licence",
            ],
        )
        .await;
        let seeded: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM software_product \
             WHERE is_active IS NOT FALSE AND lifecycle_source = 'endoflife_date'",
        )
        .fetch_one(app.db())
        .await
        .expect("count software");
        assert_eq!(seeded, 42, "the end-of-support dataset, once");

        // H6-T2: the licence position queries run against the installed pack.
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(
            "../../../packs/asset-management/changesets/0004-asset-management-licence-compliance.json",
        );
        let doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&file).expect("read")).expect("json");
        for op in doc["operations"].as_array().expect("operations") {
            let sql = op["args"]["definition"]["sql"].as_str().expect("sql");
            sqlx::query(sql)
                .fetch_all(app.db())
                .await
                .unwrap_or_else(|e| panic!("{sql}: {e}"));
        }
    });
}

// AG5-T1: the grc pack's NCA ECC-2:2024 set lands once: one regulation, its
// 108 main controls as requirements keyed by regulation and clause, the
// sub-controls inside their control's text.
#[test]
fn the_grc_pack_installs_the_nca_ecc_once() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        installs_once(&app, "grc", &["grc_regulation", "grc_requirement"]).await;
        let (regulations, requirements, clauses): (i64, i64, i64) = sqlx::query_as(
            "SELECT COUNT(DISTINCT g.id), COUNT(q.id), COUNT(DISTINCT q.clause) \
               FROM grc_regulation g JOIN grc_requirement q ON q.regulation_id = g.id \
              WHERE g.name = 'Essential Cybersecurity Controls' AND g.version = 'ECC-2:2024' \
                AND g.is_active IS NOT FALSE AND q.is_active IS NOT FALSE",
        )
        .fetch_one(app.db())
        .await
        .expect("count the ECC rows");
        assert_eq!((regulations, requirements, clauses), (1, 108, 108));
        let mfa: String = sqlx::query_scalar(
            "SELECT q.requirement_text FROM grc_requirement q \
               JOIN grc_regulation g ON g.id = q.regulation_id \
              WHERE g.version = 'ECC-2:2024' AND q.clause = '2-2-3'",
        )
        .fetch_one(app.db())
        .await
        .expect("read 2-2-3");
        assert!(
            mfa.contains("\n2.2.3.2 Multi-factor authentication"),
            "{mfa}"
        );

        // AG5-T1, `0003`: Attome's own ten controls, linked once each to the
        // ECC requirements they help meet, with what the platform covers.
        let (controls, links): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM grc_control \
                      WHERE name LIKE 'Attome: %' AND is_active IS NOT FALSE), \
                    (SELECT COUNT(*) FROM grc_control_requirement l \
                       JOIN grc_control c ON c.id = l.control_id \
                      WHERE c.name LIKE 'Attome: %' AND l.is_active IS NOT FALSE)",
        )
        .fetch_one(app.db())
        .await
        .expect("count the platform controls");
        assert_eq!((controls, links), (10, 22));
        let (source, note): (String, String) = sqlx::query_as(
            "SELECT c.evidence_source, l.notes FROM grc_control_requirement l \
               JOIN grc_control c ON c.id = l.control_id \
               JOIN grc_requirement q ON q.id = l.requirement_id \
              WHERE c.name = 'Attome: administrators sign in with a second factor' \
                AND q.clause = '2-2-3'",
        )
        .fetch_one(app.db())
        .await
        .expect("read the MFA link");
        assert_eq!(source, "collector:mfa_policy");
        assert!(note.contains("2.2.3.2"), "{note}");
    });
}
