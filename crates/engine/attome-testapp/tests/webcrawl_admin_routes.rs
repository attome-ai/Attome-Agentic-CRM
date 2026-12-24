//! K6-T10: a knowledge manager (the role template) manages crawl sources:
//! changes their settings under the row version, reads their runs and the
//! changes waiting for review, and cannot open an intranet host; a user
//! without the role reads nothing. A site on this machine is crawled for
//! real: what its pages say, why one could not be read, and why a whole site
//! could not.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::{TestApp, TestUser};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

/// Sends `body` as `user` with `if_match`.
async fn patch_as(
    app: &TestApp,
    user: &TestUser,
    path: &str,
    if_match: &str,
    body: Value,
) -> (StatusCode, Value) {
    app.request_public(
        Method::PATCH,
        path,
        &[
            ("cookie", user.cookie.as_str()),
            ("origin", "http://localhost:4200"),
            ("sec-fetch-site", "same-origin"),
            ("content-type", "application/json"),
            ("if-match", if_match),
        ],
        body.to_string().into_bytes(),
    )
    .await
}

async fn definitions(app: &TestApp) {
    for name in ["attome-webcrawl", "attome-webcrawl-item-versions"] {
        attome_api::changeset::boot::apply_platform_definition(&app.state, name)
            .await
            .unwrap_or_else(|e| panic!("{name}: {e}"));
    }
    let registry = attome_core::build_registry(&app.state.base.db)
        .await
        .expect("build the metadata registry");
    app.state.entities.swap(registry);
}

/// A website on this machine: its address, and the pages it answers with;
/// every other path is a 404.
async fn website(pages: &'static [(&'static str, &'static str)]) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut buf = [0u8; 4096];
            let read = socket.read(&mut buf).await.unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..read]).into_owned();
            let path = request.split_whitespace().nth(1).unwrap_or("/");
            let (status, body) = pages
                .iter()
                .find(|(at, _)| *at == path)
                .map_or(("404 Not Found", ""), |(_, body)| ("200 OK", *body));
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(reply.as_bytes()).await;
        }
    });
    format!("http://127.0.0.1:{port}/")
}

/// The app with crawling switched on.
async fn crawling() -> Option<TestApp> {
    let app = TestApp::start_with(|config| config.webcrawl.enabled = true).await?;
    definitions(&app).await;
    Some(app)
}

async fn get(app: &TestApp, path: &str) -> Value {
    let (code, body) = app.request(Method::GET, path, None).await;
    assert_eq!(code, StatusCode::OK, "{path}: {body}");
    body
}

/// How many crawls of `target` were queued.
async fn queued(app: &TestApp, target: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM apalis.jobs WHERE job::text LIKE '%' || $1 || '%'")
        .bind(target)
        .fetch_one(app.db())
        .await
        .unwrap()
}

async fn knowledge_manager(app: &TestApp) -> TestUser {
    let (code, installed) = app
        .request(
            Method::POST,
            "/api/v1/admin/security/role-templates/knowledge_manager/install",
            Some(json!({ "name": format!("Knowledge manager {}", Uuid::now_v7()) })),
        )
        .await;
    assert_eq!(code, StatusCode::CREATED, "{installed}");
    let role: Uuid = installed["role_id"].as_str().unwrap().parse().unwrap();
    let user = attome_testapp::seed_user(app.db(), "knowledge-manager").await;
    sqlx::query("INSERT INTO user_account_mm_role (user_ref, role_ref) VALUES ($1, $2)")
        .bind(user.id)
        .bind(role)
        .execute(app.db())
        .await
        .expect("grant role");
    user
}

// feature: K6
#[test]
fn knowledge_manager_can_patch_target() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let target: Uuid = sqlx::query_scalar(
            "INSERT INTO webcrawl_target (url, created_by) VALUES ($1, $2) RETURNING id",
        )
        .bind(format!("https://docs-{}.example.test/", Uuid::now_v7()))
        .bind(app.admin.id)
        .fetch_one(app.db())
        .await
        .unwrap();
        let manager = knowledge_manager(&app).await;
        let path = format!("/api/v1/webcrawl/targets/{target}");

        let (code, body) = patch_as(
            &app,
            &manager,
            &path,
            "\"0\"",
            json!({ "schedule": "weekly" }),
        )
        .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["schedule"], "weekly");
        assert_eq!(body["row_version"], 1);

        // The version moved on: the same If-Match is stale.
        let (code, body) = patch_as(
            &app,
            &manager,
            &path,
            "\"0\"",
            json!({ "schedule": "daily" }),
        )
        .await;
        assert_eq!(code, StatusCode::CONFLICT, "{body}");
        // An intranet host is an administrator's call.
        let (code, _) = patch_as(
            &app,
            &manager,
            &path,
            "\"1\"",
            json!({ "allow_host": "intranet.local" }),
        )
        .await;
        assert_eq!(code, StatusCode::FORBIDDEN);
        let (code, _) = patch_as(&app, &manager, &path, "1", json!({ "schedule": "hourly" })).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY);

        for tail in ["runs", "changes"] {
            let (code, body) = app
                .request_as(
                    &manager.cookie,
                    Method::GET,
                    &format!("{path}/{tail}"),
                    None,
                )
                .await;
            assert_eq!(code, StatusCode::OK, "{tail}: {body}");
            assert_eq!(body["total"], 0, "{tail}: {body}");
        }

        let stranger = attome_testapp::seed_user(app.db(), "no-knowledge").await;
        let (code, _) = app
            .request_as(
                &stranger.cookie,
                Method::GET,
                "/api/v1/webcrawl/targets",
                None,
            )
            .await;
        assert_eq!(code, StatusCode::FORBIDDEN);
        let (code, _) = patch_as(
            &app,
            &stranger,
            &path,
            "\"1\"",
            json!({ "schedule": "daily" }),
        )
        .await;
        assert_eq!(code, StatusCode::FORBIDDEN);
    });
}

// feature: K6
#[test]
fn a_site_is_read_and_a_page_of_it_published() {
    attome_testkit::run_shared(async {
        let Some(app) = crawling().await else {
            return;
        };
        let url = website(&[
            (
                "/",
                "<html lang=en><head><title>Home</title></head><body><main><p>Welcome.</p>\
                 <a href=/hours>Hours</a><a href=/gone>Gone</a></main></body></html>",
            ),
            (
                "/hours",
                "<html lang=en><head><title>Opening hours</title></head>\
                 <body><main><p>Nine to five.</p></main></body></html>",
            ),
        ])
        .await;
        let sites = "/api/v1/webcrawl/targets";

        // negative: an address on a private network is refused unless an
        // administrator names its host.
        let (code, body) = app
            .request(Method::POST, sites, Some(json!({ "url": url })))
            .await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        let (code, site) = app
            .request(
                Method::POST,
                sites,
                Some(json!({ "url": url, "allow_host": "127.0.0.1" })),
            )
            .await;
        assert_eq!(code, StatusCode::CREATED, "{site}");
        assert_eq!(site["status"], "pending");
        let id = site["id"].as_str().unwrap().to_owned();
        assert_eq!(queued(&app, &id).await, 1);

        // It waits for its crawl already: asking again queues no second one.
        let recrawl = format!("{sites}/{id}/recrawl");
        let (code, body) = app.request(Method::POST, &recrawl, Some(json!({}))).await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(queued(&app, &id).await, 1);

        attome_webcrawl::crawl::run(&app.state, id.parse().unwrap())
            .await
            .unwrap();
        let read = get(&app, &format!("{sites}/{id}")).await;
        assert_eq!(read["status"], "completed", "{read}");
        assert_eq!(read["last_error"], Value::Null);
        assert_eq!(read["pages_found"], 3);
        assert_eq!(
            read["row_version"], site["row_version"],
            "a crawl leaves the version of the settings alone"
        );

        let pages = get(&app, &format!("{sites}/{id}/pages")).await;
        let page = |path: &str| {
            pages
                .as_array()
                .unwrap()
                .iter()
                .find(|page| page["url_path"] == path)
                .unwrap_or_else(|| panic!("{path} is not in {pages}"))
                .clone()
        };
        assert_eq!(page("/hours")["title"], "Opening hours");
        assert_eq!(page("/hours")["has_text"], true);
        assert_eq!(page("/gone")["status"], "failed");
        assert_eq!(page("/gone")["fault"], "http:404");

        let hours = page("/hours")["id"].as_str().unwrap().to_owned();
        let (code, body) = app
            .request(
                Method::POST,
                &format!("{sites}/{id}/import"),
                Some(json!({ "page_ids": [hours], "publish": true })),
            )
            .await;
        assert_eq!(code, StatusCode::OK, "{body}");
        assert_eq!(body["imported_count"], 1);
        let text = get(&app, &format!("{sites}/{id}/pages/{hours}")).await;
        assert_eq!(text["text"], "Nine to five.");
        assert_eq!(text["item"]["title"], "Opening hours");
        assert_eq!(text["item"]["added"], json!([]));
        assert_eq!(
            get(&app, &format!("{sites}/{id}")).await["pages_imported"],
            1
        );

        // negative: a page without a text, and one of another site.
        let gone = page("/gone")["id"].as_str().unwrap().to_owned();
        for path in [
            format!("{sites}/{id}/pages/{gone}"),
            format!("{sites}/{}/pages/{hours}", Uuid::now_v7()),
        ] {
            let (code, _) = app.request(Method::GET, &path, None).await;
            assert_eq!(code, StatusCode::NOT_FOUND, "{path}");
        }
    });
}

// regression: a site that could not be reached was "completed" with one page,
// and nobody was told why.
#[test]
fn a_site_that_does_not_answer_fails_and_says_why() {
    attome_testkit::run_shared(async {
        let Some(app) = crawling().await else {
            return;
        };
        // A port nobody listens on any more.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let (code, site) = app
            .request(
                Method::POST,
                "/api/v1/webcrawl/targets",
                Some(json!({
                    "url": format!("http://127.0.0.1:{port}/"),
                    "allow_host": "127.0.0.1",
                })),
            )
            .await;
        assert_eq!(code, StatusCode::CREATED, "{site}");
        let id = site["id"].as_str().unwrap();
        attome_webcrawl::crawl::run(&app.state, id.parse().unwrap())
            .await
            .unwrap();
        let path = format!("/api/v1/webcrawl/targets/{id}");
        let site = get(&app, &path).await;
        assert_eq!(site["status"], "failed", "{site}");
        assert_eq!(site["last_error"], "no_answer");
        let runs = get(&app, &format!("{path}/runs")).await;
        assert_eq!(runs["items"][0]["status"], "failed", "{runs}");
        assert_eq!(runs["items"][0]["error"], "no_answer");
    });
}

// regression: a crawl whose worker died stayed "crawling" for good, and could
// not be started again.
#[test]
fn a_crawl_that_stands_still_is_ended() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let target: Uuid = sqlx::query_scalar(
            "INSERT INTO webcrawl_target (url, created_by, status) \
             VALUES ($1, $2, 'crawling') RETURNING id",
        )
        .bind(format!("https://docs-{}.example.test/", Uuid::now_v7()))
        .bind(app.admin.id)
        .fetch_one(app.db())
        .await
        .unwrap();
        sqlx::query("INSERT INTO webcrawl_run (target_id) VALUES ($1)")
            .bind(target)
            .execute(app.db())
            .await
            .unwrap();
        let path = format!("/api/v1/webcrawl/targets/{target}");
        let now = chrono::Utc::now();
        attome_webcrawl::schedule::end_stalled(&app.state, now)
            .await
            .unwrap();
        assert_eq!(get(&app, &path).await["status"], "crawling");
        attome_webcrawl::schedule::end_stalled(&app.state, now + chrono::TimeDelta::hours(2))
            .await
            .unwrap();
        let site = get(&app, &path).await;
        assert_eq!(site["status"], "failed");
        assert_eq!(site["last_error"], "interrupted");
        let runs = get(&app, &format!("{path}/runs")).await;
        assert_eq!(runs["items"][0]["error"], "interrupted");
    });
}

// regression: with crawling switched off, adding a site said that the caller
// had no permission.
#[test]
fn switched_off_is_said_as_such() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let status = get(&app, "/api/v1/webcrawl/status").await;
        assert_eq!(status["enabled"], false);
        let (code, body) = app
            .request(
                Method::POST,
                "/api/v1/webcrawl/targets",
                Some(json!({ "url": "https://example.com" })),
            )
            .await;
        assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE, "{body}");
        assert_eq!(body["error"], "feature_unavailable");
        // negative: who may not read sources is not told either.
        let stranger = attome_testapp::seed_user(app.db(), "no-crawls").await;
        let (code, _) = app
            .request_as(
                &stranger.cookie,
                Method::GET,
                "/api/v1/webcrawl/status",
                None,
            )
            .await;
        assert_eq!(code, StatusCode::FORBIDDEN);
    });
}
