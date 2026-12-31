//! The forecast (roadmap D11-T2) as people meet it: its amounts follow the
//! deals until somebody says otherwise, a sales manager sees and changes
//! those of their own unit and nobody else's, a target counts for the time
//! and the person or position it is for, and the dashboard counts a deal
//! once.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::{TestApp, TestUser, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

/// The nightly job runs alone; two at a time would both add a cell that is new.
static ALONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn work_out(app: &TestApp) {
    let _alone = ALONE.lock().await;
    attome_sales::forecast::run(app.db(), chrono::Utc::now())
        .await
        .expect("the forecast is worked out");
}

/// A unit with its manager, and somebody who sells for them.
struct Unit {
    id: Uuid,
    manager: TestUser,
    seller: TestUser,
    /// The manager's position and its name, and the seller's below it.
    lead: (Uuid, String),
    desk: Uuid,
}

async fn person(app: &TestApp, label: &str, role: &str, unit: Uuid) -> TestUser {
    let user = seed_user(app.db(), label).await;
    sqlx::query("UPDATE user_account SET organization_ref = $2 WHERE id = $1")
        .bind(user.id)
        .bind(unit)
        .execute(app.db())
        .await
        .unwrap();
    let granted = sqlx::query(
        "INSERT INTO user_account_mm_role (user_ref, role_ref) \
         SELECT $1, id FROM role WHERE name = $2 AND is_deleted = false",
    )
    .bind(user.id)
    .bind(role)
    .execute(app.db())
    .await
    .unwrap()
    .rows_affected();
    assert_eq!(granted, 1, "the packs ship the role {role}");
    user
}

async fn position(app: &TestApp, name: &str, above: Option<Uuid>, holder: Uuid) -> Uuid {
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO position (id, name, parent_position_ref) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(Uuid::now_v7())
    .bind(name)
    .bind(above)
    .fetch_one(app.db())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO user_account_mm_position (id, user_ref, position_ref) VALUES ($1, $2, $3)",
    )
    .bind(Uuid::now_v7())
    .bind(holder)
    .bind(id)
    .execute(app.db())
    .await
    .unwrap();
    id
}

async fn unit(app: &TestApp, name: &str) -> Unit {
    let tag = Uuid::now_v7().simple().to_string();
    let id: Uuid =
        sqlx::query_scalar("INSERT INTO organization (id, name) VALUES ($1, $2) RETURNING id")
            .bind(Uuid::now_v7())
            .bind(format!("{name} {tag}"))
            .fetch_one(app.db())
            .await
            .unwrap();
    let manager = person(app, "manager", "Sales Manager", id).await;
    let seller = person(app, "seller", "Sales Representative", id).await;
    let lead_name = format!("Lead {tag}");
    let lead = position(app, &lead_name, None, manager.id).await;
    let desk = position(app, &format!("Desk {tag}"), Some(lead), seller.id).await;
    Unit {
        id,
        manager,
        seller,
        lead: (lead, lead_name),
        desk,
    }
}

/// An open period, from and to in days from today.
async fn period(app: &TestApp, from: i32, to: i32) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO forecast_period (name, starts_on, ends_on, status) \
         VALUES ('A period', CURRENT_DATE + $1, CURRENT_DATE + $2, 'open') RETURNING id",
    )
    .bind(from)
    .bind(to)
    .fetch_one(app.db())
    .await
    .unwrap()
}

/// A forecast category of this test alone; its id and name.
async fn category(app: &TestApp) -> (Uuid, String) {
    let name = format!("Commit {}", Uuid::now_v7().simple());
    let id = sqlx::query_scalar(
        "INSERT INTO forecast_category (name, rank, counts_in_commit) \
         VALUES ($1, 1, true) RETURNING id",
    )
    .bind(&name)
    .fetch_one(app.db())
    .await
    .unwrap();
    (id, name)
}

const PERSON: i16 = 0;
const TEAM: i16 = 1;

/// A deal that closes today.
async fn deal(app: &TestApp, owner: Uuid, owner_type: i16, category: Uuid, amount: i64) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO opportunity (name, stage, amount, currency, close_date, owner_ref, \
                                  owner_type, forecast_category_ref) \
         VALUES ('A deal', 'qualify', $1, 'SAR', CURRENT_DATE, $2, $3, $4) RETURNING id",
    )
    .bind(amount)
    .bind(owner)
    .bind(owner_type)
    .bind(category)
    .fetch_one(app.db())
    .await
    .unwrap()
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
struct Cell {
    id: Uuid,
    /// What the deals come to.
    deals: Option<String>,
    /// What somebody said instead.
    said: Option<String>,
    target: Option<String>,
    unit: Option<Uuid>,
    version: i64,
}

async fn cell(app: &TestApp, period: Uuid, node: &str) -> Cell {
    sqlx::query_as(
        "SELECT id, trim_scale(pipeline_amount)::text AS deals, \
                trim_scale(adjusted_amount)::text AS said, trim_scale(quota)::text AS target, \
                organization_ref AS unit, row_version::bigint AS version \
           FROM forecast_cell WHERE period_ref = $1 AND node_key = $2",
    )
    .bind(period)
    .bind(node)
    .fetch_one(app.db())
    .await
    .unwrap_or_else(|e| panic!("the cell of {node}: {e}"))
}

/// What the forecast page sends for a change: the reason and the amount,
/// both or neither. `to` null gives the amount back to the deals.
async fn change(app: &TestApp, by: &TestUser, cell: &Cell, to: Value) -> Value {
    let deals: f64 = cell.deals.as_deref().unwrap_or("0").parse().unwrap();
    let request = json!({ "all_or_none": true, "operations": [
        { "ref": "change", "method": "create", "entity": "forecast_adjustment", "body": {
            "cell_ref": cell.id, "amount": if to.is_null() { json!(deals) } else { to.clone() },
            "previous_amount": deals, "reason": "Signed next week",
            "adjusted_at": chrono::Utc::now().to_rfc3339(), "adjusted_by": by.id,
        } },
        { "ref": "cell", "method": "update", "entity": "forecast_cell", "id": cell.id,
          "if_match": cell.version, "body": { "adjusted_amount": to } },
    ]});
    let (status, answer) = app
        .request_as(&by.cookie, Method::POST, "/api/v1/composite", Some(request))
        .await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    answer
}

async fn changes_kept(app: &TestApp, cell: &Cell) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM forecast_adjustment WHERE cell_ref = $1")
        .bind(cell.id)
        .fetch_one(app.db())
        .await
        .unwrap()
}

// regression: what a deal once came to stayed in the forecast as if somebody
// had typed it, and what happened to the deal later never showed.
#[test]
fn an_amount_follows_the_deals_until_somebody_changes_it() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "sales"]).await;
        let north = unit(&app, "North").await;
        let (commit, _) = category(&app).await;
        let quarter = period(&app, -20, 70).await;
        let seller = format!("user:{}", north.seller.id);
        let first = deal(&app, north.seller.id, PERSON, commit, 1000).await;
        deal(&app, north.seller.id, PERSON, commit, 500).await;
        work_out(&app).await;

        let fresh = cell(&app, quarter, &seller).await;
        assert_eq!(fresh.deals.as_deref(), Some("1500"));
        assert_eq!((fresh.said.as_deref(), fresh.unit), (None, Some(north.id)));
        // Up the positions, each in the unit of whoever holds it.
        for position in [north.desk, north.lead.0] {
            let above = cell(&app, quarter, &format!("position:{position}")).await;
            assert_eq!(above.deals.as_deref(), Some("1500"));
            assert_eq!(above.unit, Some(north.id));
        }

        // A count that changes nothing is in nobody's way who has the page open.
        work_out(&app).await;
        assert_eq!(cell(&app, quarter, &seller).await, fresh);

        sqlx::query("UPDATE opportunity SET amount = 2000 WHERE id = $1")
            .bind(first)
            .execute(app.db())
            .await
            .unwrap();
        work_out(&app).await;
        let grown = cell(&app, quarter, &seller).await;
        assert_eq!(
            grown,
            Cell {
                deals: Some("2500".into()),
                version: fresh.version + 1,
                ..fresh
            }
        );

        // Somebody says another amount: only what the deals come to moves on.
        let saved = change(&app, &north.manager, &grown, json!(2200)).await;
        assert_eq!(saved["results"][0]["status"], 201, "{saved}");
        assert_eq!(saved["results"][1]["status"], 200, "{saved}");
        sqlx::query("UPDATE opportunity SET is_active = false WHERE id = $1")
            .bind(first)
            .execute(app.db())
            .await
            .unwrap();
        work_out(&app).await;
        let said = cell(&app, quarter, &seller).await;
        assert_eq!(said.deals.as_deref(), Some("500"));
        assert_eq!(said.said.as_deref(), Some("2200"));

        // And gives it back to the deals; both changes are kept with their reason.
        let saved = change(&app, &north.manager, &said, Value::Null).await;
        assert_eq!(saved["results"][1]["status"], 200, "{saved}");
        assert_eq!(cell(&app, quarter, &seller).await.said, None);
        assert_eq!(changes_kept(&app, &said).await, 2);

        // Without any deal the amount is nothing, not what it last was.
        sqlx::query("UPDATE opportunity SET is_active = false WHERE owner_ref = $1")
            .bind(north.seller.id)
            .execute(app.db())
            .await
            .unwrap();
        work_out(&app).await;
        assert_eq!(
            cell(&app, quarter, &seller).await.deals.as_deref(),
            Some("0")
        );
    });
}

// regression: a cell carried no unit, so a sales manager saw an empty
// forecast, and a change of an amount was refused after it was typed.
// negative: another unit's manager, and somebody who only sells.
#[test]
fn a_manager_changes_the_forecast_of_their_own_unit() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "sales"]).await;
        let (north, south) = (unit(&app, "North").await, unit(&app, "South").await);
        let (commit, _) = category(&app).await;
        let quarter = period(&app, -15, 75).await;
        deal(&app, north.seller.id, PERSON, commit, 900).await;
        deal(&app, south.seller.id, PERSON, commit, 70).await;
        work_out(&app).await;

        let list = async |who: &TestUser| {
            let asked = json!({
                "entity": "forecast_cell", "page_size": 200,
                "filters": [{ "field": "period_ref", "op": "eq", "value": quarter }],
            });
            app.request_as(
                &who.cookie,
                Method::POST,
                "/api/v1/query/execute",
                Some(asked),
            )
            .await
        };
        let (status, page) = list(&north.manager).await;
        assert_eq!(status, StatusCode::OK, "{page}");
        let mut seen: Vec<&str> = page["data"]["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["node_key"].as_str().unwrap())
            .collect();
        seen.sort_unstable();
        let mut own = [
            format!("user:{}", north.seller.id),
            format!("position:{}", north.desk),
            format!("position:{}", north.lead.0),
        ];
        own.sort_unstable();
        assert_eq!(seen, own, "{page}");
        let (status, body) = list(&north.seller).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");

        let theirs = cell(&app, quarter, &format!("user:{}", north.seller.id)).await;
        for outsider in [&south.manager, &north.seller] {
            let refused = change(&app, outsider, &theirs, json!(1)).await;
            let status = refused["results"][1]["status"].as_i64().unwrap();
            assert!(status >= 400, "{refused}");
        }
        assert_eq!(
            cell(&app, quarter, &format!("user:{}", north.seller.id)).await,
            theirs
        );
        assert_eq!(changes_kept(&app, &theirs).await, 0, "a reason alone");
    });
}

async fn target(
    app: &TestApp,
    whose: (Option<Uuid>, Option<&str>),
    (from, to): (i32, i32),
    of: i64,
) {
    sqlx::query(
        "INSERT INTO sales_quota (user_ref, position_key, period_label, period_start, \
                                  period_end, measure, target) \
         VALUES ($1, $2, 'A target', CURRENT_DATE + $3, CURRENT_DATE + $4, 'revenue', $5)",
    )
    .bind(whose.0)
    .bind(whose.1)
    .bind(from)
    .bind(to)
    .bind(of)
    .execute(app.db())
    .await
    .unwrap();
}

// regression: the page compares the forecast with a target that nothing ever
// filled in, and a team's deals stood under a person who does not exist.
#[test]
fn a_target_counts_for_its_time_and_a_team_for_itself() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "sales"]).await;
        let north = unit(&app, "North").await;
        let (commit, _) = category(&app).await;
        let quarter = period(&app, -10, 80).await;
        let team: Uuid = sqlx::query_scalar("INSERT INTO team (name) VALUES ($1) RETURNING id")
            .bind(format!("Team {}", Uuid::now_v7().simple()))
            .fetch_one(app.db())
            .await
            .unwrap();
        deal(&app, north.seller.id, PERSON, commit, 900).await;
        deal(&app, team, TEAM, commit, 40).await;

        let seller = (Some(north.seller.id), None);
        target(&app, seller, (-10, 80), 700).await;
        target(&app, seller, (-10, 20), 300).await;
        // A whole year's is not one of the quarter.
        target(&app, seller, (-100, 260), 9000).await;
        let (lead, name) = &north.lead;
        target(&app, (None, Some(&name.to_uppercase())), (-10, 80), 2000).await;
        target(&app, (None, Some(&lead.to_string())), (-10, 80), 50).await;
        work_out(&app).await;

        let of = async |node: String| cell(&app, quarter, &node).await;
        let person = of(format!("user:{}", north.seller.id)).await;
        assert_eq!(person.target.as_deref(), Some("1000"));
        let top = of(format!("position:{lead}")).await;
        assert_eq!(top.target.as_deref(), Some("2050"));
        // The team's deals are its own, and nobody's position has them.
        assert_eq!(top.deals.as_deref(), Some("900"));
        let team = of(format!("team:{team}")).await;
        assert_eq!((team.deals.as_deref(), team.target), (Some("40"), None));
    });
}

// regression: a deal counted again for every position above its owner, and
// once more in every open period.
#[test]
fn the_forecast_by_category_counts_a_deal_once() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "sales"]).await;
        let north = unit(&app, "North").await;
        let (commit, name) = category(&app).await;
        // Of the periods that today is in, the one that began last is shown.
        period(&app, -25, 65).await;
        period(&app, 0, 1).await;
        deal(&app, north.seller.id, PERSON, commit, 1200).await;
        work_out(&app).await;

        let query: Uuid = sqlx::query_scalar(
            "SELECT id FROM sql_query WHERE name = 'Sales: Forecast by Category'",
        )
        .fetch_one(app.db())
        .await
        .unwrap();
        let (status, page) = app
            .request(
                Method::POST,
                "/api/v1/query/execute",
                Some(json!({ "query_id": query, "page_size": 200 })),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{page}");
        let ours: Vec<String> = page["data"]["records"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|row| row["category"] == json!(name))
            .map(|row| row["forecast"].to_string().trim_matches('"').to_owned())
            .collect();
        assert_eq!(ours.len(), 1, "{page}");
        assert_eq!(ours[0].parse::<f64>().unwrap().to_string(), "1200");
    });
}
