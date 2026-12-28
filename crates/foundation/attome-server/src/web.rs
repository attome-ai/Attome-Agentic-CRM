//! The web app, served by the same process as the API (a Solo install is one
//! binary and PostgreSQL; there is no separate web server to set up).
//!
//! [`serve_web`] answers a `GET`/`HEAD` for any path outside the API
//! (`/api`, a portal's `/{keyword}/api`, `/health`, `/metrics`) from the
//! built web app's directory: the file when it exists, otherwise
//! `index.html` for a path that names no static file (the app's own routes,
//! a link's dotted token included), and the API's ordinary handling for
//! everything else. It reads only files
//! under the root: a path segment that is empty, `.` or `..`, or holds a
//! `\` or `:`, is never joined.
//!
//! `index.html` is sent `no-cache` so a new release is picked up at once;
//! the other files (content-hashed by the build) are cacheable for an hour.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

/// The directory the web app is served from.
#[derive(Debug, Clone)]
pub struct WebRoot(pub Arc<PathBuf>);

/// Whether `path` belongs to the server rather than the web app.
fn is_server_path(path: &str) -> bool {
    path == "/api"
        || path.starts_with("/api/")
        || path.contains("/api/")
        || path.ends_with("/api")
        || path == "/health"
        || path.starts_with("/health/")
        || path == "/metrics"
        || path.starts_with("/.well-known/")
}

/// The file under `root` that `path` names, or `None` when a segment could
/// leave the root.
fn file_for(root: &Path, path: &str) -> Option<PathBuf> {
    let mut file = root.to_path_buf();
    let trimmed = path.trim_start_matches('/');
    if trimmed.is_empty() {
        return Some(root.join("index.html"));
    }
    for segment in trimmed.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.contains('\\')
            || segment.contains(':')
        {
            return None;
        }
        file.push(segment);
    }
    Some(file)
}

/// Whether `path` names a static file, by the endings a web page asks for. A
/// missing one is a 404; any other path belongs to the app. The dot in an
/// emailed link's token (`/pay/<id>.<secret>`) is not a file ending.
fn names_static_file(path: &str) -> bool {
    let last = path.rsplit('/').next().unwrap_or_default();
    let Some((_, ending)) = last.rsplit_once('.') else {
        return false;
    };
    matches!(
        ending.to_ascii_lowercase().as_str(),
        "html"
            | "js"
            | "mjs"
            | "css"
            | "json"
            | "map"
            | "webmanifest"
            | "wasm"
            | "xml"
            | "txt"
            | "svg"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "ico"
            | "mp4"
            | "webm"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "pdf"
            | "csv"
            | "zip"
            | "br"
            | "gz"
            | "php"
            | "asp"
            | "aspx"
            | "env"
    )
}

/// The content type for a file name.
fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        // A browser compiles it while it arrives only with this type.
        Some("wasm") => "application/wasm",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Q21-T2: the nonce one page's inline scripts carry. [`serve_web`] puts it
/// on the `index.html` response; the security headers layer reads it and
/// names it in that response's `script-src`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CspNonce(pub String);

/// A fresh 128-bit nonce, base64.
fn new_nonce() -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(rand::random::<[u8; 16]>())
}

/// `html` with `nonce` on Angular's root element (`ngCspNonce`, which Angular
/// puts on the styles and scripts it adds) and on every `<script>` tag that
/// has none.
fn with_nonce(html: &str, nonce: &str) -> String {
    let html = html.replacen("<app-root", &format!("<app-root ngCspNonce=\"{nonce}\""), 1);
    let mut out = String::with_capacity(html.len() + 64);
    let mut rest = html.as_str();
    while let Some(at) = rest.find("<script") {
        let (before, tag) = rest.split_at(at);
        out.push_str(before);
        let end = tag.find('>').unwrap_or(tag.len());
        let head = &tag[..end];
        if head.contains("nonce=") {
            out.push_str(head);
        } else {
            out.push_str("<script");
            out.push_str(&format!(" nonce=\"{nonce}\""));
            out.push_str(&head["<script".len()..]);
        }
        rest = &tag[end..];
    }
    out.push_str(rest);
    out
}

/// Whether an `Accept-Encoding` value accepts Brotli: a `br` (or `*`) coding
/// whose `q` is not zero. Pure.
fn accepts_brotli(accept_encoding: &str) -> bool {
    accept_encoding.split(',').any(|item| {
        let mut parts = item.split(';');
        let coding = parts.next().unwrap_or("").trim();
        if !(coding.eq_ignore_ascii_case("br") || coding == "*") {
            return false;
        }
        parts
            .filter_map(|param| param.trim().strip_prefix("q="))
            .all(|q| !matches!(q.trim().parse::<f32>(), Ok(q) if q <= 0.0))
    })
}

/// AA14-T6: the build's `<file>.br` (Brotli at quality 11, written by
/// `web/scripts/precompress.mjs`), when the browser accepts it and the build
/// made one. `index.html` never has one: its nonce changes per response.
async fn precompressed(path: &Path) -> Option<Vec<u8>> {
    let mut name = path.file_name()?.to_os_string();
    name.push(".br");
    tokio::fs::read(path.with_file_name(name)).await.ok()
}

async fn file_response(path: &Path, method: &Method, brotli: bool) -> Option<Response> {
    let is_index = path.file_name().is_some_and(|name| name == "index.html");
    let packed = if brotli && !is_index {
        precompressed(path).await
    } else {
        None
    };
    let encoded = packed.is_some();
    let mut bytes = match packed {
        Some(bytes) => bytes,
        None => tokio::fs::read(path).await.ok()?,
    };
    let nonce = is_index.then(new_nonce);
    if let Some(nonce) = &nonce
        && let Ok(html) = std::str::from_utf8(&bytes)
    {
        bytes = with_nonce(html, nonce).into_bytes();
    }
    let cache = if is_index {
        "no-cache"
    } else {
        "public, max-age=3600"
    };
    let body = if *method == Method::HEAD {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    let mut response = (
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(content_type(path)),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static(cache)),
        ],
        body,
    )
        .into_response();
    if encoded {
        // Already encoded: the compression layer leaves a response that
        // names its content-encoding alone.
        let headers = response.headers_mut();
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("br"));
        headers.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    }
    if let Some(nonce) = nonce {
        response.extensions_mut().insert(CspNonce(nonce));
    }
    Some(response)
}

/// E13-T8: where a crawler's `/robots.txt` or `/sitemap.xml` is answered:
/// the content routes for the host it asked (port dropped, lowercased).
/// `None` for any other path or a host with characters a site name cannot
/// have. Pure.
fn crawler_rewrite(path: &str, host: Option<&str>) -> Option<String> {
    let route = match path {
        "/robots.txt" => "/api/v1/content/robots",
        "/sitemap.xml" => "/api/v1/content/sitemap",
        _ => return None,
    };
    let host = host?.split(':').next()?.trim().to_ascii_lowercase();
    let ok = !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-');
    ok.then(|| format!("{route}?site={host}"))
}

/// The middleware: the web app for its own paths, the API for the rest.
pub async fn serve_web(State(root): State<WebRoot>, mut request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    // E13-T8: with no file of that name in the app, a crawler's robots.txt
    // and sitemap come from the content routes for the requested site.
    if (method == Method::GET || method == Method::HEAD)
        && let Some(target) = crawler_rewrite(
            &path,
            request
                .headers()
                .get(axum::http::header::HOST)
                .and_then(|h| h.to_str().ok()),
        )
    {
        let static_file = match file_for(&root.0, &path) {
            Some(file) => tokio::fs::metadata(&file)
                .await
                .is_ok_and(|meta| meta.is_file()),
            None => false,
        };
        if !static_file && let Ok(uri) = target.parse() {
            *request.uri_mut() = uri;
            return next.run(request).await;
        }
    }
    if !(method == Method::GET || method == Method::HEAD) || is_server_path(&path) {
        return next.run(request).await;
    }
    let Some(file) = file_for(&root.0, &path) else {
        return next.run(request).await;
    };
    let brotli = request
        .headers()
        .get(header::ACCEPT_ENCODING)
        .and_then(|value| value.to_str().ok())
        .is_some_and(accepts_brotli);
    let is_file = tokio::fs::metadata(&file)
        .await
        .is_ok_and(|meta| meta.is_file());
    if is_file && let Some(response) = file_response(&file, &method, brotli).await {
        return response;
    }
    // An app route gets the app; a missing static file falls through to the
    // API's 404.
    if !names_static_file(&path)
        && let Some(response) = file_response(&root.0.join("index.html"), &method, brotli).await
    {
        return response;
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Q21-T2: a page gets a fresh nonce on its root element and on each
    /// script without one.
    #[test]
    fn csp_nonce_is_put_on_the_page() {
        let html = r#"<html><head><script>boot()</script><script nonce="x" src="a.js"></script></head><body><app-root></app-root><script src="main.js"></script></body></html>"#;
        let page = with_nonce(html, "N1");
        assert!(page.contains(r#"<app-root ngCspNonce="N1">"#), "{page}");
        assert!(
            page.contains(r#"<script nonce="N1">boot()</script>"#),
            "{page}"
        );
        assert!(page.contains(r#"<script nonce="x" src="a.js">"#), "{page}");
        assert!(
            page.contains(r#"<script nonce="N1" src="main.js">"#),
            "{page}"
        );
        let (a, b) = (new_nonce(), new_nonce());
        assert_ne!(a, b);
        assert_eq!(a.len(), 24, "16 bytes, base64");
    }

    /// AA14-T6: which `Accept-Encoding` values take the build's `.br` file.
    #[test]
    fn brotli_is_taken_only_when_accepted() {
        assert!(accepts_brotli("gzip, deflate, br, zstd"));
        assert!(accepts_brotli("BR;q=0.5"));
        assert!(accepts_brotli("*"));
        assert!(!accepts_brotli("gzip, deflate"));
        assert!(!accepts_brotli("br;q=0"));
        assert!(!accepts_brotli("br;q=0.0, gzip"));
        assert!(!accepts_brotli("brotli"));
        assert!(!accepts_brotli(""));
    }

    /// AA14-T6: a hashed file with a `.br` beside it goes out as that file,
    /// encoded, to a browser that accepts Brotli, and as itself otherwise;
    /// `index.html` never takes one.
    #[tokio::test]
    async fn the_build_brotli_file_is_served_when_accepted() {
        let dir = std::env::temp_dir().join(format!("attome-web-br-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        std::fs::write(dir.join("main-X.js"), b"plain").expect("write");
        std::fs::write(dir.join("main-X.js.br"), b"packed").expect("write");
        std::fs::write(dir.join("index.html"), b"<app-root></app-root>").expect("write");
        std::fs::write(dir.join("index.html.br"), b"stale").expect("write");

        let body = |r: Response| async move {
            axum::body::to_bytes(r.into_body(), 1024)
                .await
                .expect("body")
                .to_vec()
        };
        let js = dir.join("main-X.js");
        let r = file_response(&js, &Method::GET, true).await.expect("file");
        assert_eq!(
            r.headers()
                .get(header::CONTENT_ENCODING)
                .map(|v| v.as_bytes()),
            Some(&b"br"[..])
        );
        assert_eq!(
            r.headers().get(header::VARY).map(|v| v.as_bytes()),
            Some(&b"accept-encoding"[..])
        );
        assert_eq!(
            r.headers().get(header::CONTENT_TYPE).map(|v| v.as_bytes()),
            Some(&b"text/javascript; charset=utf-8"[..])
        );
        assert_eq!(body(r).await, b"packed");

        let r = file_response(&js, &Method::GET, false).await.expect("file");
        assert!(r.headers().get(header::CONTENT_ENCODING).is_none());
        assert_eq!(body(r).await, b"plain");

        let r = file_response(&dir.join("index.html"), &Method::GET, true)
            .await
            .expect("index");
        assert!(r.headers().get(header::CONTENT_ENCODING).is_none());
        assert!(
            String::from_utf8(body(r).await)
                .expect("utf-8")
                .contains("ngCspNonce")
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn crawler_files_go_to_the_content_routes() {
        assert_eq!(
            crawler_rewrite("/robots.txt", Some("WWW.Example.sa:443")).as_deref(),
            Some("/api/v1/content/robots?site=www.example.sa")
        );
        assert_eq!(
            crawler_rewrite("/sitemap.xml", Some("shop.example.com")).as_deref(),
            Some("/api/v1/content/sitemap?site=shop.example.com")
        );
        assert_eq!(crawler_rewrite("/robots.txt", None), None);
        assert_eq!(crawler_rewrite("/robots.txt", Some("bad host&x=1")), None);
        assert_eq!(crawler_rewrite("/index.html", Some("example.com")), None);
    }

    #[test]
    fn server_paths_are_left_to_the_api() {
        for path in [
            "/api",
            "/api/v1/x",
            "/acme/api/v1/records",
            "/health",
            "/health/ready",
            "/metrics",
        ] {
            assert!(is_server_path(path), "{path}");
        }
        for path in [
            "/",
            "/login",
            "/model/forms/1",
            "/main-ABC.js",
            "/assets/i18n/ar.json",
        ] {
            assert!(!is_server_path(path), "{path}");
        }
    }

    #[test]
    fn a_path_never_leaves_the_root() {
        let root = Path::new("/srv/web");
        assert_eq!(file_for(root, "/"), Some(root.join("index.html")));
        assert_eq!(file_for(root, "/a/b.js"), Some(root.join("a").join("b.js")));
        assert_eq!(file_for(root, "/../etc/passwd"), None);
        assert_eq!(file_for(root, "/a//b"), None);
        assert_eq!(file_for(root, "/a/./b"), None);
        assert_eq!(file_for(root, "/..\\x"), None);
        assert_eq!(file_for(root, "/C:/x"), None);
    }

    // regression: see `the_app_is_served_and_its_routes_fall_back_to_index`.
    #[test]
    fn only_a_known_ending_names_a_static_file() {
        for path in ["/main-ABC.js", "/a/Logo.PNG", "/robots.txt", "/x/y.woff2"] {
            assert!(names_static_file(path), "{path}");
        }
        for path in [
            "/",
            "/xrm/dashboard",
            "/pay/0192.a1b2c3",
            "/quote/id.secret-with_dash",
            "/guide/v1.2",
            "/a.js/page",
        ] {
            assert!(!names_static_file(path), "{path}");
        }
    }

    #[test]
    fn content_types_follow_the_extension() {
        assert_eq!(
            content_type(Path::new("main.js")),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(
            content_type(Path::new("index.HTML")),
            "text/html; charset=utf-8"
        );
        assert_eq!(content_type(Path::new("part.wasm")), "application/wasm");
        assert_eq!(content_type(Path::new("blob")), "application/octet-stream");
    }

    #[tokio::test]
    async fn the_app_is_served_and_its_routes_fall_back_to_index() {
        use axum::Router;
        use axum::routing::get;
        use tower::ServiceExt;

        let dir = std::env::temp_dir().join(format!("attome-web-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<html>app</html>").unwrap();
        std::fs::write(dir.join("main.js"), "console.log(1)").unwrap();
        let app = Router::new()
            .route("/api/v1/ping", get(|| async { "pong" }))
            .layer(axum::middleware::from_fn_with_state(
                WebRoot(Arc::new(dir.clone())),
                serve_web,
            ));
        let get_body = |uri: &'static str| {
            let app = app.clone();
            async move {
                let response = app
                    .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                    .await
                    .unwrap();
                let status = response.status();
                let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
                    .await
                    .unwrap();
                (status, String::from_utf8_lossy(&bytes).into_owned())
            }
        };
        assert_eq!(
            get_body("/").await,
            (StatusCode::OK, "<html>app</html>".into())
        );
        assert_eq!(get_body("/main.js").await.1, "console.log(1)");
        assert_eq!(get_body("/model/forms/1").await.1, "<html>app</html>");
        assert_eq!(get_body("/api/v1/ping").await.1, "pong");
        assert_eq!(get_body("/missing.js").await.0, StatusCode::NOT_FOUND);
        // regression: an emailed payment or quote link opened as plain JSON,
        // because the dot in its token read as a file ending.
        for link in [
            "/pay/01a29e8a-0f54-7c1c-9f0e-3f4d5a6b7c8d.Zk3vQ1tqk0d8m2n4p6r8s0u2w4y6A8C0E2G4I6K8M0O",
            "/quote/01a29e8a-0f54-7c1c-9f0e-3f4d5a6b7c8d.Zk3vQ1tqk0d8m2n4p6r8s0u2w4y6A8C0E2G4I6K8M0O",
            "/book/manage/01a29e8a-0f54-7c1c-9f0e-3f4d5a6b7c8d.Zk3vQ1tq",
            "/guide/release-2.1",
        ] {
            assert_eq!(
                get_body(link).await,
                (StatusCode::OK, "<html>app</html>".into()),
                "{link}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
