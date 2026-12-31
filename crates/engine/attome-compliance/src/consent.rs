//! Marketing consent ledger (roadmap E27-T1): every grant and withdrawal is
//! an insert-only `consent_event` with its proof (where it came from, the
//! form or message, the text shown), and `consent_current` keeps the latest
//! state per subject, purpose and channel, written in the same transaction
//! as the event. A subject is a contact or lead, or a whole account: an
//! account-wide withdrawal stops every person of that account.
//!
//! The ledger alone says what may be sent; the rule every sender asks is
//! `attome_core::consent_rules` (E27-T2). A consent record (`audit_consent`,
//! what staff, the API or an import wrote down, with its evidence) counts
//! because it is brought here: by [`crate::consent_admin`] in the
//! transaction that writes it, and by [`RecordedConsents`] when it was saved
//! like any other record; [`follow_missed`] looks once a day for any that
//! did not make it. Erasing a person ends what the ledger still allows
//! ([`ConsentErasure`]).

use attome_core::EngineState;
use attome_core::erasure_hook::{ErasureFuture, ErasureHook};
use attome_core::record_hooks::{HookEvent, HookFuture, HookOutcome, HookStage, RecordHook};
use attome_types::AppError;
use chrono::{DateTime, Utc};
use sqlx::PgConnection;
use uuid::Uuid;

/// The channels consent is given for.
pub const CHANNELS: &[&str] = &["any", "email", "sms", "whatsapp", "phone", "ads"];

/// A grant or withdrawal to record.
#[derive(Debug, Clone, PartialEq)]
pub struct ConsentChange {
    pub subject_entity: String,
    pub subject_id: Uuid,
    pub purpose_key: String,
    pub channel: String,
    pub grant: bool,
    pub source: String,
    pub proof: serde_json::Value,
    pub occurred_at: DateTime<Utc>,
    pub recorded_by: Option<Uuid>,
}

/// Records one change in the caller's transaction: the event, and the
/// current state when the event is not older than the state already held
/// (a late-arriving older event stays in the log only).
pub async fn record(conn: &mut PgConnection, change: &ConsentChange) -> Result<Uuid, AppError> {
    if !CHANNELS.contains(&change.channel.as_str()) {
        return Err(AppError::Validation(format!(
            "unknown consent channel {:?}",
            change.channel
        )));
    }
    if change.purpose_key.trim().is_empty() {
        return Err(AppError::Validation("purpose_key is required".into()));
    }
    let event: Uuid = sqlx::query_scalar(
        "INSERT INTO consent_event \
           (subject_entity, subject_id, purpose_key, channel, action, source, proof, \
            occurred_at, recorded_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    )
    .bind(&change.subject_entity)
    .bind(change.subject_id)
    .bind(change.purpose_key.trim())
    .bind(&change.channel)
    .bind(if change.grant { "grant" } else { "withdraw" })
    .bind(&change.source)
    .bind(&change.proof)
    .bind(change.occurred_at)
    .bind(change.recorded_by)
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    sqlx::query(
        "INSERT INTO consent_current \
           (subject_entity, subject_id, purpose_key, channel, status, event_id, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) \
         ON CONFLICT (subject_entity, subject_id, purpose_key, channel) DO UPDATE \
           SET status = EXCLUDED.status, event_id = EXCLUDED.event_id, \
               updated_at = EXCLUDED.updated_at \
         WHERE consent_current.updated_at <= EXCLUDED.updated_at",
    )
    .bind(&change.subject_entity)
    .bind(change.subject_id)
    .bind(change.purpose_key.trim())
    .bind(&change.channel)
    .bind(if change.grant { "granted" } else { "withdrawn" })
    .bind(event)
    .bind(change.occurred_at)
    .execute(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(event)
}

/// Whom a consent record is about, from the two texts it keeps: none when
/// it names no record. Pure.
pub fn subject_of(entity: Option<&str>, id: Option<&str>) -> Option<(String, Uuid)> {
    let entity = entity.map(str::trim).filter(|entity| !entity.is_empty())?;
    let id = Uuid::parse_str(id?.trim()).ok()?;
    Some((entity.to_owned(), id))
}

/// Withdraws every grant the ledger still holds for one subject; how many.
pub async fn withdraw_all(
    conn: &mut PgConnection,
    subject: (&str, Uuid),
    source: &str,
    proof: &serde_json::Value,
) -> Result<u64, AppError> {
    let granted: Vec<(String, String)> = sqlx::query_as(
        "SELECT purpose_key, channel FROM consent_current \
          WHERE subject_entity = $1 AND subject_id = $2 AND status = 'granted' \
          ORDER BY purpose_key, channel",
    )
    .bind(subject.0)
    .bind(subject.1)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let now = Utc::now();
    let mut withdrawn = 0;
    for (purpose_key, channel) in granted {
        record(
            &mut *conn,
            &ConsentChange {
                subject_entity: subject.0.to_owned(),
                subject_id: subject.1,
                purpose_key,
                channel,
                grant: false,
                source: source.to_owned(),
                proof: proof.clone(),
                occurred_at: now,
                recorded_by: None,
            },
        )
        .await?;
        withdrawn += 1;
    }
    Ok(withdrawn)
}

/// One consent record, as the ledger needs it.
#[derive(sqlx::FromRow)]
struct ConsentRecord {
    purpose_key: String,
    regarding_entity: Option<String>,
    regarding_id: Option<String>,
    status: Option<String>,
    source: Option<String>,
    occurred_at: DateTime<Utc>,
}

/// Brings one consent record (`audit_consent`) into the ledger, for every
/// channel. Once: a record that is there already is left alone. False as
/// well for a record that names nobody (only an address nobody is known by).
/// In a transaction two calls for one record wait for each other, so a job
/// that runs twice writes one event.
///
/// It counts from the day it was given or withdrawn, which may be long ago,
/// but never from later than it was written down: a date in the future would
/// outlast every change until then.
pub async fn follow_record(
    conn: &mut PgConnection,
    consent: Uuid,
    actor: Option<Uuid>,
) -> Result<bool, AppError> {
    let row: Option<ConsentRecord> = sqlx::query_as(
        "SELECT p.key AS purpose_key, c.regarding_entity, c.regarding_id, c.status, c.source, \
                LEAST(COALESCE(c.created_at, now()), \
                      CASE c.status WHEN 'granted' THEN c.granted_at ELSE c.withdrawn_at END) \
                  AS occurred_at \
           FROM audit_consent c JOIN audit_consent_purpose p ON p.id = c.purpose_ref \
          WHERE c.id = $1 FOR UPDATE OF c",
    )
    .bind(consent)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let Some(row) = row else {
        return Ok(false);
    };
    let subject = subject_of(row.regarding_entity.as_deref(), row.regarding_id.as_deref());
    let Some((entity, id)) = subject else {
        return Ok(false);
    };
    let known: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM consent_event \
          WHERE subject_entity = $1 AND subject_id = $2 AND proof ->> 'audit_consent_id' = $3)",
    )
    .bind(&entity)
    .bind(id)
    .bind(consent.to_string())
    .fetch_one(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    if known {
        return Ok(false);
    }
    let source = match (row.status.as_deref(), row.source.as_deref()) {
        (Some("expired"), _) => "expiry",
        (_, Some(source)) if !source.trim().is_empty() => source,
        _ => "staff",
    };
    record(
        conn,
        &ConsentChange {
            subject_entity: entity,
            subject_id: id,
            purpose_key: row.purpose_key,
            channel: "any".to_owned(),
            grant: row.status.as_deref() == Some("granted"),
            source: source.to_owned(),
            proof: serde_json::json!({ "audit_consent_id": consent }),
            occurred_at: row.occurred_at,
            recorded_by: actor,
        },
    )
    .await?;
    Ok(true)
}

/// Consent records one [`follow_missed`] takes; the next day takes the rest.
const MISSED_BATCH: i64 = 10_000;

/// Brings the consent records into the ledger that are not there yet: those
/// written down before the ledger followed them, and any whose
/// [`RecordedConsents`] step was lost. Only what somebody signed in wrote
/// down (`created_by`): a consent from a public form may still wait for the
/// person to confirm it ([`crate::double_opt_in`]). How many it brought.
pub async fn follow_missed(state: &EngineState) -> Result<u64, AppError> {
    let missed: Vec<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT c.id, c.created_by \
           FROM (SELECT id, created_by, created_at, trim(regarding_entity) AS entity, \
                        CASE WHEN trim(regarding_id) ~* \
                                  '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' \
                             THEN trim(regarding_id)::uuid END AS subject \
                   FROM audit_consent WHERE created_by IS NOT NULL) c \
          WHERE c.entity <> '' AND c.subject IS NOT NULL \
            AND NOT EXISTS (SELECT 1 FROM consent_event e \
                             WHERE e.subject_entity = c.entity AND e.subject_id = c.subject \
                               AND e.proof ->> 'audit_consent_id' = c.id::text) \
          ORDER BY c.created_at LIMIT $1",
    )
    .bind(MISSED_BATCH)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let mut brought = 0;
    for (consent, actor) in missed {
        let mut tx = attome_db::tx::begin(&state.base.db).await?;
        if follow_record(&mut tx, consent, actor).await? {
            brought += 1;
        }
        attome_db::tx::commit(tx).await?;
    }
    Ok(brought)
}

/// A consent record saved like any other record (its page, the API, an
/// import) reaches the ledger once the save has committed.
#[derive(Debug)]
pub struct RecordedConsents;

impl RecordHook for RecordedConsents {
    fn name(&self) -> &str {
        "compliance.recorded_consents"
    }

    fn entity(&self) -> &str {
        "audit_consent"
    }

    fn stage(&self) -> HookStage {
        HookStage::AfterCommit
    }

    fn run<'a>(&'a self, state: &'a EngineState, event: HookEvent<'a>) -> HookFuture<'a> {
        Box::pin(async move {
            if let Some(consent) = event.record_id {
                let mut tx = attome_db::tx::begin(&state.base.db).await?;
                follow_record(&mut tx, consent, event.actor).await?;
                attome_db::tx::commit(tx).await?;
            }
            Ok(HookOutcome::Continue)
        })
    }
}

/// Nothing is sent to an erased person: what the ledger still allowed ends
/// with their record, and a link that waits for them to confirm goes with the
/// address it was sent to. The words themselves stay, as the proof that
/// sending was allowed when it happened (D-428).
#[derive(Debug)]
pub struct ConsentErasure;

impl ErasureHook for ConsentErasure {
    fn name(&self) -> &'static str {
        "consent_ledger"
    }

    fn erase<'a>(
        &'a self,
        conn: &'a mut PgConnection,
        entity: &'a str,
        record_id: Uuid,
    ) -> ErasureFuture<'a> {
        Box::pin(async move {
            sqlx::query(
                "DELETE FROM consent_confirmation WHERE subject_entity = $1 AND subject_id = $2",
            )
            .bind(entity)
            .bind(record_id)
            .execute(&mut *conn)
            .await
            .map_err(AppError::internal)?;
            withdraw_all(
                conn,
                (entity, record_id),
                "erasure",
                &serde_json::json!({ "via": "erasure" }),
            )
            .await
        })
    }
}
