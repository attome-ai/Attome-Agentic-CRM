//! `POST /api/v1/names`: a row that gives access is named by both of its
//! sides, and only for somebody who looks after access.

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
