//! A23-T7: an import's phases as durable jobs, and recurring imports.
//!
//! Each phase is a registered job whose payload names the import
//! ([`PhaseJob`]), queued with the dedup key
//! `attome-records/import:{job_id}:{phase}` so a phase is never queued twice
//! while one waits. A phase that succeeds queues the next one: stage, then
//! validate, then apply, unless the run is a dry run or the entity's import
//! policy wants approval first (more staged rows than
//! `import_policy.approval_over_rows`): then the job waits in
//! `awaiting_approval`. Undo runs on its own.
//!
//! **Quiet hours.** `import_policy.quiet_hours` lists windows in the
//! deployment's time, `[{"start": "22:00", "end": "06:00"}]` (the
//! `jobs.quiet_windows` form). An apply that comes due inside one queues
//! itself again for the window's end and writes nothing; until then
//! `counts.waits_until` says when it starts. An import whose options change,
//! or that is dry run again, meanwhile waits for nothing any more.
//!
//! **Failures.** A phase refused for the job's own data (a mapping that
//! names no field, invalid rows in an all-or-nothing import) fails the job
//! with the reason and is not retried; a phase that finds the job already
//! past it does nothing; anything else is the queue's to retry.
//!
//! **Recurring imports.** A job whose `counts.schedule` holds
//! `{cron, time_zone?, source: {kind: "storage" | "https", location}}` (or,
//! A23-T12, `{kind: "sftp", connection, host, port?, user, location,
//! host_key}`, fetched by `attome_integration::import_source`) is a
//! template: the minute tick ([`run_schedules`]) finds each template that
//! is due, claims the slot by moving `counts.schedule.last_run`, fetches the
//! file (an object in storage, or an `https` URL through the SSRF-guarded
//! client, never inside a transaction), stores it, and creates a new
//! `uploaded` job with the template's entity, mapping and options, which it
//! then stages. A file identical to one already imported finds the earlier
//! job (the `import_job_file_uq` index) and starts nothing.

use attome_core::EngineState;
use attome_db::DbPool;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// The registered job names, one per phase, and the minute tick.
pub const STAGE_JOB: &str = "import_stage";
pub const VALIDATE_JOB: &str = "import_validate";
pub const APPLY_JOB: &str = "import_apply";
pub const UNDO_JOB: &str = "import_undo";
pub const SCHEDULE_JOB: &str = "import_schedule_tick";

/// The most bytes a recurring import fetches from an `https` source.
pub const MAX_FETCH_BYTES: usize = 50 * 1024 * 1024;

/// How long an `https` fetch may take.
pub const FETCH_TIMEOUT_SECS: u64 = 60;

/// One phase of an import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Stage,
    Validate,
    Apply,
    Undo,
}

impl Phase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stage => "stage",
            Self::Validate => "validate",
            Self::Apply => "apply",
            Self::Undo => "undo",
        }
    }

    pub fn job_name(self) -> &'static str {
        match self {
            Self::Stage => STAGE_JOB,
            Self::Validate => VALIDATE_JOB,
            Self::Apply => APPLY_JOB,
            Self::Undo => UNDO_JOB,
        }
    }
}

/// A phase job's payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhaseJob {
    pub job_id: Uuid,
    /// Stop after validation.
    #[serde(default)]
    pub dry_run: bool,
    /// Stop once the file's rows are read, so that its columns can be matched
    /// to fields first.
    #[serde(default)]
    pub stage_only: bool,
    /// An apply that waited for the quiet hours to end.
    #[serde(default)]
    pub waited: bool,
}

impl PhaseJob {
    /// The phase and every one after it.
    pub fn whole(job_id: Uuid) -> Self {
        Self {
            job_id,
            dry_run: false,
            stage_only: false,
            waited: false,
        }
    }
}

/// The dedup key of `phase` for import `job_id`.
pub fn dedup_key(job_id: Uuid, phase: Phase) -> String {
    format!("attome-records/import:{job_id}:{}", phase.as_str())
}

fn registered(phase: Phase, job: &PhaseJob) -> Result<attome_jobs::RegisteredJob, AppError> {
    Ok(attome_jobs::RegisteredJob {
        name: phase.job_name().to_owned(),
        version: 1,
        payload: serde_json::to_value(job).map_err(AppError::internal)?,
        next: None,
    })
}

/// Queues `phase` for the import, once while one waits. Answers whether it
/// was queued (false: one already waits).
pub async fn enqueue(db: &DbPool, phase: Phase, job: &PhaseJob) -> Result<bool, AppError> {
    attome_jobs::enqueue_dedup(
        db,
        attome_core::jobs::EngineJob::Registered(registered(phase, job)?),
        &dedup_key(job.job_id, phase),
    )
    .await
    .map_err(AppError::internal)
}

/// The minutes from `minute` (after midnight) to the end of the open window
/// it falls in, or `None` when none is open. Pure.
pub fn minutes_to_window_end(windows: &[(u16, u16)], minute: u16) -> Option<u16> {
    windows
        .iter()
        .filter(|&&(start, end)| attome_core::quiet_window::in_window(&[(start, end)], minute))
        .map(|&(_, end)| (end + 1440 - minute) % 1440)
        .max()
}

/// When an apply due now must wait for the entity's quiet hours to end.
async fn quiet_until(state: &EngineState, entity: &str) -> Result<Option<DateTime<Utc>>, AppError> {
    use chrono::Timelike;
    let hours: Option<Value> =
        sqlx::query_scalar("SELECT quiet_hours FROM import_policy WHERE entity_logicalname = $1")
            .bind(entity)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?
            .flatten();
    let windows = hours
        .map(|h| attome_core::quiet_window::windows_of(&h))
        .unwrap_or_default();
    if windows.is_empty() {
        return Ok(None);
    }
    let now = attome_core::calendar::deployment_now(state.base.config.app.time_zone.as_deref());
    let minute = u16::try_from(now.hour() * 60 + now.minute()).unwrap_or(0);
    Ok(minutes_to_window_end(&windows, minute)
        .map(|wait| Utc::now() + chrono::Duration::minutes(i64::from(wait.max(1)))))
}

/// Whether the entity's policy wants approval before this import applies.
async fn needs_approval(state: &EngineState, job_id: Uuid, entity: &str) -> Result<bool, AppError> {
    let over: Option<i32> = sqlx::query_scalar(
        "SELECT approval_over_rows FROM import_policy WHERE entity_logicalname = $1",
    )
    .bind(entity)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .flatten();
    let Some(over) = over else {
        return Ok(false);
    };
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM import_stage WHERE job_id = $1")
        .bind(job_id)
        .fetch_one(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    Ok(rows > i64::from(over))
}

async fn set_status(state: &EngineState, job_id: Uuid, status: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE import_job SET status = $2, row_version = row_version + 1 WHERE id = $1")
        .bind(job_id)
        .bind(status)
        .execute(&state.base.db)
        .await
        .map_err(AppError::internal)?;
    Ok(())
}

/// `reason` in words for a program's log, `fault` for the screen: a `code`
/// and what it is about. Without one, what the phase itself recorded stays.
async fn fail(
    state: &EngineState,
    job_id: Uuid,
    reason: &str,
    fault: Option<serde_json::Value>,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE import_job SET status = 'failed', finished_at = now(), \
                counts = counts || jsonb_strip_nulls( \
                    jsonb_build_object('error', $2::text, 'fault', $3::jsonb)), \
                row_version = row_version + 1 \
          WHERE id = $1 AND status NOT IN ('applied', 'undone', 'cancelled')",
    )
    .bind(job_id)
    .bind(reason)
    .bind(fault)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

async fn run_phase(state: &EngineState, phase: Phase, job: &PhaseJob) -> Result<(), AppError> {
    let id = job.job_id;
    match phase {
        Phase::Stage => {
            crate::import_stage::stage(state, id).await?;
            if job.stage_only {
                return Ok(());
            }
            enqueue(&state.base.db, Phase::Validate, job).await?;
        }
        Phase::Validate => {
            attome_records::import_validate::validate(state, id).await?;
            if job.dry_run {
                return Ok(());
            }
            let entity: String =
                sqlx::query_scalar("SELECT entity_logicalname FROM import_job WHERE id = $1")
                    .bind(id)
                    .fetch_one(&state.base.db)
                    .await
                    .map_err(AppError::internal)?;
            if needs_approval(state, id, &entity).await? {
                set_status(state, id, "awaiting_approval").await?;
                return Ok(());
            }
            enqueue(&state.base.db, Phase::Apply, job).await?;
        }
        Phase::Apply => {
            let (entity, waits): (String, bool) = sqlx::query_as(
                "SELECT entity_logicalname, counts ? 'waits_until' FROM import_job WHERE id = $1",
            )
            .bind(id)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?
            .ok_or(AppError::NotFound)?;
            // What was asked for then is not what the import holds now.
            if job.waited && !waits {
                return Ok(());
            }
            if let Some(at) = quiet_until(state, &entity).await? {
                let later = PhaseJob {
                    waited: true,
                    ..job.clone()
                };
                attome_jobs::enqueue_at_on_pool(
                    &state.base.db,
                    attome_core::jobs::EngineJob::Registered(registered(Phase::Apply, &later)?),
                    at,
                )
                .await
                .map_err(AppError::internal)?;
                sqlx::query(
                    "UPDATE import_job SET row_version = row_version + 1, \
                            counts = counts || jsonb_build_object('waits_until', $2::timestamptz) \
                      WHERE id = $1 AND status = 'validated'",
                )
                .bind(id)
                .bind(at)
                .execute(&state.base.db)
                .await
                .map_err(AppError::internal)?;
                tracing::info!(job_id = %id, %at, "import apply waits for the quiet hours to end");
                return Ok(());
            }
            // Y10-T4: its writes' after-commit hooks go in batches. What it
            // loads happened elsewhere: its amounts and states are kept.
            attome_core::record_hooks::in_bulk(attome_core::record_check::loading_history(
                attome_records::import_apply::apply(state, id),
            ))
            .await?;
            if let Err(error) = attome_core::record_hooks::drain_outbox(state).await {
                tracing::warn!(%error, "record hook outbox not drained after an import");
            }
        }
        Phase::Undo => {
            attome_records::import_undo::undo(state, id).await?;
        }
    }
    Ok(())
}

/// Runs one phase job (see the module doc for how failures end).
pub async fn run(state: &EngineState, phase: Phase, job: &PhaseJob) -> Result<(), AppError> {
    match run_phase(state, phase, job).await {
        Ok(()) => Ok(()),
        // The job already moved past this phase (a duplicate delivery).
        Err(AppError::Conflict(reason)) => {
            tracing::info!(job_id = %job.job_id, phase = phase.as_str(), reason, "import phase skipped");
            Ok(())
        }
        // Something the phase needs is gone: the file, the table, a field.
        // The import fails with that said, instead of the job ending quietly
        // and the import waiting at its last status for good. A job row that
        // is itself gone matches nothing in `fail`.
        Err(AppError::NotFound) => {
            tracing::warn!(job_id = %job.job_id, phase = phase.as_str(), "import failed: not found");
            fail(
                state,
                job.job_id,
                &format!(
                    "the {} step could not find the file, table or field it needs",
                    phase.as_str()
                ),
                Some(serde_json::json!({ "code": "gone" })),
            )
            .await
        }
        Err(
            AppError::Validation(reason)
            | AppError::Translated {
                message: reason, ..
            },
        ) => {
            tracing::warn!(job_id = %job.job_id, phase = phase.as_str(), %reason, "import failed");
            fail(state, job.job_id, &reason, None).await
        }
        Err(other) => Err(other),
    }
}

// ── Recurring imports ─────────────────────────────────────────────────────────

/// Where a recurring import reads its file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum Source {
    /// An object key in this deployment's storage.
    Storage { location: String },
    /// A public `https` URL.
    Https { location: String },
    /// A23-T12: a file on an SFTP server, fetched with the named integration
    /// connection's key (the credential store, never this row) against the
    /// host key given.
    Sftp(attome_integration::import_source::SftpSource),
    /// A23-T12: mail to `address` read by a mailbox integration: the first
    /// CSV or Excel attachment of each message from one of `senders` (an
    /// address, or `@domain` for any address there) starts an import.
    /// Started by the mail, so the schedule's `cron` is not used; mail from
    /// anyone else starts nothing.
    Email {
        address: String,
        #[serde(default)]
        senders: Vec<String>,
    },
}

/// A template job's `counts.schedule`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurringSchedule {
    /// Empty for an email source.
    #[serde(default)]
    pub cron: String,
    /// The schedule's time zone; the deployment's when absent.
    #[serde(default)]
    pub time_zone: Option<String>,
    pub source: Source,
    /// The slot last claimed.
    #[serde(default)]
    pub last_run: Option<DateTime<Utc>>,
}

/// The slot a schedule is due for at `now`, after `last` (the template's
/// creation when it never ran). Pure.
pub fn due_slot(
    schedule: &RecurringSchedule,
    deployment_tz: Option<&str>,
    created_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Result<Option<DateTime<Utc>>, AppError> {
    if let Source::Email { address, senders } = &schedule.source {
        // Mail starts it; the clock never does.
        if !address.contains('@') || address.trim().is_empty() {
            return Err(AppError::Validation(
                "schedule: an email source names an address".into(),
            ));
        }
        if senders.is_empty()
            || senders
                .iter()
                .any(|s| !s.contains('@') || s.trim().is_empty())
        {
            return Err(AppError::Validation(
                "schedule: an email source names the senders it takes files from \
                 (addresses, or @domain)"
                    .into(),
            ));
        }
        return Ok(None);
    }
    let tz = schedule
        .time_zone
        .as_deref()
        .or(deployment_tz)
        .unwrap_or("UTC");
    let parsed = attome_jobs::schedule::Schedule::cron(&schedule.cron, tz)
        .map_err(|e| AppError::Validation(format!("schedule: {}", e.0)))?;
    let after = schedule.last_run.unwrap_or(created_at);
    Ok(parsed.next_after(after).filter(|slot| *slot <= now))
}

/// The file name a source's location ends in. Pure.
fn file_name_of(location: &str) -> String {
    let path = location.split(['?', '#']).next().unwrap_or(location);
    path.rsplit('/')
        .find(|s| !s.is_empty())
        .unwrap_or("import.csv")
        .chars()
        .take(200)
        .collect()
}

async fn fetch_https(location: &str) -> Result<Vec<u8>, String> {
    let url =
        reqwest::Url::parse(location).map_err(|_| "the source URL does not parse".to_owned())?;
    if url.scheme() != "https" {
        return Err("a source URL is https".into());
    }
    let client = attome_server::ssrf_guard::GuardedClient::new(FETCH_TIMEOUT_SECS)
        .map_err(|_| "no HTTP client".to_owned())?;
    let mut res = client
        .get(url)
        .map_err(|_| "the URL reaches a private address".to_owned())?
        .send()
        .await
        .map_err(|_| "the source did not answer".to_owned())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| "the download broke off".to_owned())?
    {
        if bytes.len() + chunk.len() > MAX_FETCH_BYTES {
            return Err("the file is larger than 50 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[derive(sqlx::FromRow)]
struct TemplateRow {
    id: Uuid,
    schedule: Value,
    created_at: DateTime<Utc>,
}

/// Runs one due template: fetch, store, create the job, stage it. Answers
/// the new job's id, or `None` when the file was imported before.
async fn run_template(
    state: &EngineState,
    template: Uuid,
    schedule: &RecurringSchedule,
) -> Result<Option<Uuid>, AppError> {
    let bytes = match &schedule.source {
        Source::Storage { location } => {
            attome_storage::mirror::read_object(&state.base.storage, location)
                .await
                .map_err(AppError::internal)?
        }
        Source::Https { location } => fetch_https(location)
            .await
            .map_err(|reason| AppError::Validation(format!("source: {reason}")))?,
        Source::Sftp(source) => {
            attome_integration::import_source::fetch_sftp(state, source, MAX_FETCH_BYTES)
                .await
                .map_err(|reason| AppError::Validation(format!("source: {reason}")))?
        }
        Source::Email { .. } => {
            return Err(AppError::Validation(
                "source: an email source is started by its mail".into(),
            ));
        }
    };
    let location = match &schedule.source {
        Source::Storage { location } | Source::Https { location } => location,
        Source::Sftp(source) => &source.location,
        Source::Email { address, .. } => address,
    };
    start_from_bytes(state, template, &file_name_of(location), bytes).await
}

/// A23-T12: stores `bytes` as `file_name` and creates and stages a job from
/// template `template`, as a due schedule does. `None` when the same file
/// was imported before.
pub async fn start_from_bytes(
    state: &EngineState,
    template: Uuid,
    file_name: &str,
    bytes: Vec<u8>,
) -> Result<Option<Uuid>, AppError> {
    let file_name: String = file_name
        .chars()
        .map(|c| if matches!(c, '/' | '\\') { '_' } else { c })
        .take(200)
        .collect();
    let sha = hex::encode(Sha256::digest(&bytes));
    let id = Uuid::now_v7();
    let key = format!("imports/{id}/{file_name}");
    attome_storage::mirror::write_object(&state.base.storage, &key, bytes)
        .await
        .map_err(AppError::internal)?;
    let created: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO import_job (id, entity_logicalname, storage_key, file_name, file_sha256, \
                                 encoding, sheet, mapping_ref, mapping, match_mode, match_columns, \
                                 all_or_nothing, triggers_on, status, counts, created_by) \
         SELECT $1, t.entity_logicalname, $2, $3, $4, t.encoding, t.sheet, t.mapping_ref, \
                t.mapping, t.match_mode, t.match_columns, t.all_or_nothing, t.triggers_on, \
                'uploaded', jsonb_build_object('scheduled_from', t.id), t.created_by \
           FROM import_job t WHERE t.id = $5 \
         ON CONFLICT (entity_logicalname, file_sha256) \
             WHERE status NOT IN ('failed', 'cancelled', 'undone') DO NOTHING \
         RETURNING id",
    )
    .bind(id)
    .bind(&key)
    .bind(file_name.as_str())
    .bind(&sha)
    .bind(template)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some(created) = created else {
        // The same file again: nothing new to import.
        if let Err(error) = attome_storage::mirror::delete_object(&state.base.storage, &key).await {
            tracing::warn!(%error, %key, "recurring import: the unused copy was not deleted");
        }
        return Ok(None);
    };
    enqueue(&state.base.db, Phase::Stage, &PhaseJob::whole(created)).await?;
    Ok(Some(created))
}

/// A23-T12: the templates whose email source is one of `recipients`
/// (lowercase addresses) and takes files from `sender`.
pub async fn email_templates(
    db: &DbPool,
    recipients: &[String],
    sender: &str,
) -> Result<Vec<Uuid>, AppError> {
    if recipients.is_empty() {
        return Ok(Vec::new());
    }
    let rows: Vec<(Uuid, Vec<String>)> = sqlx::query_as(
        "SELECT id, COALESCE(ARRAY(SELECT jsonb_array_elements_text( \
                    CASE WHEN jsonb_typeof(counts->'schedule'->'source'->'senders') = 'array' \
                         THEN counts->'schedule'->'source'->'senders' ELSE '[]'::jsonb END)), \
                ARRAY[]::text[]) \
           FROM import_job \
          WHERE counts ? 'schedule' AND status <> 'cancelled' \
            AND counts->'schedule'->'source'->>'kind' = 'email' \
            AND lower(counts->'schedule'->'source'->>'address') = ANY($1) \
          ORDER BY created_at, id LIMIT 20",
    )
    .bind(recipients)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .filter(|(_, senders)| sender_allowed(sender, senders))
        .map(|(id, _)| id)
        .collect())
}

/// A23-T12: whether mail from `from` may start an import whose senders are
/// `senders`: the same address, or `@domain` naming its domain; case is
/// ignored. Pure.
pub fn sender_allowed(from: &str, senders: &[String]) -> bool {
    let from = from.trim().to_ascii_lowercase();
    let Some((_, domain)) = from.rsplit_once('@') else {
        return false;
    };
    senders.iter().any(|s| {
        let s = s.trim().to_ascii_lowercase();
        match s.strip_prefix('@') {
            Some(d) => d == domain,
            None => s == from,
        }
    })
}

/// A23-T12: whether an attachment is a file an import reads (CSV or Excel),
/// by its name or its content type. Pure.
pub fn is_import_file(name: Option<&str>, content_type: Option<&str>) -> bool {
    let name = name.unwrap_or("").to_ascii_lowercase();
    let ctype = content_type.unwrap_or("").to_ascii_lowercase();
    name.ends_with(".csv")
        || name.ends_with(".xlsx")
        || ctype == "text/csv"
        || ctype == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
}

/// The minute tick: runs every recurring import that is due. Answers how
/// many new jobs it created.
pub async fn run_schedules(state: &EngineState) -> Result<usize, AppError> {
    let templates: Vec<TemplateRow> = sqlx::query_as(
        "SELECT id, counts->'schedule' AS schedule, created_at FROM import_job \
          WHERE counts ? 'schedule' AND status <> 'cancelled' \
          ORDER BY created_at LIMIT 500",
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let now = Utc::now();
    let mut created = 0;
    for template in templates {
        let schedule: RecurringSchedule = match serde_json::from_value(template.schedule.clone()) {
            Ok(s) => s,
            Err(error) => {
                tracing::warn!(template = %template.id, %error, "recurring import: the schedule does not parse");
                continue;
            }
        };
        let slot = match due_slot(
            &schedule,
            state.base.config.app.time_zone.as_deref(),
            template.created_at,
            now,
        ) {
            Ok(Some(slot)) => slot,
            Ok(None) => continue,
            Err(error) => {
                tracing::warn!(template = %template.id, %error, "recurring import: bad schedule");
                continue;
            }
        };
        // Claim the slot: only the node that moves last_run runs it.
        let claimed = sqlx::query(
            "UPDATE import_job \
                SET counts = jsonb_set(counts, '{schedule,last_run}', to_jsonb($2::timestamptz)) \
              WHERE id = $1 \
                AND (counts->'schedule'->'last_run') IS NOT DISTINCT FROM $3::jsonb",
        )
        .bind(template.id)
        .bind(slot)
        .bind(template.schedule.get("last_run").cloned())
        .execute(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        if claimed.rows_affected() != 1 {
            continue;
        }
        match run_template(state, template.id, &schedule).await {
            Ok(Some(job)) => {
                tracing::info!(template = %template.id, %job, "recurring import started");
                created += 1;
            }
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(template = %template.id, %error, "recurring import: this run failed");
            }
        }
    }
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_apply_inside_quiet_hours_waits_for_their_end() {
        let windows = [(22 * 60, 6 * 60)];
        assert_eq!(minutes_to_window_end(&windows, 23 * 60), Some(7 * 60));
        assert_eq!(minutes_to_window_end(&windows, 5 * 60 + 30), Some(30));
        assert_eq!(minutes_to_window_end(&windows, 12 * 60), None);
    }

    #[test]
    fn a_schedule_is_due_once_its_next_slot_has_passed() {
        let created = "2026-10-26T00:00:00Z".parse().unwrap();
        let schedule = RecurringSchedule {
            cron: "0 6 * * *".into(),
            time_zone: Some("UTC".into()),
            source: Source::Storage {
                location: "imports/daily.csv".into(),
            },
            last_run: None,
        };
        let before = "2026-10-26T05:59:00Z".parse().unwrap();
        assert_eq!(due_slot(&schedule, None, created, before).unwrap(), None);
        let after: DateTime<Utc> = "2026-10-26T06:01:00Z".parse().unwrap();
        let slot = due_slot(&schedule, None, created, after).unwrap().unwrap();
        assert_eq!(
            slot,
            "2026-10-26T06:00:00Z".parse::<DateTime<Utc>>().unwrap()
        );
        let ran = RecurringSchedule {
            last_run: Some(slot),
            ..schedule
        };
        assert_eq!(due_slot(&ran, None, created, after).unwrap(), None);
    }

    #[test]
    fn an_email_source_is_never_due_and_takes_csv_or_excel() {
        let schedule = RecurringSchedule {
            cron: String::new(),
            time_zone: None,
            source: Source::Email {
                address: "imports@us.sa".into(),
                senders: vec!["@partner.sa".into()],
            },
            last_run: None,
        };
        let now = Utc::now();
        assert_eq!(due_slot(&schedule, None, now, now).unwrap(), None);
        let bad = RecurringSchedule {
            source: Source::Email {
                address: "nobody".into(),
                senders: vec!["@partner.sa".into()],
            },
            ..schedule.clone()
        };
        assert!(due_slot(&bad, None, now, now).is_err());
        let anyone = RecurringSchedule {
            source: Source::Email {
                address: "imports@us.sa".into(),
                senders: Vec::new(),
            },
            ..schedule
        };
        assert!(
            due_slot(&anyone, None, now, now).is_err(),
            "senders are required"
        );
        let senders = vec!["@partner.sa".to_owned(), "ops@other.sa".to_owned()];
        assert!(sender_allowed("Feeds@Partner.sa", &senders));
        assert!(sender_allowed("ops@other.sa", &senders));
        assert!(!sender_allowed("someone@other.sa", &senders));
        assert!(!sender_allowed("evil@partner.sa.example", &senders));
        assert!(is_import_file(Some("Customers.CSV"), None));
        assert!(is_import_file(Some("list"), Some("text/csv")));
        assert!(is_import_file(Some("leads.xlsx"), None));
        assert!(!is_import_file(Some("logo.png"), Some("image/png")));
        let parsed: RecurringSchedule = serde_json::from_value(serde_json::json!({
            "source": { "kind": "email", "address": "imports@us.sa", "senders": ["@partner.sa"] }
        }))
        .expect("an email schedule needs no cron");
        assert_eq!(parsed.cron, "");
    }

    #[test]
    fn a_source_names_its_file() {
        assert_eq!(
            file_name_of("https://x.example/feeds/accounts.csv?t=1"),
            "accounts.csv"
        );
        assert_eq!(file_name_of("imports/daily.xlsx"), "daily.xlsx");
        let job: PhaseJob =
            serde_json::from_value(serde_json::json!({"job_id": Uuid::nil()})).unwrap();
        assert!(!job.dry_run);
        assert_eq!(
            dedup_key(Uuid::nil(), Phase::Apply),
            format!("attome-records/import:{}:apply", Uuid::nil())
        );
    }
}
