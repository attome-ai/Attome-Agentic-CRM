//! `POST /api/v1/names`: a row that gives access is named by both of its
//! sides, and only for somebody who looks after access. `GET /api/v1/people`:
//! somebody who is kept to their company finds its people only.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::{TestApp, seed_user};
use axum::http::{Method, StatusCode};
use serde_json::json;
use uuid::Uuid;

// regression: a change log showed the id of the row that gives a role.
#[test]
fn a_role_given_to_a_person_is_named_by_the_role_and_the_person() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let person = seed_user(app.db(), "named").await;
        let (role, grant) = (Uuid::now_v7(), Uuid::now_v7());
        let role_name = format!("Collections {role}");
        sqlx::query("INSERT INTO role (id, name, owner_layer) VALUES ($1, $2, 'customer')")
            .bind(role)
            .bind(&role_name)
            .execute(app.db())
            .await
            .unwrap();
        // Taken away again: what it was is still worth reading.
        sqlx::query(
            "INSERT INTO user_account_mm_role (id, user_ref, role_ref, is_deleted) \
             VALUES ($1, $2, $3, TRUE)",
        )
        .bind(grant)
        .bind(person.id)
        .bind(role)
        .execute(app.db())
        .await
        .unwrap();

        let asked = json!({ "refs": [
            { "entity": "user_account_mm_role", "id": grant },
            { "entity": "user_account_mm_role", "id": Uuid::now_v7() },
        ] });
        let (status, answer) = app
            .request(Method::POST, "/api/v1/names", Some(asked.clone()))
            .await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(
            answer["names"],
            json!([{
                "entity": "user_account_mm_role",
                "id": grant,
                "name": format!("{role_name} — testapp-named-{}", person.id),
            }])
        );

        // negative: somebody without any administration is told nothing.
        let (status, answer) = app
            .request_as(&person.cookie, Method::POST, "/api/v1/names", Some(asked))
            .await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        assert_eq!(answer["names"], json!([]));
    });
}

// regression: the search for a colleague gave the names and addresses of
// another company's people to somebody who is kept to their own.
#[test]
fn somebody_kept_to_their_company_finds_its_people_only() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let unit = async |name: &str, above: Option<Uuid>, is_wall: bool| -> Uuid {
            sqlx::query_scalar(
                "INSERT INTO organization (id, name, organization_ref, is_company_wall) \
                 VALUES ($1, $2, $3, $4) RETURNING id",
            )
            .bind(Uuid::now_v7())
            .bind(name)
            .bind(above)
            .bind(is_wall)
            .fetch_one(app.db())
            .await
            .unwrap()
        };
        let north = unit("North Trading", None, true).await;
        let branch = unit("North Trading, Riyadh", Some(north), false).await;
        let south = unit("South Trading", None, true).await;

        // Everybody found by the same word, whatever else the database holds.
        let word = format!("wall{}", &Uuid::now_v7().simple().to_string()[20..]);
        let in_unit = async |label: &str, home: Option<Uuid>| {
            let person = seed_user(app.db(), &format!("{word}-{label}")).await;
            sqlx::query("UPDATE user_account SET organization_ref = $2 WHERE id = $1")
                .bind(person.id)
                .bind(home)
                .execute(app.db())
                .await
                .unwrap();
            person
        };
        let asking = in_unit("asking", Some(north)).await;
        let near = in_unit("near", Some(branch)).await;
        let far = in_unit("far", Some(south)).await;
        let nowhere = in_unit("nowhere", None).await;
        // At home in the other company, and a member of this one as well.
        let both = in_unit("both", Some(south)).await;
        sqlx::query(
            "INSERT INTO user_account_mm_organization (id, user_ref, organization_ref) \
             VALUES ($1, $2, $3)",
        )
        .bind(Uuid::now_v7())
        .bind(both.id)
        .bind(branch)
        .execute(app.db())
        .await
        .unwrap();

        let finds = async |cookie: &str, query: String| -> Vec<Uuid> {
            let (status, page) = app
                .request_as(
                    cookie,
                    Method::GET,
                    &format!("/api/v1/people?page_size=50&{query}"),
                    None,
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{page}");
            let mut found: Vec<Uuid> = page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|one| one["id"].as_str().unwrap().parse().unwrap())
                .collect();
            assert_eq!(page["total"], json!(found.len()));
            found.sort_unstable();
            found
        };
        let sorted = |mut people: Vec<Uuid>| {
            people.sort_unstable();
            people
        };
        let by_word = format!("search={word}");
        assert_eq!(
            finds(&asking.cookie, by_word.clone()).await,
            sorted(vec![asking.id, near.id, both.id])
        );
        // negative: nor by the id of an account.
        assert!(
            finds(&asking.cookie, format!("id={}", far.id))
                .await
                .is_empty()
        );
        // Nobody else is kept to a company: whoever has none, whoever belongs
        // to both, and an administrator.
        let everybody = sorted(vec![asking.id, near.id, far.id, nowhere.id, both.id]);
        for cookie in [&nowhere.cookie, &app.admin.cookie] {
            assert_eq!(finds(cookie, by_word.clone()).await, everybody);
        }
        assert_eq!(
            finds(&both.cookie, by_word).await,
            sorted(vec![asking.id, near.id, far.id, both.id])
        );
    });
}
