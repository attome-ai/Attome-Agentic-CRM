//! Y10-T5: `/api/v1/admin/extensions`, publishing, versioning, rolling back
//! and switching off extensions (WebAssembly modules run by
//! `attome-extension`).
//!
//! - `POST /api/v1/admin/extensions` uploads a version: `{name, module_base64,
//!   manifest}`. The module must compile in the extension runtime and the
//!   manifest's grants must be well formed; the module goes to the file
//!   store (`extensions/<name>/<version>.wasm`) and the row starts `draft`.
//!   The administrator uploading it approves its grants (Z10's two-person
//!   approval of grants comes with extension upload to the admin screens).
//! - `POST .../{name}/versions/{version}/publish` publishes that version,
//!   superseding the one published before; publishing an older version is a
//!   rollback.
//! - `POST .../{name}/off` switches every version of the extension off at
//!   once. [`published`] reads the status from the database on every call,
//!   so the switch takes effect on every node immediately.
//! - `GET` lists the versions.
//!
//! All need the automation administration area; the writes are audited.
//!
//! AE2-T4: each run's answer carries the memory it held and, when it
//! failed, the place in the extension's source it stopped at (read from its
//! error by `attome_extension::source_location`). `GET .../{name}/runs/live`
//! streams the extension's new runs as Server-Sent Events while the
//! extensions screen tails it.

use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_audit::{AuditOperation, audit_service};
use attome_core::EngineState;
use attome_server::authz::{Authorized, Privilege, area};
use attome_storage::object_store::{ObjectStoreExt, path::Path as ObjectPath};
use attome_types::{AppError, ErrorResponse, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post},
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

/// The largest module accepted, in bytes.
pub const MAX_MODULE_BYTES: usize = 10 * 1024 * 1024;

/// One version of an extension.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct ExtensionVersion {
    pub id: Uuid,
    pub name: String,
    pub version: i32,
    pub module_sha256: String,
    #[schema(value_type = Object)]
    pub manifest: Value,
    /// `draft`, `published`, `superseded` or `off`.
    pub status: String,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub published_at: Option<chrono::DateTime<chrono::Utc>>,
}

/// An uploaded version.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UploadExtension {
    pub name: String,
    /// The compiled WebAssembly module, base64.
    pub module_base64: String,
    /// The grants: `{entities, secrets, hosts}`.
    #[schema(value_type = Object)]
    pub manifest: Value,
}

const COLUMNS: &str =
    "id, name, version, module_sha256, manifest, status, created_at, published_at";

fn name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// The published version of `name`, if it is published and not off.
pub async fn published(
    db: &attome_db::DbPool,
    name: &str,
) -> Result<Option<ExtensionVersion>, AppError> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM extension WHERE name = $1 AND status = 'published'"
    ))
    .bind(name)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)
}

async fn audit(
    state: &EngineState,
    actor: Uuid,
    op: AuditOperation,
    what: String,
) -> Result<(), AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    write_security_event(
        &mut tx,
        &audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            op,
            actor,
            "extension",
            None,
        )
        .named("extension.change")
        .comment(what),
    )
    .await?;
    attome_db::tx::commit(tx).await
}

/// List extension versions
///
/// Every extension version: its hook, status and when it was published.
#[utoipa::path(
    get,
    path = "/api/v1/admin/extensions",
    operation_id = "list_extensions",
    tag = "admin",
    responses(
        (status = 200, description = "Every version, by name and newest first", body = PaginatedResponse<ExtensionVersion>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Automation>>,
) -> Result<Json<PaginatedResponse<ExtensionVersion>>, AppError> {
    let items: Vec<ExtensionVersion> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM extension ORDER BY name, version DESC LIMIT 1000"
    ))
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let total = items.len() as i64;
    Ok(Json(PaginatedResponse::new(items, total, 1, total.max(1))))
}

/// Upload an extension version
///
/// Y10-T5: the module must compile in the extension runtime and the
/// manifest's grants must be well formed. Stored as the next version, in
/// draft. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/extensions",
    operation_id = "upload_extension",
    tag = "admin",
    request_body = UploadExtension,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Create)])))),
    responses(
        (status = 201, description = "The stored version", body = ExtensionVersion),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "A bad name, a module that does not compile, or bad grants", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn upload(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Automation>>,
    Json(body): Json<UploadExtension>,
) -> Result<(StatusCode, Json<ExtensionVersion>), AppError> {
    if !name_ok(&body.name) {
        return Err(AppError::Validation(
            "name is a lower-case identifier of at most 63 characters".into(),
        ));
    }
    let module = base64::engine::general_purpose::STANDARD
        .decode(body.module_base64.trim())
        .map_err(|_| AppError::Validation("module_base64 is not base64".into()))?;
    if module.is_empty() || module.len() > MAX_MODULE_BYTES {
        return Err(AppError::Validation(format!(
            "the module is 1 byte to {MAX_MODULE_BYTES} bytes"
        )));
    }
    let grants: attome_extension::Grants = serde_json::from_value(body.manifest.clone())
        .map_err(|e| AppError::Validation(format!("the manifest: {e}")))?;
    // M17-T1: a schedule's cron expression and time zone must parse.
    if let Some(schedule) = &grants.schedule {
        attome_jobs::schedule::Schedule::cron(&schedule.cron, &schedule.timezone)
            .map_err(|e| AppError::Validation(format!("the manifest's schedule: {e}")))?;
    }
    let problems = attome_extension::grants::check(&grants);
    if !problems.is_empty() {
        return Err(AppError::Validation(format!(
            "the manifest: {}",
            problems.join("; ")
        )));
    }
    // Compiling is CPU work: off the async workers.
    let to_compile = module.clone();
    tokio::task::spawn_blocking(move || {
        attome_extension::Runtime::shared()
            .and_then(|rt| rt.compile(&to_compile))
            .map(|_| ())
    })
    .await
    .map_err(AppError::internal)?
    .map_err(|e| AppError::Validation(e.to_string()))?;

    let sha = hex::encode(Sha256::digest(&module));
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    // Two uploads racing for one number: the second meets the unique
    // (name, version) and is answered 409 to retry.
    let version: i32 =
        sqlx::query_scalar("SELECT COALESCE(max(version), 0) + 1 FROM extension WHERE name = $1")
            .bind(&body.name)
            .fetch_one(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    let key = format!("extensions/{}/{version}.wasm", body.name);
    let path = ObjectPath::parse(&key).map_err(AppError::internal)?;
    state
        .base
        .storage
        .store()
        .put(&path, module.into())
        .await
        .map_err(AppError::internal)?;
    let row: ExtensionVersion = sqlx::query_as(&format!(
        "INSERT INTO extension (name, version, module_key, module_sha256, manifest, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING {COLUMNS}"
    ))
    .bind(&body.name)
    .bind(version)
    .bind(&key)
    .bind(&sha)
    .bind(&body.manifest)
    .bind(ctx.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        if attome_db::is_unique_violation(&e) {
            AppError::Conflict("another version was uploaded at the same time; upload again")
        } else {
            AppError::internal(e)
        }
    })?;
    attome_db::tx::commit(tx).await?;
    audit(
        &state,
        ctx.user_id,
        AuditOperation::Create,
        format!("extension {} version {version} uploaded", body.name),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// Publish an extension version
///
/// Y10-T5: that version becomes the one that runs; the one published
/// before is superseded. Publishing an older version rolls back. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/extensions/{name}/versions/{version}/publish",
    operation_id = "publish_extension",
    tag = "admin",
    params(
        ("name" = String, Path, description = "The extension"),
        ("version" = i32, Path, description = "The version to publish"),
    ),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
    responses(
        (status = 200, description = "The published version", body = ExtensionVersion),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such version", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn publish(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Automation>>,
    Path((name, version)): Path<(String, i32)>,
) -> Result<Json<ExtensionVersion>, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    // The partial unique index keeps one published version; a racing publish
    // of the same name meets it and is answered 409.
    sqlx::query(
        "UPDATE extension SET status = 'superseded' WHERE name = $1 AND status = 'published'",
    )
    .bind(&name)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let row: Option<ExtensionVersion> = sqlx::query_as(&format!(
        "UPDATE extension SET status = 'published', published_at = now() \
          WHERE name = $1 AND version = $2 RETURNING {COLUMNS}"
    ))
    .bind(&name)
    .bind(version)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| {
        if attome_db::is_unique_violation(&e) {
            AppError::Conflict("another version was published at the same time")
        } else {
            AppError::internal(e)
        }
    })?;
    let Some(row) = row else {
        return Err(AppError::NotFound);
    };
    attome_db::tx::commit(tx).await?;
    audit(
        &state,
        ctx.user_id,
        AuditOperation::Update,
        format!("extension {name} version {version} published"),
    )
    .await?;
    Ok(Json(row))
}

/// Switch an extension off
///
/// Y10-T5: every version of the extension stops running at once, on every
/// node (the runtime reads the status on every call). Publish a version to
/// switch it on again. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/extensions/{name}/off",
    operation_id = "switch_off_extension",
    tag = "admin",
    params(("name" = String, Path, description = "The extension")),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
    responses(
        (status = 204, description = "Off"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such extension", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn switch_off(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Automation>>,
    Path(name): Path<String>,
) -> Result<StatusCode, AppError> {
    let changed = sqlx::query(
        "UPDATE extension SET status = 'off' WHERE name = $1 AND status IN ('published', 'draft', 'superseded')",
    )
    .bind(&name)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .rows_affected();
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM extension WHERE name = $1)")
            .bind(&name)
            .fetch_one(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    if !exists {
        return Err(AppError::NotFound);
    }
    tracing::warn!(extension = %name, versions = changed, "extension switched off");
    audit(
        &state,
        ctx.user_id,
        AuditOperation::Update,
        format!("extension {name} switched off"),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Y10-T6: one run of an extension, as logged.
#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct ExtensionRun {
    pub id: Uuid,
    pub version: i32,
    pub started_at: chrono::DateTime<chrono::Utc>,
    pub duration_ms: i32,
    pub fuel_used: i64,
    pub ok: bool,
    pub error: Option<String>,
    /// `[{level, message}]`, secrets masked. A WASI module's standard error
    /// (a Javy module's `console.log`) comes as level `output`.
    #[schema(value_type = Object)]
    pub logs: Value,
    pub is_test: bool,
    /// AE2-T4: the most linear memory the run held, in bytes (0 for a run
    /// logged before it was measured).
    pub memory_peak_bytes: i64,
    /// AE2-T4: where in the extension's source a failed run stopped, when
    /// its error names a place of the extension's own.
    #[sqlx(skip)]
    pub error_at: Option<SourcePlace>,
}

/// AE2-T4: a place in an extension's source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct SourcePlace {
    pub file: String,
    pub line: u32,
    pub column: Option<u32>,
}

impl ExtensionRun {
    /// The run with `error_at` read from its error.
    fn placed(mut self) -> Self {
        self.error_at = self
            .error
            .as_deref()
            .and_then(attome_extension::source_location)
            .map(|place| SourcePlace {
                file: place.file,
                line: place.line,
                column: place.column,
            });
        self
    }
}

/// The columns of an [`ExtensionRun`].
const RUN_COLUMNS: &str =
    "id, version, started_at, duration_ms, fuel_used, ok, error, logs, is_test, memory_peak_bytes";

/// Y10-T6: logs one run of `name`'s `version`: its cost, result and log
/// lines, each line with every value of `secrets` masked before it is
/// written. AE2-T4: the cost's standard error lines follow `logs` as level
/// `output`, masked the same way, and its peak memory is kept.
#[allow(clippy::too_many_arguments)]
pub async fn record_run(
    db: &attome_db::DbPool,
    name: &str,
    version: i32,
    cost: &attome_extension::CallCost,
    error: Option<&str>,
    logs: &[(attome_extension::Level, String)],
    secrets: &[&str],
    is_test: bool,
) -> Result<Uuid, AppError> {
    let lines: Vec<Value> = logs
        .iter()
        .map(|(level, line)| (format!("{level:?}").to_lowercase(), line))
        .chain(cost.output.iter().map(|line| ("output".to_owned(), line)))
        .map(|(level, line)| {
            json!({
                "level": level,
                "message": attome_extension::mask_secrets(line, secrets),
            })
        })
        .collect();
    let error = error.map(|e| attome_extension::mask_secrets(e, secrets));
    sqlx::query_scalar(
        "INSERT INTO extension_run \
         (extension_name, version, duration_ms, fuel_used, ok, error, logs, is_test, memory_peak_bytes) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    )
    .bind(name)
    .bind(version)
    .bind(i32::try_from(cost.elapsed.as_millis()).unwrap_or(i32::MAX))
    .bind(i64::try_from(cost.fuel_used).unwrap_or(i64::MAX))
    .bind(error.is_none())
    .bind(&error)
    .bind(Value::Array(lines))
    .bind(is_test)
    .bind(i64::try_from(cost.memory_peak_bytes).unwrap_or(i64::MAX))
    .fetch_one(db)
    .await
    .map_err(AppError::internal)
}

/// An extension's runs
///
/// Y10-T6: the latest 200 runs, newest first, with time, fuel, memory,
/// result, masked log lines and, for a failed run, where it stopped.
#[utoipa::path(
    get,
    path = "/api/v1/admin/extensions/{name}/runs",
    operation_id = "list_extension_runs",
    tag = "admin",
    params(("name" = String, Path, description = "The extension")),
    responses(
        (status = 200, description = "The runs", body = PaginatedResponse<ExtensionRun>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn runs(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Automation>>,
    Path(name): Path<String>,
) -> Result<Json<PaginatedResponse<ExtensionRun>>, AppError> {
    let sql = format!(
        "SELECT {RUN_COLUMNS} FROM extension_run \
          WHERE extension_name = $1 ORDER BY started_at DESC LIMIT 200"
    );
    let items: Vec<ExtensionRun> = sqlx::query_as(&sql)
        .bind(&name)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let items: Vec<ExtensionRun> = items.into_iter().map(ExtensionRun::placed).collect();
    let total = items.len() as i64;
    Ok(Json(PaginatedResponse::new(items, total, 1, total.max(1))))
}

/// How often a live tail looks for new runs.
pub const TAIL_POLL: std::time::Duration = std::time::Duration::from_secs(2);
/// How long one live tail stays open before the browser reconnects.
pub const TAIL_LIFETIME: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// How far back each look reads, for a run whose row committed after a
/// later one's: a run is one statement, so its start and commit are close.
const TAIL_SLACK_SECS: i64 = 10;
/// The most runs one look sends.
const TAIL_BATCH: i64 = 100;

/// What one live tail has sent.
struct Tail {
    db: attome_db::DbPool,
    name: String,
    /// The newest start time sent so far.
    since: chrono::DateTime<chrono::Utc>,
    /// The runs sent that started within the slack of `since`.
    sent: Vec<(Uuid, chrono::DateTime<chrono::Utc>)>,
    deadline: tokio::time::Instant,
    hello: bool,
}

impl Tail {
    /// The runs not yet sent, oldest first.
    async fn next_runs(&mut self) -> Result<Vec<ExtensionRun>, AppError> {
        let from = self.since - chrono::Duration::seconds(TAIL_SLACK_SECS);
        let sql = format!(
            "SELECT {RUN_COLUMNS} FROM extension_run \
              WHERE extension_name = $1 AND started_at >= $2 \
              ORDER BY started_at, id LIMIT $3"
        );
        let rows: Vec<ExtensionRun> = sqlx::query_as(&sql)
            .bind(&self.name)
            .bind(from)
            .bind(TAIL_BATCH)
            .fetch_all(&self.db)
            .await
            .map_err(AppError::internal)?;
        let fresh: Vec<ExtensionRun> = rows
            .into_iter()
            .filter(|run| !self.sent.iter().any(|(id, _)| *id == run.id))
            .map(ExtensionRun::placed)
            .collect();
        for run in &fresh {
            self.since = self.since.max(run.started_at);
            self.sent.push((run.id, run.started_at));
        }
        let keep_from = self.since - chrono::Duration::seconds(TAIL_SLACK_SECS);
        self.sent.retain(|(_, started)| *started >= keep_from);
        Ok(fresh)
    }
}

/// Tail an extension's runs
///
/// AE2-T4: a Server-Sent Events stream of the extension's runs as they are
/// logged: `hello` first, then one `run` event per new run (its data is the
/// run, as the run list answers it). It ends after 30 minutes; the browser
/// reconnects.
#[utoipa::path(
    get,
    path = "/api/v1/admin/extensions/{name}/runs/live",
    operation_id = "tail_extension_runs",
    tag = "admin",
    params(("name" = String, Path, description = "The extension")),
    responses(
        (status = 200, description = "Server-Sent Events: `hello`, then a `run` event (an ExtensionRun) for each new run", content_type = "text/event-stream"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn tail_runs(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Automation>>,
    Path(name): Path<String>,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, std::convert::Infallible>>>, AppError>
{
    let now: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT now()")
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    let start = Tail {
        db: state.base.db.clone(),
        name,
        since: now,
        sent: Vec::new(),
        deadline: tokio::time::Instant::now() + TAIL_LIFETIME,
        hello: true,
    };
    let stream = futures_util::stream::unfold(
        (start, std::collections::VecDeque::<Event>::new()),
        |(mut tail, mut queued)| async move {
            if tail.hello {
                tail.hello = false;
                return Some((
                    Ok(Event::default().event("hello").data("{}")),
                    (tail, queued),
                ));
            }
            loop {
                if let Some(event) = queued.pop_front() {
                    return Some((Ok(event), (tail, queued)));
                }
                let wake = (tokio::time::Instant::now() + TAIL_POLL).min(tail.deadline);
                tokio::time::sleep_until(wake).await;
                if tokio::time::Instant::now() >= tail.deadline {
                    return None;
                }
                match tail.next_runs().await {
                    Ok(runs) => {
                        for run in runs {
                            match serde_json::to_string(&run) {
                                Ok(data) => {
                                    queued.push_back(Event::default().event("run").data(data))
                                }
                                Err(error) => {
                                    tracing::warn!(%error, "extension tail: a run did not serialize");
                                }
                            }
                        }
                    }
                    // Ends the stream; the browser reconnects.
                    Err(error) => {
                        tracing::warn!(extension = %tail.name, %error, "extension tail: the run read failed");
                        return None;
                    }
                }
            }
        },
    );
    Ok(Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(std::time::Duration::from_secs(25))
            .text("keep-alive"),
    ))
}

/// The most sample records one test run takes.
pub const MAX_TEST_SAMPLES: usize = 50;

/// Y10-T6: sample writes to run a version's hook on.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TestExtension {
    /// One to [`MAX_TEST_SAMPLES`] writes, each as the hook would be given
    /// it: `{stage, entity, values, previous?, is_create?, record_id?,
    /// actor?}`.
    #[schema(value_type = Vec<Object>)]
    pub samples: Vec<attome_extension::HookInput>,
}

/// What the hook answered for one sample.
#[derive(Debug, Serialize, ToSchema)]
pub struct TestOutcome {
    /// `"continue"`, `{"change": {...}}` or `{"reject": "..."}`; absent on
    /// an error.
    #[schema(value_type = Option<Object>)]
    pub answer: Option<Value>,
    pub error: Option<String>,
    pub fuel_used: i64,
    pub duration_ms: i64,
}

/// Test an extension version on sample records
///
/// Y10-T6: runs the version's `on_record` hook on each sample exactly as a
/// write would (only granted attributes, its changes held to its grants)
/// and saves nothing but the runs, logged as test runs. Any version may be
/// tested, drafts included.
#[utoipa::path(
    post,
    path = "/api/v1/admin/extensions/{name}/versions/{version}/test",
    operation_id = "test_extension",
    tag = "admin",
    params(
        ("name" = String, Path, description = "The extension"),
        ("version" = i32, Path, description = "The version"),
    ),
    request_body = TestExtension,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::DryRun,
        None,
        "runs a hook on sample records and saves only the run log"
    )))),
    responses(
        (status = 200, description = "One outcome per sample", body = PaginatedResponse<TestOutcome>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such version", body = ErrorResponse),
        (status = 422, description = "No samples, too many, or a stored manifest that does not parse", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn test_version(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Automation>>,
    Path((name, version)): Path<(String, i32)>,
    Json(body): Json<TestExtension>,
) -> Result<Json<PaginatedResponse<TestOutcome>>, AppError> {
    if body.samples.is_empty() || body.samples.len() > MAX_TEST_SAMPLES {
        return Err(AppError::Validation(format!(
            "samples holds 1 to {MAX_TEST_SAMPLES} writes"
        )));
    }
    let row: Option<(String, String, Value)> = sqlx::query_as(
        "SELECT module_key, module_sha256, manifest FROM extension WHERE name = $1 AND version = $2",
    )
    .bind(&name)
    .bind(version)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some((key, sha, manifest)) = row else {
        return Err(AppError::NotFound);
    };
    let grants: attome_extension::Grants = serde_json::from_value(manifest)
        .map_err(|e| AppError::Validation(format!("the stored manifest: {e}")))?;
    let module = crate::extension_hooks::load(&state, &key, &sha).await?;
    let limits = attome_extension::Limits::from(&state.base.config.extensions);
    let mut items = Vec::with_capacity(body.samples.len());
    for sample in body.samples {
        let module = module.clone();
        let grants = grants.clone();
        let (answer, cost) =
            tokio::task::spawn_blocking(move || match attome_extension::Runtime::shared() {
                Ok(rt) => attome_extension::call_hook(rt, &module, &sample, &grants, &limits),
                Err(e) => (Err(e.to_string()), attome_extension::CallCost::default()),
            })
            .await
            .map_err(AppError::internal)?;
        let error = answer.as_ref().err().cloned();
        record_run(
            &state.base.db,
            &name,
            version,
            &cost,
            error.as_deref(),
            &[],
            &[],
            true,
        )
        .await?;
        items.push(TestOutcome {
            answer: answer
                .ok()
                .map(|a| serde_json::to_value(a).unwrap_or(Value::Null)),
            error,
            fuel_used: i64::try_from(cost.fuel_used).unwrap_or(i64::MAX),
            duration_ms: i64::try_from(cost.elapsed.as_millis()).unwrap_or(i64::MAX),
        });
    }
    let total = items.len() as i64;
    Ok(Json(PaginatedResponse::new(items, total, 1, total.max(1))))
}

/// A job extension's input.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct QueueExtensionJob {
    /// Given to the module's `on_job` export as `input`.
    #[serde(default)]
    #[schema(value_type = Object)]
    pub input: Value,
}

/// Run a job extension
///
/// M17-T1: queues one run of the published extension's `on_job` export with
/// `input`, as the caller: the records it answers are written as the
/// caller through the generic write path.
#[utoipa::path(
    post,
    path = "/api/v1/admin/extensions/{name}/jobs",
    operation_id = "queue_extension_job",
    tag = "admin",
    params(("name" = String, Path, description = "The extension")),
    request_body = QueueExtensionJob,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::Delegated,
        Some("extension_kinds::run_kind -> entity_crud"),
        "queues the run; every record it writes goes through the audited generic write path \
         as the caller"
    )))),
    responses(
        (status = 202, description = "Queued"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No published version of that name", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn queue_job(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Automation>>,
    Path(name): Path<String>,
    Json(body): Json<QueueExtensionJob>,
) -> Result<StatusCode, AppError> {
    if published(&state.base.db, &name).await?.is_none() {
        return Err(AppError::NotFound);
    }
    crate::extension_kinds::queue_job(
        &state,
        &crate::extension_kinds::ExtensionJobPayload {
            name,
            run_as: ctx.user_id,
            input: body.input,
        },
    )
    .await?;
    Ok(StatusCode::ACCEPTED)
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/extensions", get(list).post(upload))
        .route(
            "/api/v1/admin/extensions/{name}/versions/{version}/publish",
            post(publish),
        )
        .route("/api/v1/admin/extensions/{name}/off", post(switch_off))
        .route("/api/v1/admin/extensions/{name}/runs", get(runs))
        .route("/api/v1/admin/extensions/{name}/runs/live", get(tail_runs))
        .route("/api/v1/admin/extensions/{name}/jobs", post(queue_job))
        .route(
            "/api/v1/admin/extensions/{name}/versions/{version}/test",
            post(test_version),
        )
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(
    list,
    upload,
    publish,
    switch_off,
    runs,
    tail_runs,
    test_version,
    queue_job
))]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_names_are_identifiers() {
        assert!(name_ok("erp_sync"));
        assert!(!name_ok("ERP"));
        assert!(!name_ok("_x"));
        assert!(!name_ok(""));
        assert!(!name_ok(&"x".repeat(64)));
    }
}
