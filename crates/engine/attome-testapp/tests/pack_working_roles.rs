//! The packs' ready-made roles can do the job they are named for, and no
//! more: a sales representative keeps a deal from account to quote, takes a
//! line off a draft again and sees nobody else's, a service agent opens
//! tickets, a field technician works only the jobs assigned to them. Also the packs' own checks on what those
//! people type: a quote that expires before it starts, a contract that ends
//! before it starts, a deal amount below zero, an invoice number used twice.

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

const PACKS: [&str; 8] = [
    "crm",
    "vendor-supplier",
    "finance",
    "sales",
    "contract-management",
    "asset-management",
    "customer-service",
    "billing",
];

async fn holder(app: &TestApp, label: &str, role: &str) -> TestUser {
    let user = seed_user(app.db(), label).await;
    let granted = sqlx::query(
        "INSERT INTO user_account_mm_role (user_ref, role_ref) \
         SELECT $1, id FROM role WHERE name = $2 AND is_deleted = false",
    )
    .bind(user.id)
    .bind(role)
    .execute(app.db())
    .await
    .expect("grant the role")
    .rows_affected();
    assert_eq!(granted, 1, "the packs ship the role {role}");
    user
}

async fn create(app: &TestApp, user: &TestUser, entity: &str, body: Value) -> (StatusCode, Value) {
    app.request_as(
        &user.cookie,
        Method::POST,
        &format!("/api/v1/{entity}"),
        Some(body),
    )
    .await
}

/// Creates a record that must be accepted; its id.
async fn made(app: &TestApp, user: &TestUser, entity: &str, body: Value) -> Uuid {
    let (status, answer) = create(app, user, entity, body).await;
    assert_eq!(status, StatusCode::CREATED, "{entity}: {answer}");
    answer["id"].as_str().expect("an id").parse().expect("uuid")
}

async fn read(app: &TestApp, user: &TestUser, entity: &str, id: Uuid) -> StatusCode {
    app.request_as(
        &user.cookie,
        Method::GET,
        &format!("/api/v1/{entity}/{id}"),
        None,
    )
    .await
    .0
}

async fn delete(app: &TestApp, user: &TestUser, entity: &str, id: Uuid) -> (StatusCode, Value) {
    app.request_as(
        &user.cookie,
        Method::DELETE,
        &format!("/api/v1/{entity}/{id}"),
        None,
    )
    .await
}

fn is_hidden(status: StatusCode) -> bool {
    matches!(status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN)
}

#[test]
fn a_sales_representative_works_their_own_deal() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "sales"]).await;
        let rep = holder(&app, "rep", "Sales Representative").await;
        let other = holder(&app, "other-rep", "Sales Representative").await;

        let account = made(&app, &rep, "account", json!({ "name": "Najd Trading" })).await;
        let deal = made(
            &app,
            &rep,
            "opportunity",
            json!({ "name": "Rollout", "account_ref": account, "amount": 5000 }),
        )
        .await;
        let quote = json!({
            "name": "Q1", "currency": "SAR", "account_ref": account, "opportunity_ref": deal,
        });
        let quote = made(&app, &rep, "quote", quote).await;
        assert_eq!(read(&app, &rep, "quote", quote).await, StatusCode::OK);

        // Another representative, in no team with them, reaches none of it.
        for (entity, id) in [
            ("account", account),
            ("opportunity", deal),
            ("quote", quote),
        ] {
            let status = read(&app, &other, entity, id).await;
            assert!(is_hidden(status), "{entity}: {status}");
        }

        // They take a line off their own draft; nobody else's.
        let product: Uuid = sqlx::query_scalar(
            "INSERT INTO product (name, sku) VALUES ('Licence', $1) RETURNING id",
        )
        .bind(Uuid::now_v7().simple().to_string())
        .fetch_one(app.db())
        .await
        .expect("a product");
        let line = json!({
            "quote_ref": quote, "product_ref": product, "quantity": 1, "unit_price": 10,
        });
        let line = made(&app, &rep, "quote_line", line).await;
        let (status, body) = delete(&app, &other, "quote_line", line).await;
        assert!(is_hidden(status), "another's line: {status} {body}");
        let (status, body) = delete(&app, &rep, "quote_line", line).await;
        assert!(status.is_success(), "their own line: {status} {body}");
        assert!(is_hidden(read(&app, &rep, "quote_line", line).await));
        // A representative deletes nothing else.
        for (entity, id) in [("account", account), ("quote", quote)] {
            let (status, body) = delete(&app, &rep, entity, id).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{entity}: {body}");
        }
    });
}

#[test]
fn whoever_may_change_a_line_may_take_it_off() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "sales"]).await;
        let narrower: Vec<(String, String)> = sqlx::query_as(
            "SELECT r.name, e.logicalname FROM role r \
               CROSS JOIN entity_info e \
               LEFT JOIN role_mm_entity_access a \
                 ON a.role_ref = r.id AND a.entity_ref = e.id AND a.is_deleted = false \
              WHERE r.name IN ('Sales Representative', 'Sales Manager') AND r.is_deleted = false \
                AND e.logicalname IN ('quote_line', 'order_line') \
                AND ((a.delete_access_level, a.delete_owner_visible) \
                       IS DISTINCT FROM (a.write_access_level, a.write_owner_visible) \
                     OR a.id IS NULL \
                     OR NOT EXISTS (SELECT 1 FROM role_mm_privilege rp \
                                      JOIN privilege p ON p.id = rp.privilege_ref \
                                     WHERE rp.role_ref = r.id AND rp.is_deleted = false \
                                       AND p.key = e.logicalname || '.delete'))",
        )
        .fetch_all(app.db())
        .await
        .expect("the roles' reach");
        assert!(narrower.is_empty(), "{narrower:?}");
    });
}

#[test]
fn a_service_agent_opens_a_ticket() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&PACKS[..7]).await;
        let held: Vec<String> = sqlx::query_scalar(
            "SELECT p.key FROM role r \
             JOIN role_mm_privilege rp ON rp.role_ref = r.id AND rp.is_deleted = false \
             JOIN privilege p ON p.id = rp.privilege_ref \
             WHERE r.name = 'Service Agent' AND r.is_deleted = false",
        )
        .fetch_all(app.db())
        .await
        .expect("the role's privileges");
        for key in ["service_ticket.create", "account.read", "activity.create"] {
            assert!(held.iter().any(|k| k == key), "{key} is missing: {held:?}");
        }
        assert!(!held.iter().any(|k| k.ends_with(".delete")), "{held:?}");
    });
}

#[test]
fn a_field_technician_sees_only_their_own_jobs() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&PACKS).await;
        app.install_packs(&["field-service"]).await;
        let technician = holder(&app, "technician", "Field Technician").await;
        let dispatcher = holder(&app, "dispatcher", "Field Dispatcher").await;

        let mine = made(
            &app,
            &dispatcher,
            "work_order",
            json!({ "title": "Replace the pump", "assigned_to": technician.id }),
        )
        .await;
        let theirs = made(
            &app,
            &dispatcher,
            "work_order",
            json!({ "title": "Another job", "assigned_to": dispatcher.id }),
        )
        .await;
        let mut tasks = Vec::new();
        for order in [mine, theirs] {
            let task = json!({ "work_order_ref": order, "title": "Isolate the power" });
            tasks.push(made(&app, &dispatcher, "work_order_task", task).await);
        }

        assert_eq!(
            read(&app, &technician, "work_order", mine).await,
            StatusCode::OK
        );
        assert_eq!(
            read(&app, &technician, "work_order_task", tasks[0]).await,
            StatusCode::OK
        );
        let status = read(&app, &technician, "work_order", theirs).await;
        assert!(is_hidden(status), "another's job: {status}");
        let status = read(&app, &technician, "work_order_task", tasks[1]).await;
        assert!(is_hidden(status), "another job's task: {status}");
        // Raising jobs is the dispatcher's.
        let (status, body) = create(&app, &technician, "work_order", json!({ "title": "x" })).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    });
}

#[test]
fn impossible_dates_and_amounts_are_refused() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&["crm", "vendor-supplier", "sales", "contract-management"])
            .await;
        let admin = app.admin.clone();
        let account = made(&app, &admin, "account", json!({ "name": "Dates Co" })).await;
        let (early, late) = ("2027-01-01T00:00:00Z", "2027-02-01T00:00:00Z");

        let quote = |from: Value, to: Value| {
            json!({ "name": "Q", "currency": "SAR", "account_ref": account,
                    "valid_from": from, "expires_on": to })
        };
        let (status, body) = create(&app, &admin, "quote", quote(json!(late), json!(early))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        made(&app, &admin, "quote", quote(json!(early), json!(late))).await;
        // One date alone says nothing about the other.
        made(&app, &admin, "quote", quote(Value::Null, json!(early))).await;

        let contract = |start: &str, end: &str| json!({ "title": "C", "counterparty": "Dates Co", "start_date": start, "end_date": end });
        let (status, body) = create(&app, &admin, "contract", contract(late, early)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        made(&app, &admin, "contract", contract(early, late)).await;

        let deal = |amount: i64| json!({ "name": "D", "account_ref": account, "amount": amount });
        let (status, body) = create(&app, &admin, "opportunity", deal(-1)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        made(&app, &admin, "opportunity", deal(0)).await;
    });
}

#[test]
fn an_invoice_number_is_used_once() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        app.install_packs(&PACKS).await;
        let admin = app.admin.clone();
        let account = made(&app, &admin, "account", json!({ "name": "Numbers Co" })).await;
        let number = format!("EXT-{}", Uuid::now_v7().simple());
        let invoice = |number: Option<&str>| {
            json!({ "invoice_number": number, "status": "draft", "kind": "invoice",
                    "currency": "SAR", "account_ref": account, "amount": 100 })
        };
        made(&app, &admin, "invoice", invoice(Some(&number))).await;
        let (status, body) = create(&app, &admin, "invoice", invoice(Some(&number))).await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        // Drafts have no number until they are issued.
        made(&app, &admin, "invoice", invoice(None)).await;
        made(&app, &admin, "invoice", invoice(None)).await;
    });
}
