//! R4-T1: the people of a legal hold are told by email when they are named and
//! once nothing is held for the matter any more; only they read its notice, and
//! only compliance administrators place, list and release holds.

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

const HOLDS: &str = "/api/v1/admin/legal-holds";

/// A hold for `matter` on a record of its own, with `people` named in it. Never
/// on a whole type: the other tests of this database delete records.
async fn place(app: &TestApp, matter: &str, people: &[Uuid]) -> (StatusCode, Value) {
    app.request(
        Method::POST,
        HOLDS,
        Some(json!({
            "entity_logicalname": "account",
            "record_id": Uuid::now_v7(),
            "matter_reference": matter,
            "user_ids": people,
        })),
    )
    .await
}

/// The queued emails to `person` about `matter`, the oldest first.
async fn mails(app: &TestApp, person: &TestUser, matter: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT job::text FROM apalis.jobs \
          WHERE job::text LIKE '%' || $1 || '@test.invalid%' AND job::text LIKE '%' || $2 || '%' \
          ORDER BY run_at, id",
    )
    .bind(person.id.to_string())
    .bind(matter)
    .fetch_all(app.db())
    .await
    .unwrap()
}

/// The holds for `matter` in `status`.
async fn listed(app: &TestApp, status: &str, matter: &str) -> Value {
    let (code, body) = app
        .request(
            Method::GET,
            &format!("{HOLDS}?status={status}&matter={matter}"),
            None,
        )
        .await;
    assert_eq!(code, StatusCode::OK, "{body}");
    body
}

fn id(body: &Value) -> &str {
    body["id"].as_str().expect("an id")
}

#[test]
fn people_are_told_when_a_hold_is_placed_and_once_when_the_matter_is_over() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let matter = format!("Case-{}", Uuid::now_v7().simple());
        let maha = seed_user(app.db(), "hold-maha").await;
        let omar = seed_user(app.db(), "hold-omar").await;
        let stranger = seed_user(app.db(), "hold-stranger").await;

        let (code, first) = place(&app, &matter, &[maha.id, omar.id]).await;
        assert_eq!(code, StatusCode::CREATED, "{first}");
        assert_eq!(first["people_told"], 2, "{first}");
        assert_eq!(first["people_confirmed"], 0, "{first}");
        let notice = format!("/api/v1/legal-holds/{}", id(&first));
        for person in [&maha, &omar] {
            let told = mails(&app, person, &matter).await;
            assert_eq!(told.len(), 1, "one notice each: {told:?}");
            assert!(told[0].contains(&format!("/xrm/legal-holds/{}", id(&first))));
        }

        // Whom it is for reads the notice and confirms it.
        let (code, body) = app
            .request_as(&maha.cookie, Method::GET, &notice, None)
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["matter_reference"], json!(matter));
        let confirm = format!("{notice}/acknowledge");
        let (code, body) = app
            .request_as(&maha.cookie, Method::POST, &confirm, None)
            .await;
        assert_eq!(code, StatusCode::NO_CONTENT, "{body}");
        // negative: for anybody else the notice does not exist.
        for (method, path) in [(Method::GET, &notice), (Method::POST, &confirm)] {
            let (code, body) = app.request_as(&stranger.cookie, method, path, None).await;
            assert_eq!(code, StatusCode::NOT_FOUND, "{body}");
        }
        let active = listed(&app, "active", &matter.to_uppercase()).await;
        assert_eq!(active["total"], 1, "whatever the letter case: {active}");
        assert_eq!(active["items"][0]["people_confirmed"], 1, "{active}");

        // Nobody is told twice of the same hold.
        let people = format!("{HOLDS}/{}/custodians", id(&first));
        let (code, again) = app
            .request(
                Method::POST,
                &people,
                Some(json!({ "user_ids": [maha.id, stranger.id] })),
            )
            .await;
        assert_eq!(code, StatusCode::OK, "{again}");
        assert_eq!(again, json!([stranger.id]));
        assert_eq!(mails(&app, &maha, &matter).await.len(), 1);

        // A second hold of the same matter, only for Maha.
        let (code, second) = place(&app, &matter, &[maha.id]).await;
        assert_eq!(code, StatusCode::CREATED, "{second}");
        assert_eq!(mails(&app, &maha, &matter).await.len(), 2);

        // regression: people were asked to keep everything "until you are told",
        // and nobody ever told them. Omar has nothing left to keep; Maha has.
        let release = async |hold: &Value| {
            let path = format!("{HOLDS}/{}/release", id(hold));
            let (code, body) = app.request(Method::POST, &path, Some(json!({}))).await;
            assert_eq!(code, StatusCode::OK, "{body}");
            assert!(!body["released_at"].is_null(), "{body}");
        };
        let over = async |person: &TestUser| {
            let all = mails(&app, person, &matter).await;
            all.iter()
                .filter(|mail| mail.contains("Legal hold released"))
                .count()
        };
        release(&first).await;
        assert_eq!((over(&omar).await, over(&maha).await), (1, 0));
        release(&second).await;
        assert_eq!((over(&omar).await, over(&maha).await), (1, 1));
        // Releasing it again tells nobody.
        release(&second).await;
        assert_eq!((over(&omar).await, over(&maha).await), (1, 1));

        assert_eq!(listed(&app, "active", &matter).await["total"], 0);
        assert_eq!(listed(&app, "released", &matter).await["total"], 2);
        // negative: nobody can be asked to keep something for a hold that ended.
        let (code, body) = app
            .request(
                Method::POST,
                &people,
                Some(json!({ "user_ids": [omar.id] })),
            )
            .await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{body}");
    });
}

// negative: a hold that names somebody unknown is not placed at all.
#[test]
fn a_hold_with_an_unknown_person_is_refused_whole() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let matter = format!("Case-{}", Uuid::now_v7().simple());
        let maha = seed_user(app.db(), "hold-known").await;
        let (code, body) = place(&app, &matter, &[maha.id, Uuid::now_v7()]).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(listed(&app, "active", &matter).await["total"], 0);
        assert!(mails(&app, &maha, &matter).await.is_empty());
    });
}

// negative: everybody else has no way to see, place or end a hold.
#[test]
fn only_compliance_administrators_manage_holds() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let matter = format!("Case-{}", Uuid::now_v7().simple());
        let (code, hold) = place(&app, &matter, &[]).await;
        assert_eq!(code, StatusCode::CREATED, "{hold}");
        let user = seed_user(app.db(), "hold-user").await;
        let one = format!("{HOLDS}/{}", id(&hold));
        let new = json!({ "entity_logicalname": "account", "matter_reference": matter });
        for (method, path, body) in [
            (Method::GET, HOLDS.to_owned(), None),
            (Method::POST, HOLDS.to_owned(), Some(new)),
            (Method::GET, format!("{one}/custodians"), None),
            (
                Method::POST,
                format!("{one}/custodians"),
                Some(json!({ "user_ids": [user.id] })),
            ),
            (Method::POST, format!("{one}/release"), Some(json!({}))),
        ] {
            let what = format!("{method} {path}");
            let (code, body) = app.request_as(&user.cookie, method, &path, body).await;
            assert_eq!(code, StatusCode::FORBIDDEN, "{what}: {body}");
        }
        assert_eq!(listed(&app, "active", &matter).await["total"], 1);
        let (code, body) = app
            .request(Method::POST, &format!("{one}/release"), Some(json!({})))
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
    });
}
