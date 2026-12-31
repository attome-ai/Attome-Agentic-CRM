//! What somebody allows (E27): for one record and every purpose, what the rule
//! that every sender asks (`attome_core::consent_rules`) answers on each
//! channel today, and the changes that led there. What staff see on a
//! person's page is therefore what decides whether a message goes out, also
//! when the word came from a preference page, a reply of STOP or an erasure.

use attome_core::EngineState;
use attome_core::consent_rules::{CHANNELS, ConsentState, Decision, account_of, decide, newest};
use attome_server::authz::{Authorized, Privilege};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::consent_admin::ConsentRead;

/// Changes one answer carries, the newest ones.
const HISTORY: i64 = 50;

/// Whose consent is asked for.
#[derive(Debug, Deserialize, IntoParams)]
pub struct StatusQuery {
    /// The type of the record (`contact`).
    pub entity: String,
    /// The id of the record.
    pub id: Uuid,
}

/// Whether messages for one purpose may go out on one channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ChannelConsent {
    /// `email`, `sms`, `whatsapp`, `phone` or `ads`.
    pub channel: String,
    /// Null when nobody ever said yes or no.
    pub allowed: Option<bool>,
    /// When that was said.
    pub since: Option<DateTime<Utc>>,
    /// How it is known: `staff`, `web_form`, `sms_stop`, ….
    pub source: Option<String>,
    /// The company this person belongs to opted out, which counts for
    /// everybody there whatever they said themselves.
    pub by_company: bool,
}

/// What one record's person allows for one purpose.
#[derive(Debug, Serialize, ToSchema)]
pub struct PurposeConsent {
    /// The purpose's own record.
    pub id: Uuid,
    pub key: String,
    pub description: Option<String>,
    pub lawful_basis: Option<String>,
    pub channels: Vec<ChannelConsent>,
}

/// One change, as the ledger keeps it.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct ConsentChangeRow {
    pub id: Uuid,
    pub purpose_key: String,
    /// `any`: every channel.
    pub channel: String,
    /// Given; false when withdrawn.
    pub granted: bool,
    pub source: String,
    pub occurred_at: DateTime<Utc>,
    /// The user who wrote it down, when somebody did.
    pub recorded_by: Option<Uuid>,
    /// The consent record with the evidence, when there is one.
    pub consent_id: Option<Uuid>,
}

/// What somebody allows today and how it came about.
#[derive(Debug, Serialize, ToSchema)]
pub struct ConsentStatus {
    /// They asked that their data not be used: nothing goes out to them
    /// until that is lifted, whatever is allowed here.
    pub restricted: bool,
    pub purposes: Vec<PurposeConsent>,
    /// The newest changes first, at most 50.
    pub history: Vec<ConsentChangeRow>,
    /// How many changes there are in all.
    pub history_total: i64,
}

/// One row of `consent_current` with where its newest word came from.
#[derive(sqlx::FromRow)]
pub(crate) struct Word {
    purpose_key: String,
    channel: String,
    granted: bool,
    at: DateTime<Utc>,
    source: String,
}

/// The words of one subject, all purposes.
pub(crate) async fn words(
    state: &EngineState,
    entity: &str,
    id: Uuid,
) -> Result<Vec<Word>, AppError> {
    sqlx::query_as(
        "SELECT c.purpose_key, c.channel, c.status = 'granted' AS granted, c.updated_at AS at, \
                e.source \
           FROM consent_current c JOIN consent_event e ON e.id = c.event_id \
          WHERE c.subject_entity = $1 AND c.subject_id = $2",
    )
    .bind(entity)
    .bind(id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// One purpose's words, as the rule reads them. Pure.
pub(crate) fn states_for(purpose: &str, words: &[Word]) -> Vec<ConsentState> {
    words
        .iter()
        .filter(|word| word.purpose_key == purpose)
        .map(|word| ConsentState {
            channel: word.channel.clone(),
            granted: word.granted,
            at: word.at,
        })
        .collect()
}

/// What the rule answers for one purpose on every channel, with the word it
/// goes by. Pure.
fn channels_of(purpose: &str, person: &[Word], company: &[Word]) -> Vec<ChannelConsent> {
    let (own, shared) = (states_for(purpose, person), states_for(purpose, company));
    CHANNELS
        .iter()
        .map(|channel| {
            let decision = decide(&own, &shared, channel);
            let by_company = decision == Decision::AccountOptOut;
            let (states, words) = if by_company {
                (&shared, company)
            } else {
                (&own, person)
            };
            let word = newest(states, channel).and_then(|newest| {
                words
                    .iter()
                    .find(|w| w.purpose_key == purpose && w.channel == newest.channel)
            });
            ChannelConsent {
                channel: (*channel).to_owned(),
                allowed: word.map(|_| decision.allowed()),
                since: word.map(|word| word.at),
                source: word.map(|word| word.source.clone()),
                by_company,
            }
        })
        .collect()
}

/// What a person allows
///
/// For one record and every purpose: whether messages may go out by email, SMS, WhatsApp, phone and
/// advertising today, by the rule every sender asks, and the changes that led there. An opt-out of
/// the company a contact belongs to counts for the contact. With `restricted` nothing goes out to
/// them at all: they asked that their data not be used.
#[utoipa::path(
    get,
    path = "/api/v1/consents/status",
    tag = "compliance",
    params(StatusQuery),
    responses(
        (status = 200, description = "What the person allows", body = ConsentStatus),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks audit_consent.read", body = ErrorResponse),
        (status = 404, description = "No such record, or the caller may not read it", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn consent_status(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<ConsentRead>>,
    Query(query): Query<StatusQuery>,
) -> Result<Json<ConsentStatus>, AppError> {
    let (entity, id) =
        crate::consent_admin::visible_record(&state, &ctx, &query.entity, query.id).await?;
    let company = {
        let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
        account_of(&mut conn, &state, (&entity, id)).await?
    };
    let person_words = words(&state, &entity, id).await?;
    let company_words = match company {
        Some(company) => words(&state, "account", company).await?,
        None => Vec::new(),
    };
    let restricted =
        attome_core::processing_restriction::record_is_restricted(&state.base.db, &entity, id)
            .await?;
    let purposes: Vec<(Uuid, String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT id, key, description, lawful_basis FROM audit_consent_purpose \
          WHERE is_active IS NOT FALSE ORDER BY key",
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let history: Vec<ConsentChangeRow> = sqlx::query_as(
        "SELECT id, purpose_key, channel, action = 'grant' AS granted, source, occurred_at, \
                recorded_by, \
                CASE WHEN proof ->> 'audit_consent_id' ~ '^[0-9a-f-]{36}$' \
                     THEN (proof ->> 'audit_consent_id')::uuid END AS consent_id \
           FROM consent_event WHERE subject_entity = $1 AND subject_id = $2 \
          ORDER BY occurred_at DESC, id DESC LIMIT $3",
    )
    .bind(&entity)
    .bind(id)
    .bind(HISTORY)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let history_total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM consent_event WHERE subject_entity = $1 AND subject_id = $2",
    )
    .bind(&entity)
    .bind(id)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    Ok(Json(ConsentStatus {
        restricted,
        purposes: purposes
            .into_iter()
            .map(|(id, key, description, lawful_basis)| PurposeConsent {
                channels: channels_of(&key, &person_words, &company_words),
                id,
                key,
                description,
                lawful_basis,
            })
            .collect(),
        history,
        history_total,
    }))
}

pub fn routes() -> Router<EngineState> {
    Router::new().route("/api/v1/consents/status", get(consent_status))
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(consent_status))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn word(purpose: &str, channel: &str, granted: bool, day: u32) -> Word {
        Word {
            purpose_key: purpose.into(),
            channel: channel.into(),
            granted,
            at: Utc
                .with_ymd_and_hms(2026, 10, day, 9, 0, 0)
                .single()
                .unwrap_or_default(),
            source: format!("{channel} on day {day}"),
        }
    }

    fn on<'a>(channels: &'a [ChannelConsent], name: &str) -> &'a ChannelConsent {
        channels
            .iter()
            .find(|channel| channel.channel == name)
            .unwrap_or_else(|| panic!("{name} is answered"))
    }

    #[test]
    fn every_channel_is_answered_by_the_word_the_rule_goes_by() {
        let person = [
            word("news", "any", true, 1),
            word("news", "sms", false, 5),
            word("calls", "phone", true, 9),
        ];
        let news = channels_of("news", &person, &[]);
        assert_eq!(news.len(), CHANNELS.len());
        assert_eq!(on(&news, "email").allowed, Some(true));
        assert_eq!(on(&news, "email").source.as_deref(), Some("any on day 1"));
        assert_eq!(on(&news, "sms").allowed, Some(false));
        assert_eq!(on(&news, "sms").source.as_deref(), Some("sms on day 5"));

        let calls = channels_of("calls", &person, &[]);
        assert_eq!(on(&calls, "phone").allowed, Some(true));
        assert_eq!(on(&calls, "email").allowed, None, "nobody asked");
        assert_eq!(on(&calls, "email").since, None);
    }

    #[test]
    fn a_companys_opt_out_is_shown_as_such() {
        let person = [word("news", "email", true, 9)];
        let company = [word("news", "any", false, 2)];
        let news = channels_of("news", &person, &company);
        assert_eq!(on(&news, "email").allowed, Some(false));
        assert!(on(&news, "email").by_company);
        assert_eq!(on(&news, "email").source.as_deref(), Some("any on day 2"));
        assert_eq!(on(&news, "sms").allowed, Some(false));
        assert!(on(&news, "sms").by_company);
    }

    #[test]
    fn a_company_that_agreed_does_not_speak_for_its_people() {
        let company = [word("news", "any", true, 2)];
        let news = channels_of("news", &[], &company);
        assert_eq!(on(&news, "email").allowed, None);
        assert!(!on(&news, "email").by_company);
    }
}
