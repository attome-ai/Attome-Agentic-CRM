#![recursion_limit = "512"]
//! The pages of a content space as its administrators list them.

use attome_testapp::TestApp;
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

/// The ids in a list's answer.
fn ids(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|page| page["id"].as_str())
        .collect()
}

#[test]
fn a_whole_space_lists_every_page_with_its_parent() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        let (status, space) = app
            .request(
                Method::POST,
                "/api/v1/admin/content/spaces",
                Some(json!({ "name": "Help centre" })),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED, "{space}");
        let space = space["id"].as_str().unwrap().to_owned();
        let page = async |title: &str, path: &str, parent: Option<&str>| {
            let (status, page) = app
                .request(
                    Method::POST,
                    "/api/v1/admin/content/pages",
                    Some(json!({
                        "content_space_id": space, "title": title, "url_path": path, "parent_page_id": parent,
                    })),
                )
                .await;
            assert_eq!(status, StatusCode::CREATED, "{page}");
            page["id"].as_str().unwrap().to_owned()
        };
        let guide = page("Guide", "/help/guide", None).await;
        let first = page("First steps", "/help/guide/first-steps", Some(&guide)).await;

        let list = async |more: &str| {
            let path = format!("/api/v1/admin/content/pages?content_space_id={space}{more}");
            let (status, list) = app.request(Method::GET, &path, None).await;
            assert_eq!(status, StatusCode::OK, "{list}");
            list
        };
        assert_eq!(ids(&list("").await), [guide.as_str()]);
        let whole = list("&whole=true").await;
        assert_eq!(ids(&whole), [first.as_str(), guide.as_str()]);
        assert_eq!(whole["total"], 2);
        assert_eq!(whole["items"][0]["parent_page_id"], json!(guide));

        // regression: a page whose parent is gone was in no list at all.
        let (status, _) = app
            .request(
                Method::DELETE,
                &format!("/api/v1/admin/content/pages/{guide}"),
                None,
            )
            .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(ids(&list("").await).is_empty());
        assert_eq!(ids(&list("&whole=true").await), [first.as_str()]);
    });
}
