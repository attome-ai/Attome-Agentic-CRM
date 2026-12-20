//! N18-T6: the customer's yes or no, in the chat itself.
//!
//! A customer write stops at a stored proposal (`ai_tool_call`). The chat shows
//! what would change, in words this module writes from the stored arguments,
//! never the model's, and waits. A plain yes runs exactly those arguments
//! through the ordinary confirm path (`confirm::confirm_tool_call`), which
//! checks everything again first; a plain no drops them. Any other message
//! drops them too and is answered as a new message: "yes, but Tuesday" is not
//! agreement to what was shown.

use attome_core::EngineState;
use attome_records::access_plan;
use attome_types::AppError;
use serde_json::Value;
use uuid::Uuid;

use crate::actions::customer_records::{
    self, CUSTOMER_RECORD_CREATE, CUSTOMER_RECORD_GET, CUSTOMER_RECORD_UPDATE, CUSTOMER_WRITES,
};
use crate::confirm::{ConfirmOutcome, ConfirmRefusal, ConfirmRequest, confirm_tool_call};
use crate::session::AgentSession;

/// Characters of one value shown in the question.
const VALUE_CHARS: usize = 200;
/// Values of an existing record shown to say which one is meant.
const TARGET_VALUES: usize = 3;
/// How long a question waits for its answer. A later yes is a new message.
pub const ANSWER_WITHIN_MINUTES: i32 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Consent {
    Yes,
    No,
    /// Neither: a new message.
    Other,
}

/// Reads a message as an answer to the question. Only the whole message
/// counts, in English or Arabic. Pure.
pub fn consent_of(text: &str) -> Consent {
    const YES: &[&str] = &[
        "yes",
        "y",
        "yes please",
        "yep",
        "yeah",
        "ok",
        "okay",
        "sure",
        "confirm",
        "confirmed",
        "نعم",
        "نعم من فضلك",
        "اجل",
        "أجل",
        "ايوه",
        "أيوه",
        "اوكي",
        "أوكي",
        "تمام",
        "موافق",
        "موافقة",
        "أؤكد",
        "اؤكد",
        "تأكيد",
        "تاكيد",
    ];
    const NO: &[&str] = &[
        "no",
        "n",
        "no thanks",
        "no thank you",
        "nope",
        "cancel",
        "stop",
        "لا",
        "لا شكرا",
        "لا شكراً",
        "الغاء",
        "إلغاء",
    ];
    let said = text
        .trim()
        .trim_end_matches(['.', '!', ',', '،'])
        .trim()
        .to_lowercase();
    if YES.contains(&said.as_str()) {
        Consent::Yes
    } else if NO.contains(&said.as_str()) {
        Consent::No
    } else {
        Consent::Other
    }
}

/// The first line of every question, by language.
pub const ASK: &str = "Reply YES to confirm or NO to cancel.";
pub const ASK_ARABIC: &str = "اكتب نعم للتأكيد أو لا للإلغاء.";

/// Whether `reply` is a question waiting for a yes or a no, and if so whether
/// it is in Arabic. A channel that has buttons shows them with it. Pure.
pub fn asks_consent(reply: &str) -> Option<bool> {
    let reply = reply.trim_start();
    if reply.starts_with(ASK) {
        Some(false)
    } else if reply.starts_with(ASK_ARABIC) {
        Some(true)
    } else {
        None
    }
}

/// Whether to answer in Arabic: the message has an Arabic letter. Pure.
fn in_arabic(text: &str) -> bool {
    text.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c))
}

/// `service_case` as a person reads it.
fn words(name: &str) -> String {
    name.replace('_', " ")
}

fn shown(value: &Value) -> String {
    let text = match value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let mut out: String = text.chars().take(VALUE_CHARS).collect();
    if text.chars().count() > VALUE_CHARS {
        out.push('…');
    }
    out
}

/// The question shown for a proposal. `target` says which existing record is
/// meant. How to answer comes first, so a channel that cuts long messages
/// cannot cut it off. Pure.
fn question(action: &str, args: &Value, target: &str, arabic: bool) -> String {
    let entity = args
        .get("entity")
        .and_then(Value::as_str)
        .map(words)
        .unwrap_or_default();
    let values: String = args
        .get("values")
        .and_then(Value::as_object)
        .map(|values| {
            values
                .iter()
                .map(|(field, value)| format!("\n{}: {}", words(field), shown(value)))
                .collect()
        })
        .unwrap_or_default();
    let ask = if arabic { ASK_ARABIC } else { ASK };
    let what = match (arabic, action) {
        (false, CUSTOMER_RECORD_CREATE) => "Create",
        (false, CUSTOMER_RECORD_UPDATE) => "Change",
        (false, _) => "Remove",
        (true, CUSTOMER_RECORD_CREATE) => "إنشاء",
        (true, CUSTOMER_RECORD_UPDATE) => "تعديل",
        (true, _) => "حذف",
    };
    let target = if target.is_empty() {
        String::new()
    } else {
        format!(" ({target})")
    };
    format!("{ask}\n\n{what}: {entity}{target}{values}")
}

/// A few values of the record a change is about, as this person may see them.
/// Empty when it cannot be read: the question still names the entity.
async fn target(state: &EngineState, session: Uuid, args: &Value) -> String {
    let (Some(entity), Some(id)) = (
        args.get("entity").and_then(Value::as_str),
        args.get("record_id")
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok()),
    ) else {
        return String::new();
    };
    let read = async {
        let plan =
            customer_records::plan_for(state, session, CUSTOMER_RECORD_GET, entity, false).await?;
        access_plan::plan_get(state, &plan, id).await
    };
    match read.await {
        Ok(record) => record
            .data
            .values()
            .filter(|v| match v {
                Value::String(s) => !s.trim().is_empty() && Uuid::parse_str(s).is_err(),
                Value::Number(_) => true,
                _ => false,
            })
            .take(TARGET_VALUES)
            .map(shown)
            .collect::<Vec<_>>()
            .join(", "),
        Err(error) => {
            tracing::info!(%error, %session, "customer confirmation: the record cannot be shown");
            String::new()
        }
    }
}

/// `(tool_call_id, arguments_hash, action_id, arguments)`.
type Proposal = (String, String, String, Value);

/// The conversation's newest customer write still waiting for an answer, asked
/// within [`ANSWER_WITHIN_MINUTES`].
async fn waiting(state: &EngineState, conversation: Uuid) -> Result<Option<Proposal>, AppError> {
    sqlx::query_as(
        "SELECT tool_call_id, arguments_hash, action_id, arguments FROM ai_tool_call \
          WHERE conversation_id = $1 AND status = 'proposed' AND action_id = ANY($2) \
            AND created_at > now() - make_interval(mins => $3) \
          ORDER BY created_at DESC LIMIT 1",
    )
    .bind(conversation)
    .bind(CUSTOMER_WRITES.map(str::to_owned).to_vec())
    .bind(ANSWER_WITHIN_MINUTES)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// The question to send when a turn answering `text` stopped at a customer
/// write, if it did.
pub(crate) async fn ask(
    state: &EngineState,
    session: &AgentSession,
    conversation: Uuid,
    text: &str,
) -> Result<Option<String>, AppError> {
    let Some((_, _, action, args)) = waiting(state, conversation).await? else {
        return Ok(None);
    };
    let target = target(state, session.id, &args).await;
    Ok(Some(question(&action, &args, &target, in_arabic(text))))
}

/// Settles a waiting proposal with the customer's message. `Some` is the reply
/// to send; `None` means the message is a new one for the model, and nothing
/// is left waiting.
pub(crate) async fn settle(
    state: &EngineState,
    session: &AgentSession,
    conversation: Uuid,
    text: &str,
) -> Result<Option<String>, AppError> {
    let Some((tool_call_id, arguments_hash, _, _)) = waiting(state, conversation).await? else {
        return Ok(None);
    };
    let consent = consent_of(text);
    if consent == Consent::Yes {
        let outcome = confirm_tool_call(
            state,
            &crate::engine::REGISTRY,
            &crate::engine::EXECUTORS,
            ConfirmRequest {
                caller: session.owner_user_id,
                conversation_id: conversation,
                tool_call_id: &tool_call_id,
                displayed_hash: &arguments_hash,
            },
        )
        .await?;
        return Ok(Some(answer(&outcome, in_arabic(text)).to_owned()));
    }
    crate::tool_call::reject(state, conversation, &tool_call_id, session.owner_user_id).await?;
    if consent == Consent::Other {
        return Ok(None);
    }
    let reply = if in_arabic(text) {
        "حسناً، لم أغيّر شيئاً."
    } else {
        "Okay, nothing was changed."
    };
    Ok(Some(reply.to_owned()))
}

/// What the customer is told after a yes. Pure.
fn answer(outcome: &ConfirmOutcome, arabic: bool) -> &'static str {
    let (english, in_arabic) = match outcome {
        ConfirmOutcome::Executed { .. }
        | ConfirmOutcome::Refused(ConfirmRefusal::AlreadyExecuted { .. }) => ("Done.", "تم."),
        ConfirmOutcome::ApprovalRequested { .. }
        | ConfirmOutcome::Refused(ConfirmRefusal::ApprovalPending { .. }) => (
            "I sent this to our team. They will review it.",
            "أرسلت الطلب إلى فريقنا للمراجعة.",
        ),
        ConfirmOutcome::Refused(ConfirmRefusal::InProgress) => {
            ("I am still working on that.", "ما زلت أعمل على ذلك.")
        }
        // Not known to have failed, so the customer is never told that it did.
        ConfirmOutcome::Refused(ConfirmRefusal::OutcomeUnrecorded) => (
            "I could not check that this was saved. Please look before trying again.",
            "لم أتمكن من التأكد من الحفظ. يرجى التحقق قبل المحاولة مرة أخرى.",
        ),
        ConfirmOutcome::Refused(_) => (
            "I could not do that, and nothing was changed. Tell me again what you need.",
            "لم أتمكن من ذلك ولم يتغير شيء. أخبرني مجدداً بما تحتاجه.",
        ),
    };
    if arabic { in_arabic } else { english }
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_question_is_known_by_its_first_line_in_either_language() {
        let args = serde_json::json!({"entity": "case", "values": {"title": "x"}});
        assert_eq!(
            asks_consent(&question(CUSTOMER_RECORD_CREATE, &args, "", false)),
            Some(false)
        );
        assert_eq!(
            asks_consent(&question(CUSTOMER_RECORD_CREATE, &args, "", true)),
            Some(true)
        );
        assert_eq!(asks_consent("Your case is open."), None);
        // The titles the buttons carry read as the answers they stand for.
        for (title, consent) in [
            ("Yes", Consent::Yes),
            ("No", Consent::No),
            ("نعم", Consent::Yes),
            ("لا", Consent::No),
        ] {
            assert_eq!(consent_of(title), consent, "{title}");
        }
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_plain_yes_is_a_yes() {
        for yes in ["yes", " Yes. ", "OK", "confirm!", "نعم", "موافق"] {
            assert_eq!(consent_of(yes), Consent::Yes, "{yes}");
        }
        for no in ["no", "Cancel", "لا", "إلغاء"] {
            assert_eq!(consent_of(no), Consent::No, "{no}");
        }
        for other in [
            "yes but make it Tuesday",
            "yes?",
            "is that ok",
            "",
            "نعم ولكن غدا",
        ] {
            assert_eq!(consent_of(other), Consent::Other, "{other}");
        }
    }

    #[test]
    fn the_question_says_how_to_answer_first_and_shows_every_value() {
        let args = json!({
            "entity": "service_case",
            "values": {"title": "Broken screen", "priority": 2},
        });
        let text = question(CUSTOMER_RECORD_CREATE, &args, "", false);
        assert!(text.starts_with("Reply YES to confirm or NO to cancel."));
        assert!(text.contains("Create: service case"));
        assert!(text.contains("title: Broken screen"));
        assert!(text.contains("priority: 2"));
        assert!(question(CUSTOMER_RECORD_CREATE, &args, "", true).contains("نعم"));
        let change = question(CUSTOMER_RECORD_UPDATE, &args, "SO-12", false);
        assert!(change.contains("Change: service case (SO-12)"));
    }

    #[test]
    fn a_refusal_is_never_reported_as_done() {
        let refused = ConfirmOutcome::Refused(ConfirmRefusal::WriteLimitReached);
        assert!(answer(&refused, false).contains("nothing was changed"));
        let unknown = ConfirmOutcome::Refused(ConfirmRefusal::OutcomeUnrecorded);
        assert!(!answer(&unknown, false).contains("nothing was changed"));
        let done = ConfirmOutcome::Executed { result: json!({}) };
        assert_eq!(answer(&done, false), "Done.");
    }
}
