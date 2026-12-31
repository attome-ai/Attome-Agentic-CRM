//! K6-T4: a recrawl that changes an imported page updates its knowledge
//! item as a new version; an item a person published from a review source
//! is flagged for review instead, and importing the page again replaces it.
//! A person's import makes drafts or publishes, keeps an item's own name, and
//! brings back a page whose item was deleted.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use attome_testapp::TestApp;
use uuid::Uuid;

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

async fn source(app: &TestApp, import_mode: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO webcrawl_target (url, created_by, status, import_mode) \
         VALUES ('https://docs.example.com/', $1, 'completed', $2) RETURNING id",
    )
    .bind(app.admin.id)
    .bind(import_mode)
    .fetch_one(app.db())
    .await
    .unwrap()
}

async fn page(app: &TestApp, target: Uuid, path: &str, text: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO webcrawl_page (target_ref, url_path, status, content, content_hash) \
         VALUES ($1, $2, 'crawled', $3, md5($3)) RETURNING id",
    )
    .bind(target)
    .bind(path)
    .bind(text)
    .fetch_one(app.db())
    .await
    .unwrap()
}

/// What a recrawl does to a page: new text and a new hash.
async fn recrawl(app: &TestApp, page: Uuid, text: &str) {
    sqlx::query("UPDATE webcrawl_page SET content = $2, content_hash = md5($2) WHERE id = $1")
        .bind(page)
        .bind(text)
        .execute(app.db())
        .await
        .unwrap();
}

async fn item_of(app: &TestApp, page: Uuid) -> Uuid {
    sqlx::query_scalar("SELECT imported_data_item_ref FROM webcrawl_page WHERE id = $1")
        .bind(page)
        .fetch_one(app.db())
        .await
        .unwrap()
}

async fn item(app: &TestApp, id: Uuid) -> (Option<String>, Option<f64>, Option<bool>) {
    sqlx::query_as(
        "SELECT text, version::float8, needs_review FROM knowledge_data_item WHERE id = $1",
    )
    .bind(id)
    .fetch_one(app.db())
    .await
    .unwrap()
}

// feature: K6
#[test]
fn changed_page_bumps_version_and_reindexes_one_item() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "review").await;
        let changing = page(&app, target, "/pricing", "Plans start at 10").await;
        let steady = page(&app, target, "/about", "About us").await;

        let result = attome_webcrawl::import::import_pages(
            &app.state,
            &admin,
            target,
            &[changing, steady],
            false,
        )
        .await
        .unwrap();
        assert_eq!(result.imported_count, 2);
        let changed_item = item_of(&app, changing).await;
        let steady_item = item_of(&app, steady).await;
        assert_eq!(item(&app, changed_item).await.1, Some(1.0));

        recrawl(&app, changing, "Plans start at 12").await;
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!(stats.updated, 1, "{stats:?}");
        let (text, version, needs_review) = item(&app, changed_item).await;
        assert_eq!(text.as_deref(), Some("Plans start at 12"));
        assert_eq!(version, Some(2.0));
        assert_eq!(needs_review, Some(false));
        // The unchanged page's item was not touched.
        let (text, version, _) = item(&app, steady_item).await;
        assert_eq!(text.as_deref(), Some("About us"));
        assert_eq!(version, Some(1.0));

        // Nothing changed since: a second sync does nothing.
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!(stats.updated + stats.flagged, 0, "{stats:?}");
    });
}

// feature: K6
#[test]
fn reviewed_item_becomes_needs_review() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "review").await;
        let reviewed = page(&app, target, "/terms", "Terms v1").await;
        attome_webcrawl::import::import_pages(&app.state, &admin, target, &[reviewed], false)
            .await
            .unwrap();
        let reviewed_item = item_of(&app, reviewed).await;
        // A person reviewed and published it.
        sqlx::query("UPDATE knowledge_data_item SET lifecycle = 'published' WHERE id = $1")
            .bind(reviewed_item)
            .execute(app.db())
            .await
            .unwrap();

        recrawl(&app, reviewed, "Terms v2").await;
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!(stats.flagged, 1, "{stats:?}");
        let (text, version, needs_review) = item(&app, reviewed_item).await;
        assert_eq!(
            text.as_deref(),
            Some("Terms v1"),
            "the published text stays"
        );
        assert_eq!(version, Some(1.0));
        assert_eq!(needs_review, Some(true));
        let site = attome_webcrawl::admin::target(&app.state, &admin, target)
            .await
            .unwrap();
        assert_eq!(
            (site.pages_found, site.pages_imported, site.to_review),
            (1, 1, 1)
        );

        // The reviewer imports the page again: the new text replaces it.
        let result =
            attome_webcrawl::import::import_pages(&app.state, &admin, target, &[reviewed], false)
                .await
                .unwrap();
        assert_eq!(result.updated_count, 1);
        let (text, version, needs_review) = item(&app, reviewed_item).await;
        assert_eq!(text.as_deref(), Some("Terms v2"));
        assert_eq!(version, Some(2.0));
        assert_eq!(needs_review, Some(false));
        let site = attome_webcrawl::admin::target(&app.state, &admin, target)
            .await
            .unwrap();
        assert_eq!((site.pages_imported, site.to_review), (1, 0));
    });
}

// feature: K6
#[test]
fn an_automatic_source_imports_its_new_pages_published() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let target = source(&app, "automatic").await;
        let fresh = page(&app, target, "/faq", "Questions").await;
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!(stats.imported, 1, "{stats:?}");
        let lifecycle: Option<String> =
            sqlx::query_scalar("SELECT lifecycle::text FROM knowledge_data_item WHERE id = $1")
                .bind(item_of(&app, fresh).await)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(lifecycle.as_deref(), Some("published"));
    });
}

// feature: K6
#[test]
fn missing_twice_unpublishes_and_duplicate_becomes_alias() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;

        // Two pages with the same text in an automatic source: one item, one alias.
        let target = source(&app, "automatic").await;
        let first = page(&app, target, "/a", "Same words").await;
        let second = page(&app, target, "/b", "Same words").await;
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!((stats.imported, stats.aliased), (1, 1), "{stats:?}");
        let (aliased, original) = if item_of_opt(&app, first).await.is_some() {
            (second, first)
        } else {
            (first, second)
        };
        let alias_of: Option<Uuid> =
            sqlx::query_scalar("SELECT alias_of FROM webcrawl_page WHERE id = $1")
                .bind(aliased)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(alias_of, Some(original));

        // The imported page goes missing from two complete crawls in a row.
        let item = item_of(&app, original).await;
        for (round, retired) in [(1, 0), (2, 1)] {
            let after: chrono::DateTime<chrono::Utc> =
                sqlx::query_scalar("SELECT now() + interval '1 second'")
                    .fetch_one(app.db())
                    .await
                    .unwrap();
            let got = attome_webcrawl::import::retire_missing(&app.state, target, after)
                .await
                .unwrap();
            assert_eq!(got, retired, "round {round}");
        }
        let lifecycle: Option<String> =
            sqlx::query_scalar("SELECT lifecycle::text FROM knowledge_data_item WHERE id = $1")
                .bind(item)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(lifecycle.as_deref(), Some("expired"), "retired, and kept");
    });
}

async fn item_of_opt(app: &TestApp, page: Uuid) -> Option<Uuid> {
    sqlx::query_scalar("SELECT imported_data_item_ref FROM webcrawl_page WHERE id = $1")
        .bind(page)
        .fetch_one(app.db())
        .await
        .unwrap()
}

// feature: K6
#[test]
fn linked_pdf_becomes_scanned_document_and_item() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "review").await;
        let data_source =
            attome_webcrawl::import::ensure_data_source_for_target(&app.state, &admin, target)
                .await
                .unwrap();
        // What the document job and the file pipeline leave behind: a
        // document record, its upload scanned clean, and its text.
        let (document, _) = attome_records::entity_crud::create_record_for(
            &app.state,
            &admin,
            app.admin.id,
            "attome_document",
            serde_json::json!({
                "name": "prices.pdf",
                "entity_name": "knowledge_data_source",
                "record_id": data_source.to_string(),
                "folder": "Web crawl",
            }),
        )
        .await
        .unwrap();
        let session = Uuid::now_v7();
        let key = attome_document::files::final_key(
            "attome_document",
            document,
            "file",
            session,
            "prices.pdf",
        );
        sqlx::query(
            "INSERT INTO upload_session \
               (id, entity_logicalname, record_id, field_logicalname, owner_user_ref, \
                quarantine_key, final_key, declared_filename, declared_content_type, \
                declared_max_size_bytes, actual_size_bytes, actual_content_type, status) \
             VALUES ($1, 'attome_document', $2, 'file', $3, $4, $4, 'prices.pdf', \
                     'application/pdf', 100, 100, 'application/pdf', 'clean')",
        )
        .bind(session)
        .bind(document)
        .bind(app.admin.id)
        .bind(&key)
        .execute(app.db())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO document_text (file_key, format, content_text) VALUES ($1, 'pdf', $2)",
        )
        .bind(&key)
        .bind("Price list 2027")
        .execute(app.db())
        .await
        .unwrap();
        let page: Uuid = sqlx::query_scalar(
            "INSERT INTO webcrawl_page (target_ref, url_path, status, document_ref, \
                document_session_id) \
             VALUES ($1, '/files/prices.pdf', 'document', $2, $3) RETURNING id",
        )
        .bind(target)
        .bind(document)
        .bind(session)
        .fetch_one(app.db())
        .await
        .unwrap();

        let result =
            attome_webcrawl::import::import_pages(&app.state, &admin, target, &[page], false)
                .await
                .unwrap();
        assert_eq!(result.imported_count, 1);
        let (text, _, _) = item(&app, item_of(&app, page).await).await;
        assert_eq!(text.as_deref(), Some("Price list 2027"));
        let file: Option<String> =
            sqlx::query_scalar("SELECT file::text FROM attome_document WHERE id = $1")
                .bind(document)
                .fetch_one(app.db())
                .await
                .unwrap();
        assert_eq!(
            file.as_deref(),
            Some(key.as_str()),
            "the clean file is attached"
        );
    });
}

#[derive(Debug, PartialEq, sqlx::FromRow)]
struct Shown {
    title: Option<String>,
    lifecycle: Option<String>,
    needs_review: Option<bool>,
}

async fn shown(app: &TestApp, id: Uuid) -> Shown {
    sqlx::query_as(
        "SELECT title, lifecycle::text AS lifecycle, needs_review \
           FROM knowledge_data_item WHERE id = $1",
    )
    .bind(id)
    .fetch_one(app.db())
    .await
    .unwrap()
}

async fn call_itself(app: &TestApp, page: Uuid, title: &str) {
    sqlx::query("UPDATE webcrawl_page SET title = $2 WHERE id = $1")
        .bind(page)
        .bind(title)
        .execute(app.db())
        .await
        .unwrap();
}

// feature: K6
#[test]
fn a_chosen_page_becomes_a_draft_or_is_published() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "review").await;
        let hours = page(&app, target, "/hours", "Nine to five").await;
        call_itself(&app, hours, "Opening hours").await;
        let import = async |publish: bool| {
            attome_webcrawl::import::import_pages(&app.state, &admin, target, &[hours], publish)
                .await
                .unwrap()
        };

        assert_eq!(import(false).await.imported_count, 1);
        let item = item_of(&app, hours).await;
        let draft = shown(&app, item).await;
        assert_eq!(draft.title.as_deref(), Some("Opening hours"));
        assert_eq!(draft.lifecycle.as_deref(), Some("draft"));

        // Published without a change of its text: no new version.
        assert_eq!(import(true).await.updated_count, 1);
        assert_eq!(
            shown(&app, item).await.lifecycle.as_deref(),
            Some("published")
        );
        assert_eq!(self::item(&app, item).await.1, Some(1.0));
        assert_eq!(import(true).await.updated_count, 0, "it is published");
    });
}

// regression: "Keep ours" only took the mark off, so that the next crawl
// asked about the same change again.
#[test]
fn a_kept_item_waits_again_only_for_another_change() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "review").await;
        let terms = page(&app, target, "/terms", "Terms v1").await;
        attome_webcrawl::import::import_pages(&app.state, &admin, target, &[terms], true)
            .await
            .unwrap();
        let item = item_of(&app, terms).await;
        let sync = async || {
            attome_webcrawl::import::sync_after_crawl(&app.state, target)
                .await
                .unwrap()
        };

        recrawl(&app, terms, "Terms v2").await;
        assert_eq!(sync().await.flagged, 1);
        attome_webcrawl::import::keep_item(&app.state, &admin, target, terms)
            .await
            .unwrap();
        assert_eq!(shown(&app, item).await.needs_review, Some(false));
        assert_eq!(sync().await.flagged, 0, "the change was decided");
        assert_eq!(
            self::item(&app, item).await.0.as_deref(),
            Some("Terms v1"),
            "our text stays"
        );

        recrawl(&app, terms, "Terms v3").await;
        assert_eq!(sync().await.flagged, 1, "another change asks again");

        // negative: a page that became no item has nothing to keep.
        let loose = page(&app, target, "/loose", "Not taken in").await;
        let refused = attome_webcrawl::import::keep_item(&app.state, &admin, target, loose).await;
        assert!(matches!(refused, Err(attome_types::AppError::NotFound)));
    });
}

// regression: an item took its page's path as its name, over and over, also
// after somebody had given it a better one.
#[test]
fn an_item_keeps_the_name_somebody_gave_it() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "automatic").await;
        let ours = page(&app, target, "/returns", "Two weeks").await;
        let theirs = page(&app, target, "/delivery", "Two days").await;
        call_itself(&app, ours, "Returns").await;
        call_itself(&app, theirs, "Delivery").await;
        attome_webcrawl::import::import_pages(&app.state, &admin, target, &[ours, theirs], false)
            .await
            .unwrap();
        let (ours_item, theirs_item) = (item_of(&app, ours).await, item_of(&app, theirs).await);
        sqlx::query("UPDATE knowledge_data_item SET title = 'Sending things back' WHERE id = $1")
            .bind(ours_item)
            .execute(app.db())
            .await
            .unwrap();

        for (page, text, title) in [
            (ours, "Three weeks", "Returns and refunds"),
            (theirs, "Three days", "Delivery times"),
        ] {
            recrawl(&app, page, text).await;
            call_itself(&app, page, title).await;
        }
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!(stats.updated, 2, "{stats:?}");
        assert_eq!(
            shown(&app, ours_item).await.title.as_deref(),
            Some("Sending things back")
        );
        assert_eq!(
            shown(&app, theirs_item).await.title.as_deref(),
            Some("Delivery times")
        );
    });
}

// regression: a page whose item was deleted could never be taken in again.
#[test]
fn a_page_whose_item_was_deleted_can_be_taken_in_again() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "automatic").await;
        let page = page(&app, target, "/news", "Old news").await;
        attome_webcrawl::import::import_pages(&app.state, &admin, target, &[page], false)
            .await
            .unwrap();
        let first = item_of(&app, page).await;
        sqlx::query("UPDATE knowledge_data_item SET is_active = false WHERE id = $1")
            .bind(first)
            .execute(app.db())
            .await
            .unwrap();
        let stats = attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        assert_eq!(stats.imported, 0, "no crawl brings it back: {stats:?}");

        let again =
            attome_webcrawl::import::import_pages(&app.state, &admin, target, &[page], false)
                .await
                .unwrap();
        assert_eq!(again.imported_count, 1);
        assert_ne!(item_of(&app, page).await, first);
    });
}

// regression: it counted as the same page, which has no item any more.
#[test]
fn a_page_with_the_text_of_a_deleted_item_can_be_taken_in() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let admin = app.state.base.security.resolve(app.admin.id).await.unwrap();
        let target = source(&app, "review").await;
        let old = page(&app, target, "/news", "Same words").await;
        let moved = page(&app, target, "/news/today", "Same words").await;
        let import = async |page: Uuid| {
            attome_webcrawl::import::import_pages(&app.state, &admin, target, &[page], false)
                .await
                .unwrap()
        };
        assert_eq!(import(old).await.imported_count, 1);
        assert_eq!(import(moved).await.aliased_count, 1);
        sqlx::query("UPDATE knowledge_data_item SET is_active = false WHERE id = $1")
            .bind(item_of(&app, old).await)
            .execute(app.db())
            .await
            .unwrap();

        assert_eq!(import(moved).await.imported_count, 1);
        let (text, _, _) = item(&app, item_of(&app, moved).await).await;
        assert_eq!(text.as_deref(), Some("Same words"));
        // The first page is the copy now.
        assert_eq!(import(old).await.aliased_count, 1);
    });
}

// regression: a page the site answers with 404 while something still links to
// it never counted as missing, so its item stayed.
#[test]
fn a_page_the_site_says_is_gone_counts_as_missing() {
    attome_testkit::run_shared(async {
        let Some(app) = TestApp::start().await else {
            return;
        };
        definitions(&app).await;
        let target = source(&app, "automatic").await;
        let gone = page(&app, target, "/old-offer", "Offer").await;
        let slow = page(&app, target, "/slow", "Slow").await;
        attome_webcrawl::import::sync_after_crawl(&app.state, target)
            .await
            .unwrap();
        for (page, fault) in [(gone, "http:404"), (slow, "timeout")] {
            sqlx::query("UPDATE webcrawl_page SET status = 'failed', fault = $2 WHERE id = $1")
                .bind(page)
                .bind(fault)
                .execute(app.db())
                .await
                .unwrap();
        }
        // Both were asked for since: only what the site says counts.
        let before: chrono::DateTime<chrono::Utc> =
            sqlx::query_scalar("SELECT now() - interval '1 hour'")
                .fetch_one(app.db())
                .await
                .unwrap();
        for retired in [0, 1] {
            let got = attome_webcrawl::import::retire_missing(&app.state, target, before)
                .await
                .unwrap();
            assert_eq!(got, retired);
        }
        let state = async |page: Uuid| shown(&app, item_of(&app, page).await).await.lifecycle;
        assert_eq!(state(gone).await.as_deref(), Some("expired"));
        assert_eq!(state(slow).await.as_deref(), Some("published"));
    });
}
