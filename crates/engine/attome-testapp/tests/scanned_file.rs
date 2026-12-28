//! A file is found by what is written in it, also where only a picture says it.
//!
//! The file goes in as a user's does: the upload, the virus scan and the jobs
//! behind them, each called here when its turn comes. The virus scanner and the
//! model that reads pictures are stand-ins on this machine, and the files are
//! kept in a folder.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::sync::Arc;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};

use attome_document::{files_scan, picture_text, text_extract};
use attome_testapp::TestApp;
use attome_testapp::search::{BOTH, indexed, search, titles};
use axum::extract::{Json, State};
use axum::http::{Method, StatusCode};
use axum::routing::{get, post};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

const TITLE: &str = "Agreement of 3 May";

/// Two pages. The second is a picture.
const AGREEMENT: &str = "%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 595 842] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Contents 5 0 R /Resources << /Font << /F1 6 0 R >> >> >> endobj
4 0 obj << /Type /Page /Parent 2 0 R /Contents 7 0 R /Resources << /XObject << /Im1 8 0 R >> >> >> endobj
5 0 obj << /Length 74 >> stream
BT /F1 12 Tf 72 720 Td (The supplier looks after the cooling plant.) Tj ET
endstream endobj
6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
7 0 obj << /Length 30 >> stream
q 595 0 0 842 0 0 cm /Im1 Do Q
endstream endobj
8 0 obj << /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 9 >> stream
00ffff00>
endstream endobj
trailer << /Root 1 0 R >>
%%EOF
";

/// What the model says is on the second page.
const SECOND_PAGE: &str = "# Spare parts

| Part | Order code | Price in dinars |
|---|---|---|
| Axial fan | FN-3108 | 118.500 |
| Expansion valve | EV-2207 | 36.250 |
| Drain pump | DP-1190 | 42.000 |
| Door heater | DH-0415 | 19.750 |
| Control board | CB-7752 | 264.000 |

These prices hold for twelve months from the start of the agreement. A part that is needed at \
once is taken from the store of the supplier in Hidd and is charged with the next invoice. \
Parts that fail within ninety days are replaced free of charge, together with the work.";

/// The model that reads pictures.
struct Model {
    /// How it answers when it is given one. With 503 it is not there at all.
    status: AtomicU16,
    /// How often it was given one.
    asked: AtomicUsize,
}

impl Model {
    fn now(&self, status: StatusCode) {
        self.status.store(status.as_u16(), Ordering::SeqCst);
    }

    fn status(&self) -> StatusCode {
        StatusCode::from_u16(self.status.load(Ordering::SeqCst)).unwrap()
    }
}

/// Starts it, not there yet; gives its address too.
async fn model() -> (Arc<Model>, String) {
    async fn models(State(model): State<Arc<Model>>) -> StatusCode {
        match model.status() {
            StatusCode::SERVICE_UNAVAILABLE => StatusCode::SERVICE_UNAVAILABLE,
            _ => StatusCode::OK,
        }
    }
    async fn read(
        State(model): State<Arc<Model>>,
        Json(question): Json<Value>,
    ) -> (StatusCode, Json<Value>) {
        let picture = &question["messages"][0]["content"][1]["image_url"]["url"];
        let picture = picture.as_str().unwrap_or_default();
        assert!(
            picture.starts_with("data:image/png;base64,iVBOR"),
            "{question}"
        );
        model.asked.fetch_add(1, Ordering::SeqCst);
        let answer = json!({ "choices": [{ "message": { "content": SECOND_PAGE } }] });
        (model.status(), Json(answer))
    }
    let model = Arc::new(Model {
        status: AtomicU16::new(503),
        asked: AtomicUsize::new(0),
    });
    let router = axum::Router::new()
        .route("/v1/models", get(models))
        .route("/v1/chat/completions", post(read))
        .with_state(model.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await });
    (model, format!("http://{address}/v1"))
}

/// A virus scanner that finds nothing in any file.
async fn scanner() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move {
        while let Ok((mut file, _)) = listener.accept().await {
            file.read_exact(&mut [0; b"zINSTREAM\0".len()])
                .await
                .unwrap();
            while let Ok(length @ 1..) = file.read_u32().await {
                file.read_exact(&mut vec![0; length as usize])
                    .await
                    .unwrap();
            }
            file.write_all(b"stream: OK\0").await.unwrap();
        }
    });
    address
}

async fn created(app: &TestApp, entity: &str, body: Value) -> String {
    let path = format!("/api/v1/{entity}");
    let (status, answer) = app.request(Method::POST, &path, Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{path}: {answer}");
    answer["id"].as_str().expect("an id").to_owned()
}

/// Uploads the agreement for a field of a record, as the browser does, and gives
/// the upload and the key of its file.
async fn upload(app: &TestApp, record: &str, field: &str) -> (Uuid, String) {
    let sessions = format!("{record}/files/{field}/upload-session");
    let file = json!({
        "filename": "agreement.pdf",
        "content_type": "application/pdf",
        "declared_size_bytes": AGREEMENT.len(),
    });
    let (status, session) = app.request(Method::POST, &sessions, Some(file)).await;
    assert_eq!(status, StatusCode::OK, "{session}");
    let link = session["upload_url"].as_str().expect("a link");
    let bytes = AGREEMENT.as_bytes().to_vec();
    let (status, answer) = app.request_public(Method::PUT, link, &[], bytes).await;
    assert_eq!(status, StatusCode::OK, "{answer}");

    let session = session["session_id"].as_str().expect("a session");
    let path = format!("{sessions}/{session}");
    let done = format!("{path}/finalize");
    let (status, answer) = app.request(Method::POST, &done, Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    let session: Uuid = session.parse().unwrap();
    files_scan::process(&app.state, session)
        .await
        .expect("the virus scan");
    let (_, scanned) = app.request(Method::GET, &path, None).await;
    assert_eq!(scanned["status"], "clean", "{scanned}");
    (
        session,
        scanned["final_key"].as_str().expect("a key").to_owned(),
    )
}

/// Fails unless a person and the assistant find the agreement by `query`, and
/// see `shown` and the page it is on. Without `shown` neither may find it.
async fn check(app: &TestApp, query: &str, shown: Option<(&str, Option<i32>)>) {
    indexed(app).await;
    for who in BOTH {
        let answer = search(app, who, &app.admin, query).await;
        let Some((text, page)) = shown else {
            // Records with one of the words may still be offered.
            assert!(
                !titles(&answer).contains(&TITLE),
                "{who:?}: {query}: {answer}"
            );
            continue;
        };
        assert_eq!(titles(&answer), [TITLE], "{who:?}: {query}: {answer}");
        let passage = &answer["items"][0]["passages"][0];
        assert!(
            passage["text"].as_str().unwrap().contains(text),
            "{who:?}: {query}: {answer}"
        );
        assert_eq!(passage["page"], json!(page), "{who:?}: {query}: {answer}");
    }
}

async fn run(app: &TestApp, change: &'static str) {
    sqlx::query(change).execute(app.db()).await.unwrap();
}

/// As on a new installation, PostgreSQL still takes both queues for empty. It
/// plans for that, and may look for the next one again at every row: one must be
/// taken all the same, and not all of them.
const TAKEN_FOR_EMPTY: &str = "SELECT pg_restore_relation_stats('schemaname', schemaname::text, \
            'relname', relname::text, 'relpages', 1, 'reltuples', 0::real) \
       FROM pg_stat_user_tables WHERE relname IN ('document_picture_page', 'upload_session')";

/// The tries of the page that waits, and whether it is due.
async fn waiting(app: &TestApp) -> Vec<(i32, i16, bool)> {
    sqlx::query_as(
        "SELECT page, tries, try_after <= NOW() FROM document_picture_page WHERE done_at IS NULL",
    )
    .fetch_all(app.db())
    .await
    .unwrap()
}

// feature: A25
#[test]
fn a_scanned_page_is_found_by_what_is_written_on_it() {
    attome_testkit::run_shared(async {
        let (model, address) = model().await;
        let clamd = scanner().await;
        let folder = std::env::temp_dir().join(format!("attome-files-{}", Uuid::now_v7()));
        let Some(app) = TestApp::start_with(|config| {
            config.storage.backend = attome_config::StorageBackend::Local;
            config.storage.local.path = folder.display().to_string();
            config.storage.local.url_signing_key = "5f".repeat(32).into();
            config.storage.clamd_address = clamd;
            config.inference.ocr.base_url = address;
            config.inference.ocr.model = "reader".to_owned();
        })
        .await
        else {
            return;
        };
        app.install_packs(&["crm"]).await;
        let account = json!({ "name": "Harbour Cold Store" });
        let account = created(&app, "account", account).await;
        let document = json!({
            "name": TITLE, "entity_name": "account", "record_id": account, "folder": "/",
        });
        let document = created(&app, "attome_document", document).await;
        let document = format!("/api/v1/attome_document/{document}");
        let (session, key) = upload(&app, &document, "file").await;
        let (_, now) = app.request(Method::GET, &document, None).await;
        let version = format!("\"{}\"", now["row_version"]);
        let headers = [("if-match", version.as_str())];
        let file = Some(json!({ "file": key }));
        let (status, answer) = app
            .request_with(Method::PATCH, &document, &headers, file)
            .await;
        assert_eq!(status, StatusCode::OK, "{answer}");
        let read_pictures = async || picture_text::process(&app.state).await.unwrap();

        // The first page is read at once, and alone it is too short to have
        // its number shown. The second waits for the model.
        text_extract::process(&app.state, session).await.unwrap();
        let first = "looks after the cooling plant";
        check(&app, first, Some(("the cooling plant", None))).await;
        check(&app, "drain pump", None).await;
        assert_eq!(read_pictures().await, 0);
        assert_eq!(waiting(&app).await, [(2, 0, true)], "no page is blamed");
        assert_eq!(model.asked.load(Ordering::SeqCst), 0);

        // It refuses the page, which is tried again later.
        model.now(StatusCode::BAD_REQUEST);
        assert_eq!(read_pictures().await, 0);
        assert_eq!(waiting(&app).await, [(2, 1, false)]);
        assert_eq!(read_pictures().await, 0);
        assert_eq!(model.asked.load(Ordering::SeqCst), 1, "not yet");

        // It reads it, and a price is shown under the names of the columns. The
        // page before it, whose file the store does not give, waits longer.
        model.now(StatusCode::OK);
        for change in [
            "INSERT INTO document_picture_page (file_key, page, format) VALUES ('a//b', 7, 'pdf')",
            "UPDATE document_picture_page SET try_after = NOW() - INTERVAL '1 minute' WHERE page = 2",
            TAKEN_FOR_EMPTY,
        ] {
            run(&app, change).await;
        }
        assert_eq!(read_pictures().await, 1);
        assert_eq!(waiting(&app).await, [(7, 1, false)]);
        run(
            &app,
            "DELETE FROM document_picture_page WHERE file_key = 'a//b'",
        )
        .await;
        let prices = "Part | Order code | Price in dinars\n";
        let row = "Drain pump | DP-1190 | 42.000";
        let clause = "replaced free of charge";
        check(&app, "drain pump", Some((prices, Some(2)))).await;
        check(&app, "DP-1190", Some((row, Some(2)))).await;
        check(&app, clause, Some((clause, Some(2)))).await;
        check(&app, first, Some(("the cooling plant", Some(1)))).await;

        // A better reader of files does not need the model again, and is not
        // stopped by a file the store does not give.
        upload(&app, &document, "file").await;
        for change in [
            "UPDATE upload_session SET final_key = 'a//b', text_version = 0, \
                                       updated_at = NOW() - INTERVAL '1 hour' \
              WHERE id = (SELECT id FROM upload_session ORDER BY id DESC LIMIT 1)",
            "UPDATE upload_session SET text_version = 0, updated_at = NOW() - INTERVAL '1 hour' \
              WHERE final_key <> 'a//b'",
            TAKEN_FOR_EMPTY,
        ] {
            run(&app, change).await;
        }
        assert_eq!(text_extract::read_again(&app.state).await.unwrap(), 1);
        let left: Vec<(i16, bool)> = sqlx::query_as(
            "SELECT text_tries, text_try_after > NOW() FROM upload_session WHERE text_version = 0",
        )
        .fetch_all(app.db())
        .await
        .unwrap();
        assert_eq!(left, [(1, true)]);
        assert_eq!(read_pictures().await, 0);
        assert_eq!(model.asked.load(Ordering::SeqCst), 2);
        check(&app, "drain pump", Some((prices, Some(2)))).await;

        // Search never shows what a sensitive field holds, so no model reads it.
        let entity = format!("paper_{}", &Uuid::now_v7().simple().to_string()[20..]);
        let made = json!({ "logicalname": entity, "name": entity });
        let made = created(&app, "admin/entities", made).await;
        for field in [
            json!({ "logicalname": "title", "name": "title", "field_type": "text" }),
            json!({
                "logicalname": "scan", "name": "scan", "field_type": "file", "is_sensitive": true,
            }),
        ] {
            created(&app, &format!("admin/entities/{made}/fields"), field).await;
        }
        let paper = created(&app, &entity, json!({ "title": "Passport" })).await;
        let (session, _) = upload(&app, &format!("/api/v1/{entity}/{paper}"), "scan").await;
        text_extract::process(&app.state, session).await.unwrap();
        assert_eq!(waiting(&app).await, []);

        // With the document goes all that was read in its file.
        let path = format!("{document}/hard-delete");
        let (status, answer) = app.request(Method::DELETE, &path, None).await;
        assert_eq!(status, StatusCode::NO_CONTENT, "{answer}");
        check(&app, "drain pump", None).await;
        let left: i64 = sqlx::query_scalar(
            "SELECT (SELECT COUNT(*) FROM document_text WHERE file_key = $1) \
                  + (SELECT COUNT(*) FROM document_picture_page WHERE file_key = $1)",
        )
        .bind(&key)
        .fetch_one(app.db())
        .await
        .unwrap();
        assert_eq!(left, 0);
        std::fs::remove_dir_all(&folder).unwrap();
    });
}
