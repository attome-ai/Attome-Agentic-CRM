//! N18-T1: WhatsApp and SMS conversations answered by the channel's bot.
//!
//! A WhatsApp or SMS system whose config names a `bot`
//! (`attome_ai::bot::BotConfig`) has each inbound message from a known
//! person answered by that agent: the inbound handler queues a `bot_reply`
//! job ([`enqueue`]) instead of routing the conversation to its queue, and
//! the job ([`run`]) takes the person's turn in their own session (one per
//! system and record, `bot_thread`), then sends the answer on the channel
//! and writes it on the person's timeline. A model turn is too slow for the
//! provider's webhook deadline, which is why it runs as a job.
//!
//! **Hand-off.** When the person asks for a person, or the turn hands off
//! (`attome_ai::bot::reply`), the thread is marked handed off, the
//! conversation is routed to the system's `queue_id` (J10, as without a
//! bot) and the person is told; from then on the bot is silent on that
//! thread and every message is routed. When the assistant cannot answer
//! (switched off, no model, a fault) the message is routed too, without
//! marking the thread: people on a messaging channel are not left waiting.
//!
//! **Idempotent.** A thread remembers the last message it answered; a
//! retried job for it does nothing.
//!
//! **Signing in (N18-T5).** When the agent's customer access allows it, a
//! person who sends "sign in" is sent a one-time code on the same channel,
//! for the one portal account linked to their record, and is told the same
//! whether or not one is: [`CODE_SENT`]. Their next message, when it is only
//! the code, is read by the inbound handler before anything is stored
//! (`read_sign_in_code`): the timeline gets [`SIGN_IN_CODE_HIDDEN`], the
//! job carries only the outcome, and the model never sees it. "sign out" ends
//! the chat's sign-in. A thread is sent [`MAX_CODES_PER_HOUR`] codes an hour
//! at most. The first reply of a new conversation ends with [`SIGN_IN_TIP`],
//! so people learn they can.
//!
//! **Staff decisions (N18-T6).** A thread keeps the number the person last
//! wrote from and when, so [`tell_staff_decision`] can tell them later what
//! staff decided about a change they confirmed. On WhatsApp that works within
//! 24 hours of their last message; after that the notice is dropped and
//! logged, and they see the outcome when they next ask.

use attome_ai::bot::{BotConfig, BotReply, Channel};
use attome_ai::customer_access;
use attome_auth::otp::{OtpChannel, OtpSender};
use attome_core::EngineState;
use attome_integration::connector::adapters::social;
use attome_integration::system::IntegrationSystem;
use attome_types::AppError;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The reply job's name.
pub const BOT_REPLY_JOB: &str = "bot_reply";

/// What a person is told when a person takes over.
pub const HANDOFF_ACK: &str = "Thanks, I've passed this to our team and someone will reply here shortly. \
     شكرًا، حوّلنا محادثتك إلى فريقنا وسيرد عليك أحدهم هنا قريبًا.";

/// What a person is told after asking to sign in, whether or not their number
/// has an account.
pub const CODE_SENT: &str = "If this number belongs to an account that can sign in here, we've sent it a \
     6-digit code. Reply with just the code within a minute. Accounts with two-step sign-in sign in on \
     the website. \
     إذا كان هذا الرقم مرتبطًا بحساب يمكنه تسجيل الدخول هنا، فقد أرسلنا إليه رمزًا من 6 أرقام. أرسل الرمز \
     وحده خلال دقيقة. الحسابات ذات التحقق بخطوتين تسجّل الدخول من الموقع.";

/// What a person is told when they asked for too many codes.
pub const CODE_WAIT: &str = "You've asked for several codes. Please wait an hour before asking again. \
     طلبت عدة رموز. يُرجى الانتظار ساعة قبل الطلب مرة أخرى.";

/// What a person is told after a right code.
pub const SIGNED_IN: &str = "You're signed in. تم تسجيل دخولك.";

/// What a person is told after a wrong, used or expired code.
pub const CODE_REFUSED: &str = "That code didn't work. Send SIGN IN for a new one. \
     لم ينجح هذا الرمز. أرسل «تسجيل الدخول» للحصول على رمز جديد.";

/// What a person is told after signing out.
pub const SIGNED_OUT: &str = "You're signed out. تم تسجيل خروجك.";

/// What the first reply of a new conversation ends with when customers may
/// sign in on the channel.
pub const SIGN_IN_TIP: &str = "To see your own orders and requests, send SIGN IN. \
     لعرض طلباتك أرسل «تسجيل الدخول».";

/// What the timeline shows in place of a sign-in code.
pub const SIGN_IN_CODE_HIDDEN: &str = "[sign-in code, not stored]";

/// Codes one thread is sent in an hour at most.
pub const MAX_CODES_PER_HOUR: i32 = 3;

/// How long after a code was asked for a reply is read as that code. The code
/// itself works for [`attome_auth::otp::CODE_TTL_SECS`]; a late one is still
/// kept out of the timeline and answered, never passed on.
const CODE_REPLY_WINDOW_SECS: i64 = 10 * 60;

/// The outcome of a sign-in code, read before the message was stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeAnswer {
    SignedIn,
    Refused,
}

/// One inbound message for the bot: the job's payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotMessage {
    pub system_id: Uuid,
    /// `whatsapp` or `sms`.
    pub channel: String,
    /// The person's record.
    pub party_entity: String,
    pub party_id: Uuid,
    /// The person's number, E.164.
    pub from: String,
    pub text: String,
    /// The provider's message id.
    pub message_id: String,
    pub received_at: DateTime<Utc>,
    /// N18-T5: set when the message was a sign-in code. `text` is then empty:
    /// the code itself is never queued.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sign_in: Option<CodeAnswer>,
}

/// A thread's bot session, last answered message and hand-off time.
type ThreadRow = (Uuid, Option<String>, Option<DateTime<Utc>>);

async fn thread(
    state: &EngineState,
    system: Uuid,
    party: (&str, Uuid),
) -> Result<Option<ThreadRow>, AppError> {
    sqlx::query_as(
        "SELECT agent_session_id, last_message_id, handed_off_at FROM bot_thread \
          WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3",
    )
    .bind(system)
    .bind(party.0)
    .bind(party.1)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// Queues the bot's reply to `message` when its system has a bot and the
/// thread is not with a person; whether it did. When it did not, the caller
/// routes the conversation as it would without a bot.
pub(crate) async fn enqueue(
    state: &EngineState,
    system: &IntegrationSystem,
    message: BotMessage,
) -> Result<bool, AppError> {
    if !state.modules.load().has(attome_modules::MODULE_AI)
        || BotConfig::from_system_config(&social::config(system)).is_none()
        || (message.text.trim().is_empty() && message.sign_in.is_none())
    {
        return Ok(false);
    }
    let party = (message.party_entity.as_str(), message.party_id);
    if thread(state, system.id, party)
        .await?
        .is_some_and(|(_, _, handed_off)| handed_off.is_some())
    {
        return Ok(false);
    }
    let job = attome_jobs::RegisteredJob {
        name: BOT_REPLY_JOB.to_owned(),
        version: 1,
        payload: serde_json::to_value(&message).map_err(AppError::internal)?,
        next: None,
    };
    attome_jobs::enqueue_on_pool(
        &state.base.db,
        attome_core::jobs::EngineJob::Registered(job),
    )
    .await
    .map_err(AppError::internal)?;
    Ok(true)
}

/// Answers one message. See the module doc.
pub async fn run(state: &EngineState, message: &BotMessage) -> Result<(), AppError> {
    let db = &state.base.db;
    let Some(system) = attome_integration::system::load(db, message.system_id).await? else {
        return Ok(());
    };
    let Some(bot) = BotConfig::from_system_config(&social::config(&system)) else {
        return Ok(());
    };
    let channel = match Channel::parse(&message.channel) {
        Some(c @ (Channel::WhatsApp | Channel::Sms)) => c,
        _ => return Ok(()),
    };
    let party = (message.party_entity.as_str(), message.party_id);
    let principal = attome_integration::system::service_principal_id(&system)?;
    let ctx = state.base.security.resolve(principal).await?;

    let existing = thread(state, system.id, party).await?;
    if let Some((_, last, handed_off)) = &existing
        && (handed_off.is_some() || last.as_deref() == Some(message.message_id.as_str()))
    {
        return Ok(());
    }
    let live = match &existing {
        Some((session, _, _)) => attome_ai::session::load_live(db, *session).await?,
        None => None,
    };
    let fresh = live.is_none();
    let session_id = match live {
        Some(session) => session.id,
        None => {
            let session = match attome_ai::bot::start_session(state, &ctx, channel, &bot, system.id)
                .await
            {
                Ok(session) => session,
                Err(error) => {
                    // No bot after all: the conversation goes to people.
                    tracing::warn!(system = %system.id, %error, "bot: no session; routing to people");
                    crate::whatsapp_inbound::route(state, &ctx, principal, &system, party).await?;
                    return Ok(());
                }
            };
            sqlx::query(
                "INSERT INTO bot_thread \
                     (integration_system_id, party_entity, party_id, channel, agent_session_id) \
                 VALUES ($1, $2, $3, $4, $5) \
                 ON CONFLICT (integration_system_id, party_entity, party_id) \
                 DO UPDATE SET agent_session_id = EXCLUDED.agent_session_id, updated_at = now()",
            )
            .bind(system.id)
            .bind(party.0)
            .bind(party.1)
            .bind(channel.as_str())
            .bind(session.id)
            .execute(db)
            .await
            .map_err(AppError::internal)?;
            session.id
        }
    };

    // N18-T5: signing in and out never reach the model.
    let asks_in = message.sign_in.is_none() && customer_access::asks_to_sign_in(&message.text);
    let asks_out = message.sign_in.is_none() && customer_access::asks_to_sign_out(&message.text);
    let offered =
        (asks_in || asks_out) && customer_access::code_sign_in_offered(state, session_id).await?;
    let answered = match message.sign_in {
        Some(CodeAnswer::SignedIn) => Some(SIGNED_IN),
        Some(CodeAnswer::Refused) => Some(CODE_REFUSED),
        None if offered && asks_in => {
            Some(start_sign_in(state, &system, channel, message, session_id).await?)
        }
        None if offered => {
            customer_access::sign_out(state, session_id).await?;
            clear_sign_in(state, system.id, party).await?;
            Some(SIGNED_OUT)
        }
        None => None,
    };
    if let Some(text) = answered {
        send(state, &ctx, principal, &system, channel, message, text).await?;
    } else {
        answer(state, &ctx, &system, channel, message, session_id, fresh).await?;
    }
    sqlx::query(
        "UPDATE bot_thread SET last_message_id = $4, last_from = $5, last_inbound_at = $6, \
                updated_at = now() \
          WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3",
    )
    .bind(system.id)
    .bind(party.0)
    .bind(party.1)
    .bind(&message.message_id)
    .bind(&message.from)
    .bind(message.received_at)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// `(system, party entity, party id, channel, last from, last inbound at,
/// handed off at)` of the thread an agent session answers.
type NoticeThread = (
    Uuid,
    String,
    Uuid,
    String,
    Option<String>,
    Option<DateTime<Utc>>,
    Option<DateTime<Utc>>,
);

/// Tells the person on a thread what staff decided about a change they
/// confirmed. Nothing when the session answers no thread, the thread was
/// handed to a person, or it has no number yet; on WhatsApp a notice more
/// than 24 hours after their last message is refused by the provider, logged
/// and dropped.
pub async fn tell_staff_decision(
    state: &EngineState,
    notice: &attome_ai::customer_confirm::StaffDecisionNotice,
) -> Result<(), AppError> {
    let db = &state.base.db;
    let row: Option<NoticeThread> = sqlx::query_as(
        "SELECT integration_system_id, party_entity, party_id, channel, last_from, \
                last_inbound_at, handed_off_at \
           FROM bot_thread WHERE agent_session_id = $1 LIMIT 1",
    )
    .bind(notice.agent_session_id)
    .fetch_optional(db)
    .await
    .map_err(AppError::internal)?;
    let Some((system_id, party_entity, party_id, channel, Some(from), Some(at), None)) = row else {
        return Ok(());
    };
    let Some(system) = attome_integration::system::load(db, system_id).await? else {
        return Ok(());
    };
    let Some(channel_kind @ (Channel::WhatsApp | Channel::Sms)) = Channel::parse(&channel) else {
        return Ok(());
    };
    let principal = attome_integration::system::service_principal_id(&system)?;
    let ctx = state.base.security.resolve(principal).await?;
    let message = BotMessage {
        system_id,
        channel,
        party_entity,
        party_id,
        from,
        text: String::new(),
        message_id: String::new(),
        received_at: at,
        sign_in: None,
    };
    let text = notice.decision.text();
    match send(
        state,
        &ctx,
        principal,
        &system,
        channel_kind,
        &message,
        text,
    )
    .await
    {
        Err(AppError::Validation(why) | AppError::Translated { message: why, .. }) => {
            tracing::info!(system = %system_id, %why, "bot: a staff decision could not be sent");
            Ok(())
        }
        other => other,
    }
}

/// The model's turn on `message`, and what follows from it: a reply, a
/// hand-off to people, or routing when the bot cannot answer. `fresh` is
/// true for a conversation's first reply.
async fn answer(
    state: &EngineState,
    ctx: &std::sync::Arc<attome_server::security::SecurityContext>,
    system: &IntegrationSystem,
    channel: Channel,
    message: &BotMessage,
    session_id: Uuid,
    fresh: bool,
) -> Result<(), AppError> {
    let db = &state.base.db;
    let principal = attome_integration::system::service_principal_id(system)?;
    let party = (message.party_entity.as_str(), message.party_id);
    match attome_ai::bot::reply(state, ctx.clone(), channel, session_id, &message.text).await {
        BotReply::Say(text, _) => {
            let text = if fresh && customer_access::code_sign_in_offered(state, session_id).await? {
                with_tip(channel, &text, SIGN_IN_TIP)
            } else {
                text
            };
            send(state, ctx, principal, system, channel, message, &text).await?;
        }
        BotReply::Offline => {
            crate::whatsapp_inbound::route(state, ctx, principal, system, party).await?;
        }
        BotReply::Handoff(reason) => {
            let claimed: Option<Uuid> = sqlx::query_scalar(
                "UPDATE bot_thread SET handed_off_at = now(), updated_at = now() \
                  WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3 \
                    AND handed_off_at IS NULL \
                 RETURNING agent_session_id",
            )
            .bind(system.id)
            .bind(party.0)
            .bind(party.1)
            .fetch_optional(db)
            .await
            .map_err(AppError::internal)?;
            if claimed.is_some() {
                tracing::info!(system = %system.id, ?reason, "bot: handed to a person");
                crate::whatsapp_inbound::route(state, ctx, principal, system, party).await?;
                send(state, ctx, principal, system, channel, message, HANDOFF_ACK).await?;
            }
        }
    }
    Ok(())
}

/// `reply`, cut so that `tip` still fits after it on `channel`. Pure.
fn with_tip(channel: Channel, reply: &str, tip: &str) -> String {
    let reply = reply.trim();
    let room = channel
        .max_reply_chars()
        .saturating_sub(tip.chars().count() + 2);
    let mut out: String = if reply.chars().count() <= room {
        reply.to_owned()
    } else {
        let mut cut: String = reply.chars().take(room.saturating_sub(1)).collect();
        cut.push('…');
        cut
    };
    out.push_str("\n\n");
    out.push_str(tip);
    out
}

/// Sends a code to the account linked to the sender, when there is one and
/// the thread has codes left this hour, and keeps the thread reading its next
/// reply as that code. What the person is told: the same either way.
async fn start_sign_in(
    state: &EngineState,
    system: &IntegrationSystem,
    channel: Channel,
    message: &BotMessage,
    session_id: Uuid,
) -> Result<&'static str, AppError> {
    let party = (message.party_entity.as_str(), message.party_id);
    let counted: Option<i32> = sqlx::query_scalar(
        "UPDATE bot_thread SET \
           sign_in_sends = CASE WHEN sign_in_window_at IS NULL \
             OR sign_in_window_at < now() - interval '1 hour' THEN 1 ELSE sign_in_sends + 1 END, \
           sign_in_window_at = CASE WHEN sign_in_window_at IS NULL \
             OR sign_in_window_at < now() - interval '1 hour' THEN now() ELSE sign_in_window_at END, \
           updated_at = now() \
         WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3 \
           AND (sign_in_window_at IS NULL OR sign_in_window_at < now() - interval '1 hour' \
                OR sign_in_sends < $4) \
         RETURNING sign_in_sends",
    )
    .bind(system.id)
    .bind(party.0)
    .bind(party.1)
    .bind(MAX_CODES_PER_HOUR)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if counted.is_none() {
        return Ok(CODE_WAIT);
    }
    let (otp_channel, sender) = (
        match channel {
            Channel::WhatsApp => OtpChannel::WhatsApp,
            _ => OtpChannel::Sms,
        },
        ChannelCode {
            state,
            system,
            channel,
            to: &message.from,
            received_at: message.received_at,
        },
    );
    let account =
        customer_access::send_sign_in_code(state, session_id, party, otp_channel, &sender)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(system = %system.id, %error, "bot: the sign-in code was not sent");
                None
            });
    // Kept even when nothing was sent, so a reply is answered alike either way.
    sqlx::query(
        "UPDATE bot_thread SET sign_in_user_id = $4, \
           sign_in_until = now() + make_interval(secs => $5), updated_at = now() \
         WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3",
    )
    .bind(system.id)
    .bind(party.0)
    .bind(party.1)
    .bind(account)
    .bind(CODE_REPLY_WINDOW_SECS as f64)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(CODE_SENT)
}

/// Stops reading the thread's replies as a code.
async fn clear_sign_in(
    state: &EngineState,
    system: Uuid,
    party: (&str, Uuid),
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE bot_thread SET sign_in_user_id = NULL, sign_in_until = NULL, updated_at = now() \
         WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3",
    )
    .bind(system)
    .bind(party.0)
    .bind(party.1)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// N18-T5: reads `text` as the sign-in code a thread is waiting for, before
/// the inbound handler stores anything. `None` when it is not a bare code or
/// the thread waits for none: the message then goes on as usual. With
/// `Some`, the caller stores [`SIGN_IN_CODE_HIDDEN`] instead of the text and
/// queues only the outcome.
pub(crate) async fn read_sign_in_code(
    state: &EngineState,
    system: Uuid,
    party: (&str, Uuid),
    text: &str,
) -> Option<CodeAnswer> {
    if !customer_access::looks_like_code(text) {
        return None;
    }
    let waiting: Result<Option<(Uuid, Option<Uuid>)>, _> = sqlx::query_as(
        "SELECT agent_session_id, sign_in_user_id FROM bot_thread \
          WHERE integration_system_id = $1 AND party_entity = $2 AND party_id = $3 \
            AND handed_off_at IS NULL AND sign_in_until > now()",
    )
    .bind(system)
    .bind(party.0)
    .bind(party.1)
    .fetch_optional(&state.base.db)
    .await;
    let (session, account) = match waiting {
        Ok(Some(found)) => found,
        Ok(None) => return None,
        Err(error) => {
            // Possibly a code: never store it on a guess.
            tracing::warn!(%system, %error, "bot: could not read the thread's sign-in");
            return Some(CodeAnswer::Refused);
        }
    };
    let Some(account) = account else {
        return Some(CodeAnswer::Refused);
    };
    match customer_access::finish_sign_in_code(state, session, account, text).await {
        Ok(true) => {
            if let Err(error) = clear_sign_in(state, system, party).await {
                tracing::warn!(%system, %error, "bot: the thread still waits for a code");
            }
            Some(CodeAnswer::SignedIn)
        }
        Ok(false) => Some(CodeAnswer::Refused),
        Err(error) => {
            tracing::warn!(%system, %error, "bot: the sign-in code was not checked");
            Some(CodeAnswer::Refused)
        }
    }
}

/// Sends a sign-in code on the person's own channel. The code is never
/// written on the timeline.
struct ChannelCode<'a> {
    state: &'a EngineState,
    system: &'a IntegrationSystem,
    channel: Channel,
    to: &'a str,
    received_at: DateTime<Utc>,
}

/// The text a code is sent in.
fn code_text(code: &str) -> String {
    format!(
        "Your sign-in code is {code}. It works for one minute. Never share it. \
         رمز تسجيل الدخول: {code}. صالح لدقيقة واحدة. لا تشاركه مع أحد."
    )
}

impl OtpSender for ChannelCode<'_> {
    fn send(
        &self,
        _user_id: Uuid,
        _channel: OtpChannel,
        code: &str,
    ) -> impl std::future::Future<Output = Result<(), AppError>> + Send {
        let text = code_text(code);
        async move {
            match self.channel {
                Channel::WhatsApp => {
                    attome_integration::whatsapp_send::send_text(
                        self.state,
                        self.system,
                        self.to,
                        &text,
                        Some(self.received_at),
                    )
                    .await?;
                }
                _ => {
                    let sent =
                        attome_integration::sms::send(self.state, self.to, &text, None).await?;
                    if sent == attome_integration::sms::Sent::Skipped {
                        tracing::warn!(system = %self.system.id, "bot: no SMS provider; the code was not sent");
                    }
                }
            }
            Ok(())
        }
    }
}

/// Sends `text` to the person on the channel and writes it on their
/// timeline, threaded with their messages there.
async fn send(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    principal: Uuid,
    system: &IntegrationSystem,
    channel: Channel,
    message: &BotMessage,
    text: &str,
) -> Result<(), AppError> {
    let text = attome_ai::bot::fit(channel, text);
    let subject = match channel {
        Channel::WhatsApp => {
            // N18-T6: a question waiting for a yes or a no carries both as buttons.
            match attome_ai::customer_confirm::asks_consent(&text).filter(|_| {
                text.chars().count() <= attome_integration::whatsapp_send::BUTTONS_BODY_CHARS
            }) {
                Some(arabic) => {
                    let (yes, no) = if arabic {
                        ("نعم", "لا")
                    } else {
                        ("Yes", "No")
                    };
                    attome_integration::whatsapp_send::send_buttons(
                        state,
                        system,
                        &message.from,
                        &text,
                        &[("yes", yes), ("no", no)],
                        Some(message.received_at),
                    )
                    .await?;
                }
                None => {
                    attome_integration::whatsapp_send::send_text(
                        state,
                        system,
                        &message.from,
                        &text,
                        Some(message.received_at),
                    )
                    .await?;
                }
            }
            "WhatsApp"
        }
        _ => {
            let sent = attome_integration::sms::send(state, &message.from, &text, None).await?;
            if sent == attome_integration::sms::Sent::Skipped {
                tracing::warn!(system = %system.id, "bot: no SMS provider; the reply was not sent");
                return Ok(());
            }
            "SMS"
        }
    };
    let thread: Option<Uuid> = sqlx::query_scalar(
        "SELECT thread_id FROM communication \
          WHERE entity_name = $1 AND record_id = $2 AND channel = $3 \
            AND is_active IS NOT FALSE \
          ORDER BY created_at DESC LIMIT 1",
    )
    .bind(&message.party_entity)
    .bind(message.party_id.to_string())
    .bind(channel.as_str())
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .flatten();
    attome_notification::communication::write_communication(
        state,
        ctx,
        principal,
        &message.party_entity,
        message.party_id,
        channel.as_str(),
        "outbound",
        std::slice::from_ref(&message.from),
        &[],
        subject,
        &text,
        None,
        thread,
        None,
        None,
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bot_message_round_trips_as_a_job_payload() {
        let message = BotMessage {
            system_id: Uuid::from_u128(1),
            channel: "whatsapp".into(),
            party_entity: "contact".into(),
            party_id: Uuid::from_u128(2),
            from: "+966500000000".into(),
            text: "متى يصل طلبي؟".into(),
            message_id: "wamid.1".into(),
            received_at: DateTime::from_timestamp(1_800_000_000, 0).expect("a time"),
            sign_in: None,
        };
        let payload = serde_json::to_value(&message).expect("payload");
        assert_eq!(
            serde_json::from_value::<BotMessage>(payload).expect("back"),
            message
        );
    }

    /// The code is never in a queued job: only its outcome is, and a job
    /// queued before this field existed still reads.
    #[test]
    fn a_code_outcome_rides_without_the_code() {
        let payload = serde_json::json!({
            "system_id": Uuid::nil(), "channel": "sms", "party_entity": "contact",
            "party_id": Uuid::nil(), "from": "+966500000000", "text": "hi",
            "message_id": "m1", "received_at": "2026-12-20T10:00:00Z",
        });
        let old = serde_json::from_value::<BotMessage>(payload).expect("an older job");
        assert_eq!(old.sign_in, None);
        let answer = BotMessage {
            text: String::new(),
            sign_in: Some(CodeAnswer::SignedIn),
            ..old
        };
        let stored = serde_json::to_string(&answer).expect("payload");
        assert!(stored.contains("\"signed_in\""), "{stored}");
        assert!(code_text("123456").contains("123456"));
    }

    #[test]
    fn the_sign_in_tip_always_fits_after_the_reply() {
        let long = "x".repeat(2_000);
        let sms = with_tip(Channel::Sms, &long, SIGN_IN_TIP);
        assert!(sms.ends_with(SIGN_IN_TIP), "{sms}");
        assert!(sms.chars().count() <= Channel::Sms.max_reply_chars());
        assert_eq!(attome_ai::bot::fit(Channel::Sms, &sms), sms);
        assert_eq!(
            with_tip(Channel::WhatsApp, " Hello ", SIGN_IN_TIP),
            format!("Hello\n\n{SIGN_IN_TIP}")
        );
    }

    #[test]
    fn the_handoff_notice_is_in_english_and_arabic() {
        assert!(HANDOFF_ACK.contains("our team"));
        assert!(HANDOFF_ACK.contains("فريقنا"));
    }
}
