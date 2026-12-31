//! The marketing consent rule (roadmap E27-T1/E27-T2), shared by every
//! engine that sends: `attome-compliance` owns the ledger (`consent_event`,
//! `consent_current`) and its routes, and senders such as
//! `attome-notification` — which may not depend on `attome-compliance` —
//! ask the same rule here before a marketing message goes out.
//!
//! [`decide`]: a send is allowed only with a grant in force for the purpose
//! on that channel (or on `any`), and no withdrawal on the account; anything
//! missing refuses. A message that needs no consent (an invoice, a password)
//! does not ask.
//!
//! Nothing goes to somebody who asked that their data not be used (R1-T1,
//! [`crate::processing_restriction`]), whatever they agreed to before.
//!
//! A sender asks [`decision`] (or [`allowed`]) about one person and
//! [`allowed_among`] about many. Both find the account a contact belongs to
//! themselves, so no sender can forget an opt-out of the whole account.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

use attome_types::AppError;

use crate::EngineState;

/// The channels a person is reached on. A ledger row for `any` covers them
/// all.
pub const CHANNELS: [&str; 5] = ["email", "sms", "whatsapp", "phone", "ads"];

/// One state row of `consent_current`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConsentState {
    pub channel: String,
    pub granted: bool,
    pub at: DateTime<Utc>,
}

/// The gate's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Allowed,
    NoConsent,
    Withdrawn,
    AccountOptOut,
    /// The person asked that their data be kept and not used (R1-T1).
    Restricted,
}

impl Decision {
    pub fn allowed(self) -> bool {
        matches!(self, Self::Allowed)
    }
}

/// The latest state that applies to `channel`: the channel's own row, or the
/// `any` row when that is newer. Pure.
pub fn newest<'a>(states: &'a [ConsentState], channel: &str) -> Option<&'a ConsentState> {
    states
        .iter()
        .filter(|s| s.channel == channel || s.channel == "any")
        .max_by_key(|s| (s.at, s.channel != "any"))
}

/// Whether the latest state that applies to `channel` is a grant.
fn applicable(states: &[ConsentState], channel: &str) -> Option<bool> {
    newest(states, channel).map(|s| s.granted)
}

/// Whether a message on `channel` may go to the person. `person` and
/// `account` are the current rows for the purpose. Pure.
pub fn decide(person: &[ConsentState], account: &[ConsentState], channel: &str) -> Decision {
    if applicable(account, channel) == Some(false) {
        return Decision::AccountOptOut;
    }
    match applicable(person, channel) {
        Some(true) => Decision::Allowed,
        Some(false) => Decision::Withdrawn,
        None => Decision::NoConsent,
    }
}

/// The current rows of one subject for a purpose.
pub async fn current(
    conn: &mut sqlx::PgConnection,
    subject_entity: &str,
    subject_id: Uuid,
    purpose_key: &str,
) -> Result<Vec<ConsentState>, AppError> {
    let rows: Vec<(String, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT channel, status, updated_at FROM consent_current \
         WHERE subject_entity = $1 AND subject_id = $2 AND purpose_key = $3",
    )
    .bind(subject_entity)
    .bind(subject_id)
    .bind(purpose_key)
    .fetch_all(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    Ok(rows
        .into_iter()
        .map(|(channel, status, at)| ConsentState {
            channel,
            granted: status == "granted",
            at,
        })
        .collect())
}

/// The gate for one send: whether the person's data may be used at all, then
/// [`decide`] with the person's and the account's rows. For a sender that
/// knows the account, or that writes to somebody who has none (a user of this
/// system); any other asks [`decision`].
pub async fn gate(
    conn: &mut sqlx::PgConnection,
    person: (&str, Uuid),
    account: Option<Uuid>,
    purpose_key: &str,
    channel: &str,
) -> Result<Decision, AppError> {
    if crate::processing_restriction::record_is_restricted(&mut *conn, person.0, person.1).await? {
        return Ok(Decision::Restricted);
    }
    let person_rows = current(&mut *conn, person.0, person.1, purpose_key).await?;
    let account_rows = match account {
        Some(account) => current(&mut *conn, "account", account, purpose_key).await?,
        None => Vec::new(),
    };
    Ok(decide(&person_rows, &account_rows, channel))
}

/// Whether contacts know the account they belong to: the CRM pack may not be
/// installed.
fn contacts_have_accounts(state: &EngineState) -> bool {
    state
        .entities
        .load()
        .get("contact")
        .is_some_and(|meta| meta.attrs.iter().any(|a| a.logicalname == "account_ref"))
}

/// The accounts whose opt-out also stops messages to `people`: a contact's,
/// by the contact's id.
async fn accounts_of(
    conn: &mut sqlx::PgConnection,
    state: &EngineState,
    people: &[(&str, Uuid)],
) -> Result<HashMap<Uuid, Uuid>, AppError> {
    let contacts: Vec<Uuid> = people
        .iter()
        .filter(|(entity, _)| *entity == "contact")
        .map(|(_, id)| *id)
        .collect();
    if contacts.is_empty() || !contacts_have_accounts(state) {
        return Ok(HashMap::new());
    }
    let found: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT id, account_ref FROM contact WHERE id = ANY($1) AND account_ref IS NOT NULL",
    )
    .bind(&contacts)
    .fetch_all(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(found.into_iter().collect())
}

/// The account whose opt-out also stops messages to `person`: a contact's.
pub async fn account_of(
    conn: &mut sqlx::PgConnection,
    state: &EngineState,
    person: (&str, Uuid),
) -> Result<Option<Uuid>, AppError> {
    let mut accounts = accounts_of(conn, state, &[person]).await?;
    Ok(accounts.remove(&person.1))
}

/// Whether a message for this purpose may go to one person on `channel` now,
/// and if not, why.
pub async fn decision(
    conn: &mut sqlx::PgConnection,
    state: &EngineState,
    person: (&str, Uuid),
    purpose_key: &str,
    channel: &str,
) -> Result<Decision, AppError> {
    let account = account_of(&mut *conn, state, person).await?;
    gate(conn, person, account, purpose_key, channel).await
}

/// [`decision`] as a yes or no, on a connection of its own.
pub async fn allowed(
    state: &EngineState,
    person: (&str, Uuid),
    purpose_key: &str,
    channel: &str,
) -> Result<bool, AppError> {
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    let decision = decision(&mut conn, state, person, purpose_key, channel).await?;
    Ok(decision.allowed())
}

/// How many people one statement of [`allowed_among`] asks about.
const PEOPLE_AT_ONCE: usize = 5_000;

/// [`decision`] for many people at once: those of `people` who may get a
/// message for this purpose on at least one of `channels` now. A sender that
/// has not settled on a channel yet names all its [`CHANNELS`].
pub async fn allowed_among<'a>(
    conn: &mut sqlx::PgConnection,
    state: &EngineState,
    people: &[(&'a str, Uuid)],
    purpose_key: &str,
    channels: &[&str],
) -> Result<HashSet<(&'a str, Uuid)>, AppError> {
    let mut allowed = HashSet::new();
    for some in people.chunks(PEOPLE_AT_ONCE) {
        let ids: Vec<Uuid> = some.iter().map(|(_, id)| *id).collect();
        let restricted = crate::processing_restriction::restricted_among(&mut *conn, &ids).await?;
        let accounts = accounts_of(&mut *conn, state, some).await?;
        let subjects: HashSet<(&str, Uuid)> = some
            .iter()
            .copied()
            .chain(accounts.values().map(|account| ("account", *account)))
            .collect();
        let (entities, ids): (Vec<&str>, Vec<Uuid>) = subjects.into_iter().unzip();
        let rows: Vec<(String, Uuid, String, String, DateTime<Utc>)> = sqlx::query_as(
            "SELECT c.subject_entity, c.subject_id, c.channel, c.status, c.updated_at \
               FROM unnest($1::text[], $2::uuid[]) AS asked (entity, id) \
               JOIN consent_current c \
                 ON c.subject_entity = asked.entity AND c.subject_id = asked.id \
              WHERE c.purpose_key = $3",
        )
        .bind(&entities)
        .bind(&ids)
        .bind(purpose_key)
        .fetch_all(&mut *conn)
        .await
        .map_err(AppError::internal)?;
        let mut said: HashMap<(String, Uuid), Vec<ConsentState>> = HashMap::new();
        for (entity, id, channel, status, at) in rows {
            said.entry((entity, id)).or_default().push(ConsentState {
                channel,
                granted: status == "granted",
                at,
            });
        }
        let nothing = Vec::new();
        for &(entity, id) in some.iter().filter(|(_, id)| !restricted.contains(id)) {
            let own = said.get(&(entity.to_owned(), id)).unwrap_or(&nothing);
            let account = accounts
                .get(&id)
                .and_then(|account| said.get(&("account".to_owned(), *account)))
                .unwrap_or(&nothing);
            if channels
                .iter()
                .any(|channel| decide(own, account, channel).allowed())
            {
                allowed.insert((entity, id));
            }
        }
    }
    Ok(allowed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(day: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 10, day, 9, 0, 0)
            .single()
            .unwrap_or_default()
    }

    fn state(channel: &str, granted: bool, day: u32) -> ConsentState {
        ConsentState {
            channel: channel.into(),
            granted,
            at: at(day),
        }
    }

    #[test]
    fn missing_consent_fails_closed() {
        assert_eq!(decide(&[], &[], "email"), Decision::NoConsent);
        assert!(!Decision::NoConsent.allowed());
    }

    #[test]
    fn a_channel_grant_and_the_any_row() {
        let person = [state("any", true, 1), state("sms", false, 5)];
        assert_eq!(decide(&person, &[], "email"), Decision::Allowed);
        assert_eq!(decide(&person, &[], "sms"), Decision::Withdrawn);
        let later_any = [state("sms", false, 5), state("any", true, 9)];
        assert_eq!(
            decide(&later_any, &[], "sms"),
            Decision::Allowed,
            "a newer grant for every channel replaces the older sms withdrawal"
        );
    }

    #[test]
    fn of_two_words_at_one_moment_the_channels_own_counts() {
        let states = [state("any", true, 3), state("sms", false, 3)];
        assert_eq!(newest(&states, "sms").map(|s| s.granted), Some(false));
        assert_eq!(newest(&states, "email").map(|s| s.granted), Some(true));
        assert_eq!(newest(&[], "email"), None);
    }

    #[test]
    fn an_account_opt_out_beats_the_person() {
        let person = [state("email", true, 3)];
        let account = [state("any", false, 2)];
        assert_eq!(decide(&person, &account, "email"), Decision::AccountOptOut);
    }
}
