//! N18-T7/T9: what a customer-facing bot may do for the person it talks to,
//! set by an administrator while the server runs.
//!
//! The setting names a web portal and one level for each kind of person:
//!
//! | Level | The bot may… |
//! |---|---|
//! | `knowledge` | answer from its knowledge scope only (the default) |
//! | `read` | also read records the person's portal role can read |
//! | `full` | also make the changes that role allows |
//!
//! **The level only narrows.** What exists to be allowed is the portal's own
//! permissions: a signed-in customer's one role, or the portal's visitor role
//! for someone who is not signed in ([`attome_portal::assistant`]). A level, a
//! blocked entity or a blocked action takes from that and never adds to it.
//!
//! **Nothing is copied into a session.** `resolve` reads the setting, the
//! sign-in and the role again for every step of a turn and for every action,
//! so a change, a sign-out or a disabled account applies to the next one, in
//! chats already open too.
//!
//! **Signing in.** Web chat redeems a code the signed-in portal page hands it
//! ([`sign_in`]). WhatsApp and SMS have no page: when the setting allows it
//! (`channel_sign_in`), the person asks to sign in, the account linked to the
//! record their message came from is sent a one-time code on the same channel
//! ([`send_sign_in_code`]), and the code they send back signs them in
//! ([`finish_sign_in_code`]). The channel handler reads the code before
//! anything is stored, so it never reaches the model, the transcript or a log.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_auth::otp::{OtpChannel, OtpOutcome, OtpSender};
use attome_core::EngineState;
use attome_db::Tx;
use attome_portal::assistant::{self, BotCaller, SignIn};
use attome_s2s::S2SClaims;
use attome_server::authz::{Authorized, Privilege, PrivilegeKey, area};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::actions::customer_records::{
    CUSTOMER_ACTIONS, CUSTOMER_RECORD_CREATE, CUSTOMER_RECORD_DELETE, CUSTOMER_RECORD_GET,
    CUSTOMER_RECORD_LIST, CUSTOMER_RECORD_LOOKUP, CUSTOMER_RECORD_TYPES, CUSTOMER_RECORD_UPDATE,
};
use crate::session::AgentSession;

/// The most entities one setting may block.
const MAX_BLOCKED: usize = 200;

/// Minutes without a message after which a chat's sign-in ends, by default,
/// at least and at most.
pub const DEFAULT_IDLE_MINUTES: i32 = 30;
const IDLE_MINUTES: std::ops::RangeInclusive<i32> = 5..=1440;

fn default_idle_minutes() -> i32 {
    DEFAULT_IDLE_MINUTES
}

/// How far the bot goes for one kind of person.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum AccessLevel {
    /// Answers from its knowledge scope only.
    #[default]
    Knowledge,
    /// Also reads the records the person's portal role can read.
    Read,
    /// Also makes the changes that role allows.
    Full,
}

impl AccessLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Knowledge => "knowledge",
            Self::Read => "read",
            Self::Full => "full",
        }
    }

    /// A value this build does not know is the narrowest level.
    fn from_stored(value: &str) -> Self {
        match value {
            "read" => Self::Read,
            "full" => Self::Full,
            _ => Self::Knowledge,
        }
    }
}

/// What a customer-facing bot may do, as stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct CustomerAccess {
    /// The portal whose customers and visitor role the bot serves; unset until
    /// an administrator saves the setting.
    pub webportal_id: Option<Uuid>,
    /// For a person who is not signed in.
    pub visitor_level: AccessLevel,
    /// For a signed-in customer.
    pub signed_in_level: AccessLevel,
    /// Entities the bot never reaches, whatever the role grants.
    pub blocked_entities: Vec<String>,
    /// Actions the bot never takes, e.g. `customer.record.delete`.
    pub blocked_actions: Vec<String>,
    /// Whether a customer may sign in on WhatsApp or SMS with a one-time code
    /// sent to the number their message came from. Off by default.
    pub channel_sign_in: bool,
    /// N18-T7: while the agent is in testing (AH6), it answers real customers
    /// on its chats in trial mode: reads run, every change is recorded for
    /// staff and not made, and the person is told nothing has changed yet.
    /// Off by default: an agent in testing then answers nobody.
    pub trial_with_customers: bool,
    /// Minutes without a message after which a chat's sign-in ends (5 to
    /// 1440; 30 by default). The person is then a visitor until they sign in
    /// again.
    pub signed_in_idle_minutes: i32,
    /// 0 until the setting is first saved.
    pub row_version: i64,
}

/// A new setting. It replaces the stored one.
#[derive(Debug, Clone, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SetCustomerAccess {
    /// A live web portal with accounts.
    pub webportal_id: Uuid,
    #[serde(default)]
    pub visitor_level: AccessLevel,
    #[serde(default)]
    pub signed_in_level: AccessLevel,
    #[serde(default)]
    pub blocked_entities: Vec<String>,
    #[serde(default)]
    pub blocked_actions: Vec<String>,
    /// Lets a customer sign in on WhatsApp or SMS with a one-time code.
    #[serde(default)]
    pub channel_sign_in: bool,
    /// Lets the agent answer customers in trial mode while it is in testing.
    #[serde(default)]
    pub trial_with_customers: bool,
    /// Minutes without a message after which a chat's sign-in ends: 5 to
    /// 1440, 30 when left out.
    #[serde(default = "default_idle_minutes")]
    pub signed_in_idle_minutes: i32,
    /// The `row_version` read; a stale one is refused with 409.
    #[serde(default)]
    pub row_version: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct AccessRow {
    webportal_id: Uuid,
    visitor_level: String,
    signed_in_level: String,
    blocked_entities: Vec<String>,
    blocked_actions: Vec<String>,
    channel_sign_in: bool,
    trial_with_customers: bool,
    signed_in_idle_minutes: i32,
    row_version: i64,
}

const ACCESS_COLUMNS: &str = "webportal_id, visitor_level, signed_in_level, blocked_entities, \
     blocked_actions, channel_sign_in, trial_with_customers, signed_in_idle_minutes, row_version";

impl From<AccessRow> for CustomerAccess {
    fn from(row: AccessRow) -> Self {
        Self {
            webportal_id: Some(row.webportal_id),
            visitor_level: AccessLevel::from_stored(&row.visitor_level),
            signed_in_level: AccessLevel::from_stored(&row.signed_in_level),
            blocked_entities: row.blocked_entities,
            blocked_actions: row.blocked_actions,
            channel_sign_in: row.channel_sign_in,
            trial_with_customers: row.trial_with_customers,
            signed_in_idle_minutes: row.signed_in_idle_minutes,
            row_version: row.row_version,
        }
    }
}

/// The actions a level gives a person, before their role is asked. Pure.
///
/// A visitor never changes or deletes: without an account there is nobody to
/// tie an existing record to.
fn actions_for(level: AccessLevel, signed_in: bool, blocked: &[String]) -> Vec<&'static str> {
    use crate::actions::customer_tasks::{CUSTOMER_FLOW_LIST, CUSTOMER_FLOW_RUN, TASK_READS};
    const RECORD_READS: [&str; 4] = [
        CUSTOMER_RECORD_TYPES,
        CUSTOMER_RECORD_LIST,
        CUSTOMER_RECORD_GET,
        CUSTOMER_RECORD_LOOKUP,
    ];
    let given: Vec<&'static str> = match (level, signed_in) {
        (AccessLevel::Knowledge, _) => Vec::new(),
        // A visitor has no account: no bill, order or cart, only the flows
        // the portal's visitor role was given (N18-T9).
        (AccessLevel::Read, false) => RECORD_READS
            .into_iter()
            .chain([CUSTOMER_FLOW_LIST])
            .collect(),
        (AccessLevel::Read, true) => RECORD_READS.into_iter().chain(TASK_READS).collect(),
        // A visitor changes or removes only what the same chat created
        // (`customer_records::write_plan`).
        (AccessLevel::Full, false) => RECORD_READS
            .into_iter()
            .chain([
                CUSTOMER_RECORD_CREATE,
                CUSTOMER_RECORD_UPDATE,
                CUSTOMER_RECORD_DELETE,
                CUSTOMER_FLOW_LIST,
                CUSTOMER_FLOW_RUN,
            ])
            .collect(),
        (AccessLevel::Full, true) => CUSTOMER_ACTIONS.to_vec(),
    };
    given
        .into_iter()
        .filter(|action| !blocked.iter().any(|b| b == action))
        .collect()
}

/// Who one bot session acts for, and what it may do for them now.
pub(crate) struct Resolved {
    pub caller: BotCaller,
    pub actions: Vec<&'static str>,
    pub blocked_entities: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct SessionAccessRow {
    #[sqlx(flatten)]
    access: AccessRow,
    customer_portal: Option<Uuid>,
    webportal_user_id: Option<Uuid>,
    auth_epoch: Option<i32>,
    family_id: Option<Uuid>,
}

/// Resolves a channel session, live. `None` when its agent has no setting, or
/// when nobody it could act for is admitted.
pub(crate) async fn resolve(db: &PgPool, session_id: Uuid) -> Result<Option<Resolved>, AppError> {
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let row: Option<SessionAccessRow> = sqlx::query_as(
        "SELECT a.webportal_id, a.visitor_level, a.signed_in_level, a.blocked_entities, \
                a.blocked_actions, a.channel_sign_in, a.trial_with_customers, \
                a.signed_in_idle_minutes, a.row_version, \
                c.webportal_id AS customer_portal, \
                c.webportal_user_id, c.auth_epoch, c.family_id \
           FROM agent_session s \
           JOIN customer_bot_access a ON a.agent_definition_ref = s.agent_definition_ref \
           LEFT JOIN agent_session_customer c ON c.agent_session_id = s.id \
            AND c.last_seen_at > now() - make_interval(mins => a.signed_in_idle_minutes) \
          WHERE s.id = $1 AND s.integration_system_id IS NOT NULL",
    )
    .bind(session_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)?;
    let Some(row) = row else { return Ok(None) };
    let portal = row.access.webportal_id;
    let access = CustomerAccess::from(row.access);
    let sign_in = match (
        row.customer_portal,
        row.webportal_user_id,
        row.auth_epoch,
        row.family_id,
    ) {
        // The setting may have moved to another portal since the sign-in.
        (Some(webportal_id), Some(webportal_user_id), Some(auth_epoch), Some(family_id))
            if webportal_id == portal =>
        {
            Some(SignIn {
                webportal_id,
                webportal_user_id,
                auth_epoch,
                family_id,
            })
        }
        _ => None,
    };
    let signed_in = match &sign_in {
        Some(sign_in) => assistant::signed_in(&mut conn, sign_in).await?,
        None => None,
    };
    // The customer is still here: their idle time starts again. At most once
    // a minute, so the steps of one turn do not each write.
    if signed_in.is_some() {
        sqlx::query(
            "UPDATE agent_session_customer SET last_seen_at = now() \
              WHERE agent_session_id = $1 AND last_seen_at < now() - interval '1 minute'",
        )
        .bind(session_id)
        .execute(&mut *conn)
        .await
        .map_err(AppError::internal)?;
    }
    // A sign-in that ended leaves the person what any visitor has.
    let caller = match signed_in {
        Some(caller) => Some(caller),
        None if access.visitor_level == AccessLevel::Knowledge => None,
        None => assistant::visitor(&mut conn, portal).await?,
    };
    Ok(caller.map(|caller| {
        let level = if caller.signed_in {
            access.signed_in_level
        } else {
            access.visitor_level
        };
        let actions = if caller.principal.role_id.is_some() {
            actions_for(level, caller.signed_in, &access.blocked_actions)
        } else {
            Vec::new()
        };
        Resolved {
            caller,
            actions,
            blocked_entities: access.blocked_entities,
        }
    }))
}

/// The customer actions to offer the model in `session` now; none outside a
/// channel session.
pub(crate) async fn offered(
    db: &PgPool,
    session: &AgentSession,
) -> Result<Vec<&'static str>, AppError> {
    if !session.anonymous_channel {
        return Ok(Vec::new());
    }
    Ok(resolve(db, session.id)
        .await?
        .map(|r| r.actions)
        .unwrap_or_default())
}

/// Signs the customer behind `code` in to the chat `session_id`.
///
/// The code must come from the portal the session's agent serves. A chat that
/// already speaks for one customer is never handed to another: its transcript
/// holds the first one's answers.
pub async fn sign_in(state: &EngineState, session_id: Uuid, code: &str) -> Result<(), AppError> {
    let refused =
        || AppError::Validation("the sign-in code is not valid or has expired".to_owned());
    let ring = state.base.pepper_ring();
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let sign_in = assistant::redeem_code(&mut tx, &ring, code)
        .await?
        .ok_or_else(refused)?;
    let serves: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_session s \
           JOIN customer_bot_access a ON a.agent_definition_ref = s.agent_definition_ref \
          WHERE s.id = $1 AND s.integration_system_id IS NOT NULL AND a.webportal_id = $2)",
    )
    .bind(session_id)
    .bind(sign_in.webportal_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if !serves {
        return Err(refused());
    }
    bind(
        state,
        tx,
        session_id,
        sign_in,
        false,
        "portal customer signed in to the chat assistant",
    )
    .await
}

/// Binds `sign_in` to the chat `session_id` and commits `tx`. `own_family` is
/// true for a sign-in the chat opened itself, which ends with the chat's
/// sign-out; a sign-in handed over from the portal page belongs to the page.
async fn bind(
    state: &EngineState,
    mut tx: Tx<'_>,
    session_id: Uuid,
    sign_in: SignIn,
    own_family: bool,
    how: &'static str,
) -> Result<(), AppError> {
    if assistant::signed_in(&mut tx, &sign_in).await?.is_none() {
        return Err(AppError::Validation(
            "the sign-in code is not valid or has expired".to_owned(),
        ));
    }
    let before: Option<(Uuid, bool)> = sqlx::query_as(
        "SELECT family_id, own_family FROM agent_session_customer \
          WHERE agent_session_id = $1 FOR UPDATE",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let bound = sqlx::query(
        "INSERT INTO agent_session_customer \
           (agent_session_id, webportal_id, webportal_user_id, auth_epoch, family_id, own_family) \
         VALUES ($1, $2, $3, $4, $5, $6) \
         ON CONFLICT (agent_session_id) DO UPDATE SET \
           auth_epoch = EXCLUDED.auth_epoch, family_id = EXCLUDED.family_id, \
           own_family = EXCLUDED.own_family, verified_at = NOW(), last_seen_at = NOW() \
         WHERE agent_session_customer.webportal_user_id = EXCLUDED.webportal_user_id \
           AND agent_session_customer.webportal_id = EXCLUDED.webportal_id",
    )
    .bind(session_id)
    .bind(sign_in.webportal_id)
    .bind(sign_in.webportal_user_id)
    .bind(sign_in.auth_epoch)
    .bind(sign_in.family_id)
    .bind(own_family)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if bound.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "this chat belongs to another signed-in customer; start a new chat",
        ));
    }
    // The chat's own earlier sign-in for the same customer is replaced: end it.
    if let Some((family, true)) = before
        && family != sign_in.family_id
    {
        assistant::close_chat_sign_in(&mut tx, family).await?;
    }
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Login,
            Uuid::nil(),
            "webportal_user",
            Some(sign_in.webportal_user_id),
        )
        .portal_actor(sign_in.webportal_user_id)
        .named(how),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(())
}

/// What a one-time code for the chat `session_id` is for: a code is good for
/// one chat only.
fn code_purpose(session_id: Uuid) -> String {
    format!("chat_sign_in:{session_id}")
}

/// The portal of a channel session whose setting lets customers sign in with
/// a code sent on the channel.
async fn code_sign_in_portal(
    conn: &mut sqlx::PgConnection,
    session_id: Uuid,
) -> Result<Option<Uuid>, AppError> {
    sqlx::query_scalar(
        "SELECT a.webportal_id FROM agent_session s \
           JOIN customer_bot_access a ON a.agent_definition_ref = s.agent_definition_ref \
          WHERE s.id = $1 AND s.integration_system_id IS NOT NULL AND a.channel_sign_in",
    )
    .bind(session_id)
    .fetch_optional(&mut *conn)
    .await
    .map_err(AppError::internal)
}

/// Whether customers may sign in to the chat `session_id` with a code sent on
/// its channel.
pub async fn code_sign_in_offered(state: &EngineState, session_id: Uuid) -> Result<bool, AppError> {
    let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
    Ok(code_sign_in_portal(&mut conn, session_id).await?.is_some())
}

/// Sends a sign-in code for the chat `session_id` to the person a WhatsApp or
/// SMS message came from, when the setting allows it and exactly one account
/// of its portal is linked to `party`, the sender's record. The account the
/// code went to, or `None`. The person is told the same either way, so a
/// number does not reveal whether it has an account.
pub async fn send_sign_in_code<S: OtpSender>(
    state: &EngineState,
    session_id: Uuid,
    party: (&str, Uuid),
    channel: OtpChannel,
    sender: &S,
) -> Result<Option<Uuid>, AppError> {
    let account = {
        let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
        let Some(portal) = code_sign_in_portal(&mut conn, session_id).await? else {
            return Ok(None);
        };
        let registry = std::sync::Arc::clone(&state.entities.load());
        assistant::account_for_party(&mut conn, &registry, portal, party).await?
    };
    match account {
        Some(account) => issue_sign_in_code(state, session_id, account, channel, sender).await,
        None => Ok(None),
    }
}

/// Sends `account` a sign-in code for the chat `session_id`, when the setting
/// allows it and the account may sign in this way (no two-step sign-in, which
/// a channel cannot carry out). Earlier codes for the chat stop working.
pub async fn issue_sign_in_code<S: OtpSender>(
    state: &EngineState,
    session_id: Uuid,
    account: Uuid,
    channel: OtpChannel,
    sender: &S,
) -> Result<Option<Uuid>, AppError> {
    {
        let mut conn = state.base.db.acquire().await.map_err(AppError::internal)?;
        let Some(portal) = code_sign_in_portal(&mut conn, session_id).await? else {
            return Ok(None);
        };
        if !assistant::code_sign_in_allowed(&mut conn, portal, account).await? {
            return Ok(None);
        }
    }
    attome_auth::otp::issue(
        &state.base.db,
        &state.base.pepper_ring(),
        sender,
        account,
        &code_purpose(session_id),
        channel,
    )
    .await?;
    Ok(Some(account))
}

/// Signs `account` in to the chat `session_id` when `presented` is the code
/// [`issue_sign_in_code`] sent: once, in time and within its tries. Whether it
/// did. A chat that already speaks for another customer stays with them
/// (`Conflict`).
pub async fn finish_sign_in_code(
    state: &EngineState,
    session_id: Uuid,
    account: Uuid,
    presented: &str,
) -> Result<bool, AppError> {
    let ring = state.base.pepper_ring();
    let outcome = attome_auth::otp::verify(
        &state.base.db,
        &ring,
        account,
        &code_purpose(session_id),
        presented,
    )
    .await?;
    if outcome != OtpOutcome::Verified {
        return Ok(false);
    }
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let Some(portal) = code_sign_in_portal(&mut tx, session_id).await? else {
        return Ok(false);
    };
    let Some(sign_in) = assistant::open_chat_sign_in(&mut tx, &ring, portal, account).await? else {
        return Ok(false);
    };
    match bind(
        state,
        tx,
        session_id,
        sign_in,
        true,
        "portal customer signed in to the chat assistant with a code sent on the channel",
    )
    .await
    {
        Ok(()) => Ok(true),
        Err(AppError::Validation(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

/// The portal's own trusted servers (D-779) hold this privilege; the same
/// grant lets them hand a chat the customer they have signed in.
#[derive(Debug)]
pub struct TrustedLogin;
impl PrivilegeKey for TrustedLogin {
    const KEY: &'static str = "webportal.trusted_login";
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct HostSignInBody {
    /// The portal account the host website has signed in, as its trusted
    /// login answered it (`user_id`).
    pub webportal_user_id: Uuid,
}

/// N18-T5: the website hosting the chat signs `account` in to the chat
/// `session_id`. Only a signed server of the portal the chat's agent serves,
/// with that portal's trusted server login on, may: the person's browser
/// never can. The sign-in is the chat's own and ends with it, as a code
/// sign-in does; an account with two-step sign-in, or not of that portal, is
/// refused, and a chat already speaking for another customer stays with them.
pub async fn host_sign_in(
    state: &EngineState,
    session_id: Uuid,
    account: Uuid,
) -> Result<(), AppError> {
    let refused =
        || AppError::Validation("this chat cannot be signed in to this account".to_owned());
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let portal: Option<Uuid> = sqlx::query_scalar(
        "SELECT a.webportal_id FROM agent_session s \
           JOIN customer_bot_access a ON a.agent_definition_ref = s.agent_definition_ref \
          WHERE s.id = $1 AND s.integration_system_id IS NOT NULL",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let Some(portal) = portal else {
        return Err(AppError::NotFound);
    };
    if !attome_portal::policy::load(&mut tx, portal)
        .await?
        .trusted_server_login
    {
        return Err(AppError::Forbidden);
    }
    let ring = state.base.pepper_ring();
    let sign_in = assistant::open_chat_sign_in(&mut tx, &ring, portal, account)
        .await?
        .ok_or_else(refused)?;
    bind(
        state,
        tx,
        session_id,
        sign_in,
        true,
        "portal customer signed in to the chat assistant by the website hosting it",
    )
    .await
}

/// Sign a customer in to a chat from the website hosting it
///
/// For a portal's own trusted server, over S2S, with the portal's trusted server login on: the
/// chat `session_id` speaks for the portal account the server has signed in, until the chat's
/// sign-in ends.
#[utoipa::path(
    post,
    path = "/api/v1/s2s/ai/chats/{session_id}/sign-in",
    operation_id = "ai_chat_host_sign_in",
    tag = "ai",
    params(("session_id" = Uuid, Path, description = "The web chat's session id")),
    request_body = HostSignInBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[
        (attome_audit::AuditCategory::Security, AuditOperation::Login),
    ])))),
    responses(
        (status = 204, description = "The chat speaks for the account"),
        (status = 401, description = "Not an S2S request", body = ErrorResponse),
        (status = 403, description = "The client lacks webportal.trusted_login, or the portal does not allow trusted login", body = ErrorResponse),
        (status = 404, description = "No such web chat", body = ErrorResponse),
        (status = 409, description = "The chat speaks for another customer", body = ErrorResponse),
        (status = 422, description = "The account cannot sign in this way", body = ErrorResponse),
    ),
)]
async fn host_sign_in_route(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<TrustedLogin>>,
    s2s: Option<Extension<S2SClaims>>,
    Path(session_id): Path<Uuid>,
    Json(body): Json<HostSignInBody>,
) -> Result<axum::http::StatusCode, AppError> {
    // A staff admin passes the privilege check; only a signed server may.
    if s2s.is_none() {
        return Err(AppError::Forbidden);
    }
    host_sign_in(&state, session_id, body.webportal_user_id).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// N18-T7: whether the agent `definition` may answer customers in trial mode
/// while it is in testing.
pub async fn trial_with_customers(db: &PgPool, definition: Uuid) -> Result<bool, AppError> {
    let on: Option<bool> = sqlx::query_scalar(
        "SELECT trial_with_customers FROM customer_bot_access WHERE agent_definition_ref = $1",
    )
    .bind(definition)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    Ok(on == Some(true))
}

/// Ends the chat's sign-in; whether it had one. A sign-in the chat opened
/// itself ends with it; one handed over from the portal page leaves the page
/// signed in.
pub async fn sign_out(state: &EngineState, session_id: Uuid) -> Result<bool, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let ended: Option<(Uuid, Uuid, bool)> = sqlx::query_as(
        "DELETE FROM agent_session_customer WHERE agent_session_id = $1 \
         RETURNING webportal_user_id, family_id, own_family",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let Some((user, family, own)) = ended else {
        return Ok(false);
    };
    if own {
        assistant::close_chat_sign_in(&mut tx, family).await?;
    }
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Security,
            AuditOperation::Logout,
            Uuid::nil(),
            "webportal_user",
            Some(user),
        )
        .portal_actor(user)
        .named("portal customer signed out of the chat assistant"),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    crate::customer_confirm::drop_waiting(state, session_id).await?;
    Ok(true)
}

/// `text` without case, spaces at the ends or closing punctuation.
fn plain(text: &str) -> String {
    text.trim()
        .trim_end_matches(['.', '!', '?', '\u{061F}'])
        .trim()
        .to_lowercase()
}

/// Whether a message asks to sign in, in English or Arabic. Pure.
pub fn asks_to_sign_in(text: &str) -> bool {
    matches!(
        plain(text).as_str(),
        "sign in"
            | "signin"
            | "sign me in"
            | "log in"
            | "login"
            | "تسجيل الدخول"
            | "تسجيل دخول"
            | "سجل دخولي"
            | "دخول"
    )
}

/// Whether a message asks to sign out, in English or Arabic. Pure.
pub fn asks_to_sign_out(text: &str) -> bool {
    matches!(
        plain(text).as_str(),
        "sign out"
            | "signout"
            | "sign me out"
            | "log out"
            | "logout"
            | "تسجيل الخروج"
            | "تسجيل خروج"
            | "سجل خروجي"
            | "خروج"
    )
}

/// Whether a message is only a six-digit code (Arabic digits too, spaces and
/// dashes allowed). Pure.
pub fn looks_like_code(text: &str) -> bool {
    let text = text.trim();
    text.chars().all(|c| {
        c.is_whitespace()
            || c == '-'
            || c.is_ascii_digit()
            || matches!(c, '\u{0660}'..='\u{0669}' | '\u{06F0}'..='\u{06F9}')
    }) && attome_auth::otp::normalize_digits(text).len() == 6
}

/// Checks what can be checked without the database. Pure.
fn validate(body: &SetCustomerAccess) -> Result<(), AppError> {
    if let Some(unknown) = body
        .blocked_actions
        .iter()
        .find(|a| !CUSTOMER_ACTIONS.contains(&a.as_str()))
    {
        return Err(AppError::Validation(format!(
            "blocked_actions names '{unknown}', which is not a customer action"
        )));
    }
    if !IDLE_MINUTES.contains(&body.signed_in_idle_minutes) {
        return Err(AppError::Validation(format!(
            "signed_in_idle_minutes is {} to {} minutes",
            IDLE_MINUTES.start(),
            IDLE_MINUTES.end()
        )));
    }
    if body.blocked_entities.len() > MAX_BLOCKED {
        return Err(AppError::Validation(format!(
            "blocked_entities has at most {MAX_BLOCKED} names"
        )));
    }
    Ok(())
}

/// Get what a customer-facing agent may do
///
/// What the agent may do for visitors and for signed-in customers in web chat, WhatsApp and SMS. An
/// agent with no setting answers from its knowledge only. AI administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/ai/agents/{id}/customer-access",
    operation_id = "get_agent_customer_access",
    tag = "action",
    params(("id" = Uuid, Path, description = "The agent definition the channel's bot uses")),
    responses(
        (status = 200, description = "The setting, or the defaults", body = CustomerAccess),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_access(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Ai>>,
    Path(agent_id): Path<Uuid>,
) -> Result<Json<CustomerAccess>, AppError> {
    let row: Option<AccessRow> = sqlx::query_as(&format!(
        "SELECT {ACCESS_COLUMNS} FROM customer_bot_access WHERE agent_definition_ref = $1"
    ))
    .bind(agent_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(Json(row.map_or_else(
        || CustomerAccess {
            webportal_id: None,
            visitor_level: AccessLevel::Knowledge,
            signed_in_level: AccessLevel::Knowledge,
            blocked_entities: Vec::new(),
            blocked_actions: Vec::new(),
            channel_sign_in: false,
            trial_with_customers: false,
            signed_in_idle_minutes: DEFAULT_IDLE_MINUTES,
            row_version: 0,
        },
        CustomerAccess::from,
    )))
}

/// Set what a customer-facing agent may do
///
/// Sets the web portal the agent serves and how far it goes for visitors and for signed-in customers
/// (`knowledge`, `read` or `full`, within their portal role), and whether customers may sign in on
/// WhatsApp and SMS with a one-time code. Applies to the next message, in open chats too. AI
/// administrators only. Audited.
#[utoipa::path(
    put,
    path = "/api/v1/admin/ai/agents/{id}/customer-access",
    operation_id = "set_agent_customer_access",
    tag = "action",
    params(("id" = Uuid, Path, description = "The agent definition the channel's bot uses")),
    request_body = SetCustomerAccess,
    responses(
        (status = 200, description = "The stored setting", body = CustomerAccess),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 409, description = "The setting changed since row_version", body = ErrorResponse),
        (status = 422, description = "No such portal, or an unknown entity or action", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn set_access(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Ai>>,
    Path(agent_id): Path<Uuid>,
    Json(body): Json<SetCustomerAccess>,
) -> Result<Json<CustomerAccess>, AppError> {
    validate(&body)?;
    {
        // A misspelled name would block nothing without saying so.
        let registry = state.entities.load();
        if let Some(unknown) = body
            .blocked_entities
            .iter()
            .find(|e| registry.get(e.as_str()).is_none())
        {
            return Err(AppError::Validation(format!(
                "blocked_entities names '{unknown}', which is not an entity"
            )));
        }
    }
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    if !assistant::portal_usable(&mut tx, body.webportal_id).await? {
        return Err(AppError::Validation(
            "webportal_id is not an enabled web portal with accounts".into(),
        ));
    }
    let stored: Option<i64> = sqlx::query_scalar(
        "SELECT row_version FROM customer_bot_access WHERE agent_definition_ref = $1 FOR UPDATE",
    )
    .bind(agent_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if let Some(expected) = body.row_version
        && expected != stored.unwrap_or(0)
    {
        return Err(AppError::Conflict(
            "the customer access setting changed since it was read",
        ));
    }
    let row: AccessRow = sqlx::query_as(&format!(
        "INSERT INTO customer_bot_access \
           (agent_definition_ref, webportal_id, visitor_level, signed_in_level, \
            blocked_entities, blocked_actions, channel_sign_in, signed_in_idle_minutes, \
            updated_by, trial_with_customers) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
         ON CONFLICT (agent_definition_ref) DO UPDATE SET \
           webportal_id = EXCLUDED.webportal_id, visitor_level = EXCLUDED.visitor_level, \
           signed_in_level = EXCLUDED.signed_in_level, \
           blocked_entities = EXCLUDED.blocked_entities, \
           blocked_actions = EXCLUDED.blocked_actions, \
           channel_sign_in = EXCLUDED.channel_sign_in, \
           trial_with_customers = EXCLUDED.trial_with_customers, \
           signed_in_idle_minutes = EXCLUDED.signed_in_idle_minutes, \
           updated_by = EXCLUDED.updated_by, \
           updated_at = now(), row_version = customer_bot_access.row_version + 1 \
         RETURNING {ACCESS_COLUMNS}"
    ))
    .bind(agent_id)
    .bind(body.webportal_id)
    .bind(body.visitor_level.as_str())
    .bind(body.signed_in_level.as_str())
    .bind(&body.blocked_entities)
    .bind(&body.blocked_actions)
    .bind(body.channel_sign_in)
    .bind(body.signed_in_idle_minutes)
    .bind(ctx.user_id)
    .bind(body.trial_with_customers)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    write_security_event(
        &mut tx,
        &attome_audit::audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "customer_bot_access",
            Some(agent_id),
        )
        .named("ai.customer_access.set")
        .comment(format!(
            "agent {agent_id}: visitors {}, signed-in customers {}, portal {}; {} entities and \
             {} actions blocked; sign-in by code on WhatsApp and SMS {}; signed out after {} \
             idle minutes; trial with customers {}",
            body.visitor_level.as_str(),
            body.signed_in_level.as_str(),
            body.webportal_id,
            body.blocked_entities.len(),
            body.blocked_actions.len(),
            if body.channel_sign_in { "on" } else { "off" },
            body.signed_in_idle_minutes,
            if body.trial_with_customers {
                "on"
            } else {
                "off"
            },
        )),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(Json(row.into()))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/ai/agents/{id}/customer-access",
            get(get_access).put(set_access),
        )
        .route(
            "/api/v1/s2s/ai/chats/{session_id}/sign-in",
            post(host_sign_in_route),
        )
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(get_access, set_access, host_sign_in_route),
    components(schemas(AccessLevel, CustomerAccess, SetCustomerAccess, HostSignInBody))
)]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::customer_tasks::{
        CUSTOMER_FLOW_LIST, CUSTOMER_FLOW_RUN, CUSTOMER_INVOICE_OPEN, CUSTOMER_INVOICE_PAY,
        CUSTOMER_SHOP_CHECKOUT,
    };

    // N18-T4: read gives the portal reads, full everything; a visitor has no
    // account, so only the flows of the visitor role.
    #[test]
    fn the_portal_operations_follow_the_level() {
        let read = actions_for(AccessLevel::Read, true, &[]);
        assert!(read.contains(&CUSTOMER_INVOICE_OPEN));
        assert!(!read.contains(&CUSTOMER_INVOICE_PAY));
        assert!(!read.contains(&CUSTOMER_SHOP_CHECKOUT));
        let full = actions_for(
            AccessLevel::Full,
            true,
            &[CUSTOMER_SHOP_CHECKOUT.to_owned()],
        );
        assert!(full.contains(&CUSTOMER_INVOICE_PAY));
        assert!(!full.contains(&CUSTOMER_SHOP_CHECKOUT));
        let visitor = actions_for(AccessLevel::Full, false, &[]);
        assert!(visitor.contains(&CUSTOMER_FLOW_RUN));
        assert!(!visitor.contains(&CUSTOMER_INVOICE_OPEN));
        let browsing = actions_for(AccessLevel::Read, false, &[]);
        assert!(browsing.contains(&CUSTOMER_FLOW_LIST));
        assert!(!browsing.contains(&CUSTOMER_FLOW_RUN));
        assert!(actions_for(AccessLevel::Knowledge, true, &[]).is_empty());
    }

    #[test]
    fn knowledge_gives_no_record_action_to_anyone() {
        for signed_in in [false, true] {
            assert!(actions_for(AccessLevel::Knowledge, signed_in, &[]).is_empty());
        }
        assert_eq!(AccessLevel::default(), AccessLevel::Knowledge);
        assert_eq!(
            AccessLevel::from_stored("everything"),
            AccessLevel::Knowledge
        );
    }

    #[test]
    fn a_visitor_creates_and_may_change_only_its_own() {
        // Update and delete are offered; `write_plan` admits them only on a
        // record the same chat created.
        let visitor = actions_for(AccessLevel::Full, false, &[]);
        assert!(visitor.contains(&CUSTOMER_RECORD_CREATE));
        assert!(visitor.contains(&CUSTOMER_RECORD_UPDATE));
        assert!(visitor.contains(&CUSTOMER_RECORD_DELETE));
        assert!(!visitor.contains(&crate::actions::customer_tasks::CUSTOMER_INVOICE_PAY));
        assert_eq!(
            actions_for(AccessLevel::Full, true, &[]).len(),
            CUSTOMER_ACTIONS.len()
        );
    }

    #[test]
    fn read_gives_no_write_and_a_blocked_action_is_gone() {
        let read = actions_for(AccessLevel::Read, true, &[]);
        assert!(!read.contains(&CUSTOMER_RECORD_CREATE));
        let blocked = [CUSTOMER_RECORD_DELETE.to_owned()];
        let full = actions_for(AccessLevel::Full, true, &blocked);
        assert!(full.contains(&CUSTOMER_RECORD_UPDATE));
        assert!(!full.contains(&CUSTOMER_RECORD_DELETE));
    }

    #[test]
    fn an_unknown_blocked_action_is_refused() {
        let body = |actions: &[&str]| SetCustomerAccess {
            webportal_id: Uuid::nil(),
            visitor_level: AccessLevel::Knowledge,
            signed_in_level: AccessLevel::Full,
            blocked_entities: Vec::new(),
            blocked_actions: actions.iter().map(|a| (*a).to_owned()).collect(),
            channel_sign_in: false,
            trial_with_customers: false,
            signed_in_idle_minutes: DEFAULT_IDLE_MINUTES,
            row_version: None,
        };
        assert!(validate(&body(&[CUSTOMER_RECORD_DELETE])).is_ok());
        assert!(validate(&body(&["record.delete"])).is_err());
        for (minutes, ok) in [(4, false), (5, true), (1440, true), (1441, false)] {
            let set = SetCustomerAccess {
                signed_in_idle_minutes: minutes,
                ..body(&[])
            };
            assert_eq!(validate(&set).is_ok(), ok, "{minutes}");
        }
    }

    #[test]
    fn sign_in_and_out_are_asked_in_english_and_arabic() {
        for asked in [
            "sign in",
            "Sign in!",
            " LOGIN ",
            "تسجيل الدخول",
            "سجل دخولي؟",
        ] {
            assert!(asks_to_sign_in(asked), "{asked}");
            assert!(!asks_to_sign_out(asked), "{asked}");
        }
        for asked in ["sign out", "Log out.", "تسجيل الخروج"] {
            assert!(asks_to_sign_out(asked), "{asked}");
            assert!(!asks_to_sign_in(asked), "{asked}");
        }
        // A sentence is a question for the bot, not a request to sign in.
        assert!(!asks_to_sign_in("how do I sign in to the portal?"));
    }

    #[test]
    fn only_a_bare_six_digit_message_is_a_code() {
        for code in ["123456", " 123 456 ", "123-456", "١٢٣٤٥٦"] {
            assert!(looks_like_code(code), "{code}");
        }
        for text in ["12345", "1234567", "my code is 123456", "order 123456", ""] {
            assert!(!looks_like_code(text), "{text}");
        }
    }
}
