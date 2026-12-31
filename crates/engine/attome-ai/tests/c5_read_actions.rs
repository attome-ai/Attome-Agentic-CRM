//! C5 — the two reads: `search.records` (closes G9) and `approval.status`
//! (closes the MCP follow-the-approval gap), through `dispatch` against the
//! same throwaway state `record_write.rs` uses.
//!
//! What is proven:
//! - `search.records` runs the real `execute_search` path for an agent with
//!   no confirmation, even in a tainted context (it is a `Read`), applies the
//!   route's own validation, points a counting question at `query.execute`
//!   beside what it found, and says when what it found is only close;
//! - `approval.status` follows an agent's approval through pending →
//!   approved → executed, and answers `NotFound` for another person's agent
//!   approval, for a non-agent approval the caller requested, and for an id
//!   that does not exist — the three are indistinguishable;
//! - data whose owner asked that it not be used is left alone by every
//!   action, and only somebody who may read it is told why.
//!
//! ```powershell
//! $env:DATABASE_URL = "postgres://postgres:<pw>@localhost:5556/<migrate-built template>?options=-c%20search_path%3Dattome_dev%2Cpublic"
//! $env:APP_ENV = "debug"; $env:TEST_REDIS_PORT = "6380"
//! cargo test -p attome-ai --test c5_read_actions -- --test-threads=1
//! ```

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

mod common;

use attome_ai::execute::ActionOutcome;
use attome_ai::registry::ActionRegistry;
use attome_testkit::skip_if_no_db;
use attome_types::AppError;
use serde_json::{Value, json};
use uuid::Uuid;

use common::{Fixture, fixture, seed_user};

fn completed(outcome: ActionOutcome) -> Value {
    match outcome {
        ActionOutcome::Completed { result, .. } => result,
        other => panic!("expected the read to execute, got {other:?}"),
    }
}

// ---------------------------------------------------------------------------
// search.records
// ---------------------------------------------------------------------------

/// A read executes for an agent with no confirmation — **in a tainted
/// context too**, since reading is what an agent does after retrieving
/// anything — and the result is the search route's own response shape.
#[tokio::test]
async fn an_agent_search_executes_through_the_search_route_path() {
    let f = skip_if_no_db!(fixture().await);
    let mut ctx = f.agent_ctx("s-1").await;
    ctx.contains_retrieved_content = true;
    let result = completed(
        f.dispatch(&ctx, "search.records", json!({"query": "acme corporation"}))
            .await
            .expect("dispatch"),
    );
    assert!(result["items"].is_array(), "{result}");
    assert_eq!(result["page"], 1);
    assert_eq!(result["page_size"], 10, "a first page, not a dump");
    assert!(result["route"].is_string(), "{result}");
}

/// Indexes one row of the fixture's entity as the drain would.
async fn index(f: &Fixture, title: &str, body: &str) -> Uuid {
    let id = f.insert_record("open").await;
    let row = attome_search::project(title, None, body, Vec::new());
    attome_search::upsert_row(f.db(), &f.entity, id, &row, None, None, None)
        .await
        .expect("index a record");
    id
}

/// The ids `result` shows, of the fixture's own entity.
fn shown(f: &Fixture, result: &Value) -> Vec<Uuid> {
    result["items"]
        .as_array()
        .expect("items")
        .iter()
        .filter(|hit| hit["entity_logicalname"] == json!(f.entity))
        .map(|hit| hit["record_id"].as_str().unwrap().parse().unwrap())
        .collect()
}

/// A letters-only word nothing else in the database has: one with a digit in
/// it would be looked up as an identifier.
fn word() -> String {
    Uuid::now_v7().simple().to_string()[20..]
        .chars()
        .map(|c| match c.to_digit(10) {
            Some(digit) => char::from(b'g' + digit as u8),
            None => c,
        })
        .collect()
}

/// Rule 4 of the search router reaches the agent: a counting question names
/// the tool that counts and says not to add the rows up. The records are there
/// all the same, because the words that count also name things.
#[tokio::test]
async fn a_counting_question_names_query_execute_beside_what_it_found() {
    let f = skip_if_no_db!(fixture().await);
    let word = word();
    let id = index(&f, &format!("Average {word} Fitness"), "").await;
    let ctx = f.agent_ctx("s-2").await;
    let result = completed(
        f.dispatch(
            &ctx,
            "search.records",
            json!({"query": format!("Average {word} Fitness")}),
        )
        .await
        .expect("dispatch"),
    );
    assert_eq!(result["route"], "aggregation", "{result}");
    assert_eq!(result["route_hint"]["tool"], "query.execute", "{result}");
    assert_eq!(shown(&f, &result), vec![id], "{result}");
    assert!(
        result["note"]
            .as_str()
            .is_some_and(|note| note.contains("query.execute")),
        "{result}"
    );
    // The hint is worth nothing if it names a tool the agent cannot call.
    assert!(ActionRegistry::new().resolve("query.execute").is_some());
}

/// An agent asks in sentences. The record it means comes back, marked as only
/// close, so the agent checks it instead of taking it for the answer.
#[tokio::test]
async fn a_question_finds_the_record_it_is_about_and_says_it_is_only_close() {
    let f = skip_if_no_db!(fixture().await);
    let word = word();
    let id = index(&f, "Gulf Falcon Logistics", &format!("{word} scanners")).await;
    let ctx = f.agent_ctx("s-5").await;
    let result = completed(
        f.dispatch(
            &ctx,
            "search.records",
            json!({"query": format!("which customer uses {word} scanners")}),
        )
        .await
        .expect("dispatch"),
    );
    assert_eq!(shown(&f, &result).first(), Some(&id), "{result}");
    assert_eq!(result["relaxed"], json!(true), "{result}");
    assert!(result["note"].is_string(), "{result}");

    // With the words the record has, it is an answer, and nothing is said.
    let ctx = f.agent_ctx("s-6").await;
    let result = completed(
        f.dispatch(
            &ctx,
            "search.records",
            json!({"query": format!("{word} scanners")}),
        )
        .await
        .expect("dispatch"),
    );
    assert_eq!(shown(&f, &result), vec![id], "{result}");
    assert!(result.get("relaxed").is_none(), "{result}");
    assert!(result.get("note").is_none(), "{result}");

    // So it is when the question has only words of grammar beside them.
    let ctx = f.agent_ctx("s-7").await;
    let result = completed(
        f.dispatch(
            &ctx,
            "search.records",
            json!({"query": format!("who has the {word} scanners")}),
        )
        .await
        .expect("dispatch"),
    );
    assert_eq!(shown(&f, &result).first(), Some(&id), "{result}");
    assert!(result.get("relaxed").is_none(), "{result}");
}

/// The route's own validation, not a looser copy: an empty query and a page
/// size above the action's cap are refused before any SQL runs.
#[tokio::test]
async fn search_arguments_are_validated_like_the_route() {
    let f = skip_if_no_db!(fixture().await);
    let ctx = f.agent_ctx("s-3").await;
    for args in [
        json!({"query": "   "}),
        json!({"query": "acme", "page_size": 26}),
        json!({"query": "acme", "page": 0}),
        json!({"query": "acme", "entity": "account"}),
    ] {
        let err = f
            .dispatch(&ctx, "search.records", args.clone())
            .await
            .expect_err("must be refused");
        assert!(matches!(err, AppError::Validation(_)), "{args}: {err:?}");
    }
}

/// A25-T10: the agent gets the facets the route computes for the same
/// permissions, and a next page by cursor.
#[tokio::test]
async fn search_records_returns_facets() {
    let f = skip_if_no_db!(fixture().await);
    let ctx = f.agent_ctx("s-4").await;
    let result = completed(
        f.dispatch(
            &ctx,
            "search.records",
            json!({"query": "acme corporation", "facets": true}),
        )
        .await
        .expect("dispatch"),
    );
    assert!(result["facets"]["entity"].is_array(), "{result}");
    let direct = attome_search::routes::execute_search_with(
        &f.state,
        &ctx.security,
        "acme corporation",
        1,
        10,
        attome_search::router::Audience::Agent,
        attome_search::routes::SearchOptions {
            facets: true,
            ..Default::default()
        },
    )
    .await
    .expect("the route's own search");
    assert_eq!(
        result["facets"],
        serde_json::to_value(&direct.facets).unwrap(),
        "the same facets the route gives the same permissions"
    );
    assert_eq!(
        result.get("next_cursor").is_some(),
        result["has_more"] == json!(true),
        "{result}"
    );

    let plain = completed(
        f.dispatch(&ctx, "search.records", json!({"query": "acme corporation"}))
            .await
            .expect("dispatch"),
    );
    assert!(plain.get("facets").is_none(), "facets only when asked");
    let err = f
        .dispatch(
            &ctx,
            "search.records",
            json!({"query": "acme", "page": 2, "cursor": "page:2"}),
        )
        .await
        .expect_err("page and cursor together");
    assert!(matches!(err, AppError::Validation(_)), "{err:?}");
}

// ---------------------------------------------------------------------------
// data that may not be used
// ---------------------------------------------------------------------------

/// Places the restriction somebody asked for on `record`.
async fn restrict(f: &Fixture, record: Uuid) {
    let officer = seed_user(f.db(), true).await;
    let request: Uuid = sqlx::query_scalar(
        "INSERT INTO dsr_request (subject_reference, request_type, requested_by) \
         VALUES ('somebody', 'restriction', $1) RETURNING id",
    )
    .bind(officer)
    .fetch_one(f.db())
    .await
    .expect("a request");
    sqlx::query(
        "INSERT INTO processing_restriction \
             (entity_logicalname, record_id, dsr_request_id, placed_by) \
         VALUES ($1, $2, $3, $4)",
    )
    .bind(&f.entity)
    .bind(record)
    .bind(request)
    .bind(officer)
    .execute(f.db())
    .await
    .expect("its restriction");
}

// regression: only two actions asked; a search, a bulk change and every other
// action still used the record.
#[tokio::test]
async fn the_assistant_leaves_data_alone_that_may_not_be_used() {
    let f = skip_if_no_db!(fixture().await);
    let word = word();
    let used = index(&f, &format!("{word} north"), "").await;
    let alone = index(&f, &format!("{word} south"), "").await;
    let ctx = f.agent_ctx("r-1").await;
    let found = async || {
        let answer = f
            .dispatch(&ctx, "search.records", json!({ "query": word }))
            .await
            .expect("search");
        shown(&f, &completed(answer))
    };
    assert_eq!(found().await.len(), 2);
    restrict(&f, alone).await;
    assert_eq!(found().await, [used]);

    let of = |id: Uuid| json!({ "entity": f.entity, "record_id": id });
    for (action, args) in [
        ("record.get", of(alone)),
        ("record.delete", of(alone)),
        (
            "record.bulk.preview",
            json!({
                "entity": f.entity,
                "operation": "update",
                "record_ids": [used, alone],
                "values": { "status": "closed" },
            }),
        ),
    ] {
        let refused = f.dispatch(&ctx, action, args).await;
        assert!(
            matches!(refused, Err(AppError::Translated { .. })),
            "{action}: {refused:?}"
        );
    }
    completed(
        f.dispatch(&ctx, "record.get", of(used))
            .await
            .expect("the other record"),
    );

    // Somebody who may read neither is told the same about both.
    let stranger = f.user_ctx(seed_user(f.db(), false).await).await;
    for id in [used, alone] {
        let refused = f.dispatch(&stranger, "record.get", of(id)).await;
        assert!(
            matches!(refused, Err(AppError::NotFound | AppError::Forbidden)),
            "{refused:?}"
        );
    }
}

// ---------------------------------------------------------------------------
// approval.status
// ---------------------------------------------------------------------------

async fn status_of(f: &Fixture, ctx: &attome_ai::context::ActionContext, id: Uuid) -> Value {
    completed(
        f.dispatch(ctx, "approval.status", json!({"approval_id": id}))
            .await
            .expect("approval.status"),
    )
}

/// **The gap it closes.** An agent's `Consequential` action returns an
/// approval id; the agent can follow it through its whole life.
#[tokio::test]
async fn an_agent_follows_its_approval_from_pending_to_executed() {
    let f = skip_if_no_db!(fixture().await);
    let id = f.insert_record("open").await;
    let ctx = f.agent_ctx("a-1").await;
    let ActionOutcome::ApprovalRequired { approval_id } = f
        .dispatch(
            &ctx,
            "record.delete",
            json!({"entity": f.entity, "record_id": id}),
        )
        .await
        .expect("dispatch")
    else {
        panic!("record.delete requires approval");
    };

    let pending = status_of(&f, &ctx, approval_id).await;
    assert_eq!(pending["status"], "pending");
    assert_eq!(pending["action_id"], "record.delete");
    assert_eq!(pending["approval_id"], json!(approval_id));
    assert!(pending["executed_at"].is_null());
    assert!(
        pending.get("args").is_none() && pending.get("payload").is_none(),
        "the status, not the payload: {pending}"
    );

    let approver = seed_user(f.db(), true).await;
    attome_approval::decide(
        f.db(),
        approval_id,
        approver,
        attome_approval::Decision::Approve,
        0,
    )
    .await
    .expect("a second person approves");
    assert_eq!(status_of(&f, &ctx, approval_id).await["status"], "approved");

    let request = attome_ai::approval::approved_payload(f.db(), approval_id)
        .await
        .expect("read")
        .expect("approved payload");
    attome_ai::execute::dispatch_approved_agent_action_under(&f.state, &request, Some(approval_id))
        .await
        .expect("execute");
    // `approval_admin::execute_approved` (attome-api) closes the loop with
    // `mark_executed` after a successful run; this crate's test records it
    // the same way, then reads the status back through the action.
    let current = attome_approval::get(f.db(), approval_id)
        .await
        .expect("read approval");
    attome_approval::mark_executed(f.db(), approval_id, current.row_version)
        .await
        .expect("mark executed");
    let executed = status_of(&f, &ctx, approval_id).await;
    assert_eq!(executed["status"], "executed");
    assert!(executed["executed_at"].is_string(), "{executed}");
}

/// Another person's agent approval, a non-agent approval the caller
/// requested themselves, and an id that does not exist all answer the same
/// `NotFound` — the action cannot be used to learn which ids are real.
#[tokio::test]
async fn approvals_outside_the_callers_own_agent_actions_are_not_found() {
    let f = skip_if_no_db!(fixture().await);
    let id = f.insert_record("open").await;
    let owner_ctx = f.agent_ctx("a-2").await;
    let ActionOutcome::ApprovalRequired { approval_id } = f
        .dispatch(
            &owner_ctx,
            "record.delete",
            json!({"entity": f.entity, "record_id": id}),
        )
        .await
        .expect("dispatch")
    else {
        panic!("record.delete requires approval");
    };

    let schema_change = attome_approval::submit(
        f.db(),
        "xrm-schema/test-change",
        json!({"note": "not an agent action"}),
        f.owner,
        1,
        chrono::Duration::hours(1),
    )
    .await
    .expect("submit a non-agent approval");

    let someone_else = seed_user(f.db(), false).await;
    let other_ctx = f.user_ctx(someone_else).await;

    for (ctx, approval, what) in [
        (&other_ctx, approval_id, "another person's agent approval"),
        (
            &owner_ctx,
            schema_change.id,
            "a non-agent approval I requested",
        ),
        (&owner_ctx, Uuid::now_v7(), "an id that does not exist"),
    ] {
        let err = f
            .dispatch(ctx, "approval.status", json!({"approval_id": approval}))
            .await
            .expect_err(what);
        assert!(matches!(err, AppError::NotFound), "{what}: {err:?}");
    }
}

// ---------------------------------------------------------------------------
// query.run (S4-T13)
// ---------------------------------------------------------------------------

/// An agent runs a text query as its own context and gets the rows it may
/// see, capped at 50 whatever LIMIT asks.
#[tokio::test]
async fn query_run_action_returns_rows_for_text_query() {
    let f = skip_if_no_db!(fixture().await);
    sqlx::query(&format!(
        "INSERT INTO \"{}\" (status) SELECT CASE WHEN g % 2 = 0 THEN 'open' ELSE 'closed' END \
         FROM generate_series(1, 120) g",
        f.entity
    ))
    .execute(f.db())
    .await
    .expect("seed records");
    let ctx = f.agent_ctx("q-1").await;

    let result = completed(
        f.dispatch(
            &ctx,
            "query.run",
            json!({ "q": format!("SELECT status FROM {} WHERE status = 'open' LIMIT 5", f.entity) }),
        )
        .await
        .expect("dispatch"),
    );
    assert_eq!(result["status"], "rows", "{result}");
    let rows = result["rows"].as_array().expect("rows");
    assert_eq!(rows.len(), 5, "{result}");
    assert!(rows.iter().all(|r| r["status"] == "open"), "{result}");
    assert_eq!(result["more"], true);

    let capped = completed(
        f.dispatch(
            &ctx,
            "query.run",
            json!({ "q": format!("SELECT status FROM {} LIMIT 500", f.entity) }),
        )
        .await
        .expect("dispatch"),
    );
    assert_eq!(
        capped["rows"].as_array().expect("rows").len(),
        50,
        "{capped}"
    );

    let unknown = f
        .dispatch(
            &ctx,
            "query.run",
            json!({ "q": "SELECT name FROM no_such_entity_q1" }),
        )
        .await;
    assert!(matches!(unknown, Err(AppError::NotFound)), "{unknown:?}");
}
