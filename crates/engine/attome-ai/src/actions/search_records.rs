//! `search.records` — the one search a model is offered: records by name,
//! number, keyword or partial text, what is written about them, and published
//! articles (C5; closes G9, the tool description the old chat loop carried with
//! no action behind it).
//!
//! ## One search, not four to choose from
//!
//! A model that has to choose between searches chooses wrong some of the time,
//! and what it did not look in it reports as not there. So this one looks
//! everywhere, and the narrower ones are not offered beside it ([`offered`]).
//! They stay in the registry and can be called: the query builder and the
//! search page use them, a customer bot has no other, and a model may repeat a
//! call it made earlier in its conversation.
//!
//! An agent gets the passages that say why a record was found, which is often
//! the answer itself. It gets the articles only where it could have searched
//! them itself ([`words_for_articles`]): `search.knowledge` has a licence, a
//! switch and a place in a session's allow-list of its own, and each of them
//! holds here too. The two searches run side by side, and one that fails does
//! not take the other with it.
//!
//! A person who runs this action gets the answer of the search route.
//!
//! ## It wraps the one enforcement path, it does not build a second
//!
//! The executor calls `attome_search::routes::execute_search` — the function the
//! `GET /api/v1/search` handler, a saved search's run and the saved-search
//! alert sweep all call — with the caller's own `SecurityContext`, after the
//! same `validate_query`/`validate_paging` the handler runs. Record-level
//! visibility, the access-map cache and the counting hint are one
//! implementation, not two that must keep agreeing (I-1).
//!
//! ## Licensed as search, not as AI
//!
//! The descriptor's module is `MODULE_SEARCH`, the module that gates the HTTP
//! search route. `gate::admissible` refuses an action whose module is not
//! licensed, so a deployment without search cannot reach record search
//! through the chatbot or an MCP host either — the licence boundary holds on
//! every surface rather than only on the route. (`search.knowledge` is
//! `MODULE_AI`: the knowledge base is part of the AI module; record search is
//! not.)
//!
//! ## The result is untrusted content
//!
//! Passages are the text of records, notes and emails, attacker-influenceable.
//! The agent loop wraps every tool result in `Segment::Untrusted`, and the call
//! taints the turn — which is why a write proposed after a search is confirmed
//! or approved, never executed on the model's word alone.
//!
//! ## Counting questions and close matches
//!
//! Some results look like an answer and are not, so `note` says so in words. A
//! question that asks for a count gets the records that match it, which are one
//! page of them and not a number (`route_hint` names the tool that counts).
//! When no record has every word of the query, the results are only the closest
//! ones (`relaxed`). And an article has the words of who wrote it: for a
//! question that finds none, the model is told to ask again in those.
//!
//! ## An outside agent searches the entities it was admitted to
//!
//! D-769 / M3.4: for an MCP agent the search itself is limited to the entities
//! admitted for read ([`SearchOptions::entities`]), so the page, the total and
//! the facets are about those alone, and never count, name or number a hidden
//! one. A `type:` filter naming any other entity finds nothing, as if that
//! entity had no match.
//!
//! ## Facets and the next page (A25-T10)
//!
//! `facets: true` adds the route's own facets (entity, owner, month
//! changed, over every result the caller may see), the same counts a person
//! with the same permissions gets from `GET /api/v1/search?facets=true`. A
//! result with more pages carries `next_cursor`, which the next call passes as
//! `cursor`.

use std::borrow::Cow;
use std::future::Future;
use std::pin::Pin;

use attome_core::EngineState;
use attome_modules::MODULE_SEARCH;
use attome_search::KnowledgeCitation;
use attome_search::ask::is_question;
use attome_search::knowledge::{articles_beside_records, record_gap};
use attome_search::passages::best_part;
use attome_search::router::Audience;
use attome_search::routes::{
    SearchOptions, SearchResponse, execute_search_with, validate_paging, validate_query,
};
use attome_types::AppError;
use serde::Deserialize;
use serde_json::Value;

use crate::context::ActionContext;
use crate::context_window::DEFAULT_LIMITS;
use crate::descriptor::{ActionDescriptor, ActionId, Effect, RetryClass, RiskTier};
use crate::execute::{Action, ActionResult};

use super::knowledge::SEARCH_KNOWLEDGE;
use super::search_ask::{SEARCH_ANSWER_RECORDS, SEARCH_PARSE_FILTER};

/// The action id.
pub const SEARCH_RECORDS: &str = "search.records";

/// A page a model can read. The route allows 100; a tool result that size is
/// context spent on rows the model will not use, so the published schema caps
/// lower and the default is a first page, not a dump.
const DEFAULT_PAGE_SIZE: i64 = 10;

/// The most articles shown beside the records.
const MAX_ARTICLES: i64 = 3;

/// The longest answer a model is given, in characters. A conversation cuts a
/// longer one off at its end, wherever that falls; this one leaves out whole
/// passages, the least telling ones first ([`fit`]).
const MAX_ANSWER_CHARS: usize = 11_500;
const _: () = assert!(MAX_ANSWER_CHARS < DEFAULT_LIMITS.max_result_chars);

/// About how much an article takes up besides its text: its title and headings
/// and what a citation of it needs.
const ARTICLE_FRAME_CHARS: usize = 350;

/// The least of an article's text that is worth showing.
const MIN_ARTICLE_CHARS: usize = 600;

/// The results whose passages go last when an answer is too long.
const FIRST_RESULTS: usize = 3;

/// The searches that are not offered beside this one, which finds what they do.
const PARTS_OF_SEARCH: [&str; 3] = [SEARCH_KNOWLEDGE, SEARCH_PARSE_FILTER, SEARCH_ANSWER_RECORDS];

/// What a model is offered of the actions it may call: one that searches, and
/// not its parts as well. Every tool listing goes through this. Pure.
///
/// Only the offer is shorter. A call of an action that was left out of it runs
/// as before.
pub fn offered<'a>(
    visible: impl IntoIterator<Item = &'a ActionDescriptor>,
) -> Vec<&'a ActionDescriptor> {
    let mut visible: Vec<&ActionDescriptor> = visible.into_iter().collect();
    if visible.iter().any(|d| d.id.as_str() == SEARCH_RECORDS) {
        visible.retain(|d| !PARTS_OF_SEARCH.contains(&d.id.as_str()));
    }
    visible
}

/// What the model is told when it asked for a number.
const COUNT_NOTE: &str = "This asks for a count or a total. These are the best matches, not all \
     of them: use query.execute for the number.";

/// What the model is told when nothing found has every word it asked for.
const CLOSE_MATCHES_NOTE: &str = "No record has every word of the query. These are the closest: \
     some have only some of the words, others a similar spelling. Check that one is the right \
     record before you use it.";

/// What the model is told when its question is in no article's words.
const NO_ARTICLE_NOTE: &str = "No published article has enough of these words. If this is about a \
     policy or a procedure, search again with the words an article would use.";

/// What the model must know about these results before it uses them.
/// `no_article`: it asked a question, and no article seems to answer it.
fn note(response: &SearchResponse, no_article: bool) -> Option<String> {
    let notes: Vec<&str> = [
        response.route_hint.is_some().then_some(COUNT_NOTE),
        response.relaxed.then_some(CLOSE_MATCHES_NOTE),
        no_article.then_some(NO_ARTICLE_NOTE),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!notes.is_empty()).then(|| notes.join(" "))
}

const SEARCH_RECORDS_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "description": "A name, keyword, identifier or partial text to look for, e.g. a customer name or an invoice number. For a policy or a procedure, the question in the user's own words. Not a question to count or total - use query.execute for that."
    },
    "page": { "type": "integer", "minimum": 1, "default": 1 },
    "page_size": { "type": "integer", "minimum": 1, "maximum": 25, "default": 10 },
    "facets": {
      "type": "boolean",
      "default": false,
      "description": "Also count every visible result by entity, owner and month changed."
    },
    "cursor": {
      "type": "string",
      "description": "The next_cursor of a previous result, to read its next page. Use instead of page."
    }
  },
  "required": ["query"],
  "additionalProperties": false
}"#;

/// The descriptor. The model-facing text is `turn::describe_for_model`'s (it
/// wins there); this is the same sentence, for every consumer
/// that reads the descriptor directly.
pub fn descriptor() -> ActionDescriptor {
    ActionDescriptor::new(
        SEARCH_RECORDS,
        "Search everything at once: records by name, number, keyword or \
         partial text, the notes, emails, calls, tasks and files on them, and \
         published knowledge articles for 'how do I' and 'what is our policy \
         on'. Returns the best records, each with the passages that match, and \
         the articles. The passages often are the answer; use record.get for \
         the rest of a record. Do NOT use this to count or total anything — \
         it returns a page of results, not the whole set, so any arithmetic \
         over it is wrong.",
        RiskTier::Read,
        Effect::Read,
        RetryClass::Idempotent,
        MODULE_SEARCH,
        &[],
    )
    .input_schema(SEARCH_RECORDS_SCHEMA)
}

/// `deny_unknown_fields`: the schema says `additionalProperties: false`, and a
/// model inventing `entity` must get a 422, not a silently different search.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchArgs {
    query: String,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
    #[serde(default)]
    facets: bool,
    #[serde(default)]
    cursor: Option<String>,
}

/// The cursor naming a page. Pure.
pub fn page_cursor(page: i64) -> String {
    format!("page:{page}")
}

/// The page a cursor names; `None` for anything else. Pure.
pub fn parse_cursor(cursor: &str) -> Option<i64> {
    cursor
        .trim()
        .strip_prefix("page:")
        .and_then(|n| n.parse::<i64>().ok())
        .filter(|n| *n >= 1)
}

/// What to look for in the published articles beside the records, or nothing
/// when this search does not look there.
///
/// Only a model is given articles, with the first page, and only for what one
/// can answer: not a count, and not a search of one type of record. Its session
/// may have them already. And it may only see here what it could find by
/// searching the articles itself, so the gate is asked about that action.
async fn words_for_articles(
    state: &EngineState,
    ctx: &ActionContext,
    q: &str,
    parsed: &attome_search::ParsedQuery,
    page: i64,
) -> Option<String> {
    let looks = ctx.is_agent()
        && page == 1
        && !ctx.session_pre_retrieved
        && parsed.entity_filter.is_none()
        && !parsed.free_text.trim().is_empty()
        && crate::turn::is_knowledge_question(q);
    if !looks {
        return None;
    }
    let articles = crate::engine::REGISTRY.builtin(SEARCH_KNOWLEDGE)?;
    attome_core::ai_runtime_switch::refresh(&state.base.db).await;
    let inputs = crate::engine::gate_inputs(state, articles.module);
    crate::gate::admissible(articles, ctx, &inputs)
        .is_ok()
        .then(|| parsed.free_text.clone())
}

/// The records found, as a model is given them: what it can use, without how
/// the ranking came about and without the handle a click is reported against.
fn for_model(response: &SearchResponse) -> Result<Value, AppError> {
    let mut answer = as_json(response)?;
    if let Some(answer) = answer.as_object_mut() {
        answer.remove("impression_id");
        for item in answer
            .get_mut("items")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .filter_map(Value::as_object_mut)
        {
            item.remove("score");
            item.remove("matched_legs");
            item.retain(|_, value| !value.is_null() && value.as_str() != Some(""));
        }
    }
    Ok(answer)
}

fn as_json(value: &impl serde::Serialize) -> Result<Value, AppError> {
    serde_json::to_value(value)
        .map_err(|e| AppError::internal(format!("search serialization failed: {e}")))
}

/// How long `value` is as a model reads it.
fn length(value: &Value) -> usize {
    value.to_string().chars().count()
}

/// The articles as a model is given them, in what `records` leaves of an answer:
/// of a long one the part that is about `question`.
fn articles_for_model(
    records: &Value,
    found: Vec<KnowledgeCitation>,
    question: &str,
) -> Result<Value, AppError> {
    let each = MAX_ANSWER_CHARS.saturating_sub(length(records)) / found.len().max(1);
    let room = each
        .saturating_sub(ARTICLE_FRAME_CHARS)
        .max(MIN_ARTICLE_CHARS);
    let mut articles = Vec::with_capacity(found.len());
    for mut article in found {
        let part = match best_part(&article.passage, question, room) {
            Cow::Owned(part) => Some(part),
            Cow::Borrowed(_) => None,
        };
        if let Some(part) = part {
            article.passage = part;
            article.truncated = true;
        }
        articles.push(as_json(&article)?);
    }
    Ok(Value::Array(articles))
}

/// Shortens an answer to [`MAX_ANSWER_CHARS`], as far as leaving out passages
/// and articles can.
fn fit(answer: &mut Value) {
    while length(answer) > MAX_ANSWER_CHARS && leave_out_least(answer) {}
}

/// Leaves out what tells a model least: the last passage of the last result that
/// has one, down to the first few results; then the last article; then the
/// passages of those. `false` when there is none of it.
fn leave_out_least(answer: &mut Value) -> bool {
    if leave_out_passage(answer, FIRST_RESULTS) {
        return true;
    }
    let articles = answer.get_mut("articles").and_then(Value::as_array_mut);
    articles.is_some_and(|articles| articles.pop().is_some()) || leave_out_passage(answer, 0)
}

/// Leaves out the last passage of the last result from the one at `from` on.
fn leave_out_passage(answer: &mut Value, from: usize) -> bool {
    let items = answer.get_mut("items").and_then(Value::as_array_mut);
    let Some(items) = items else {
        return false;
    };
    items
        .iter_mut()
        .skip(from)
        .rev()
        .filter_map(|item| item.get_mut("passages")?.as_array_mut())
        .any(|passages| passages.pop().is_some())
}

/// The executor. `pub(crate)` like every C5 executor: `dispatch` is the only
/// way in.
pub(crate) struct SearchRecords;

impl Action for SearchRecords {
    fn id(&self) -> ActionId {
        ActionId(SEARCH_RECORDS)
    }

    fn execute<'a>(
        &'a self,
        state: &'a EngineState,
        ctx: &'a ActionContext,
        args: &'a Value,
    ) -> Pin<Box<dyn Future<Output = Result<ActionResult, AppError>> + Send + 'a>> {
        Box::pin(async move {
            let args: SearchArgs = serde_json::from_value(args.clone()).map_err(|e| {
                AppError::Validation(format!("invalid search.records arguments: {e}"))
            })?;
            let page = match args.cursor.as_deref() {
                None => args.page.unwrap_or(1),
                Some(cursor) => {
                    if args.page.is_some() {
                        return Err(AppError::Validation("pass page or cursor, not both".into()));
                    }
                    parse_cursor(cursor).ok_or_else(|| {
                        AppError::Validation("cursor is not a next_cursor this tool gave".into())
                    })?
                }
            };
            let page_size = args.page_size.unwrap_or(DEFAULT_PAGE_SIZE);
            if page_size > 25 {
                return Err(AppError::Validation(
                    "page_size must be between 1 and 25".into(),
                ));
            }
            // The handler's own validation, in the handler's order.
            let q = validate_query(&args.query)?;
            validate_paging(page, page_size)?;

            // The router tunes differently for a model assembling context
            // than for a person scanning a list; who is asking decides it,
            // never an argument the model chose.
            let audience = if ctx.is_agent() {
                Audience::Agent
            } else {
                Audience::Human
            };
            let parsed = attome_search::parse_dsl(&q);
            let admission = crate::mcp::admission::ReadAdmission::for_caller(state, ctx)?;
            if let Some(admission) = &admission
                && let Some(entity) = &parsed.entity_filter
                && !admission.admits(entity)
            {
                tracing::info!(
                    action = SEARCH_RECORDS,
                    entity = entity.as_str(),
                    agent_session_id = ?ctx.agent_session_id,
                    "MCP search filter names an entity not admitted for read; it finds nothing"
                );
            }
            let options = SearchOptions {
                explain: false,
                facets: args.facets,
                entities: admission.map(|admission| admission.admitted_entities()),
            };
            let records =
                execute_search_with(state, &ctx.security, &q, page, page_size, audience, options);
            // D-512 §7: the session's knowledge scope is enforced inside
            // retrieval, never as an advisory filter on what comes back.
            let words = words_for_articles(state, ctx, &q, &parsed, page).await;
            let articles = async {
                let words = words.as_deref()?;
                Some(
                    articles_beside_records(
                        &state.base.db,
                        &ctx.security,
                        words,
                        MAX_ARTICLES,
                        ctx.session_knowledge_source_refs.as_deref(),
                    )
                    .await,
                )
            };
            let (response, articles) = tokio::join!(records, articles);
            let response = response?;

            let mut answer = if ctx.is_agent() {
                for_model(&response)?
            } else {
                as_json(&response)?
            };
            if response.has_more {
                answer["next_cursor"] = page_cursor(page.saturating_add(1)).into();
            }
            let mut no_article = false;
            match articles {
                Some(Ok(found)) => {
                    no_article = found.none_says_it && is_question(&q);
                    // The question went unanswered here: nobody wrote it down.
                    let only_close = response.items.is_empty() || response.relaxed;
                    if no_article && only_close && response.degraded.is_empty() {
                        record_gap(&state.base.db, &q).await;
                    }
                    answer["articles"] = articles_for_model(&answer, found.citations, &q)?;
                }
                Some(Err(error)) => {
                    tracing::warn!(?error, "search: the articles could not be searched");
                    if let Some(missing) = answer["degraded"].as_array_mut() {
                        missing.push("articles".into());
                    }
                }
                None => {}
            }
            if let Some(note) = note(&response, no_article) {
                answer["note"] = note.into();
            }
            if ctx.is_agent() {
                fit(&mut answer);
            }
            Ok(ActionResult::plain(answer))
        })
    }
}

#[cfg(test)]
mod tests {
    use attome_search::SearchPassage;
    use attome_search::routes::{RouteHintDto, SearchHit, Total};
    use serde_json::json;
    use uuid::Uuid;

    use super::*;

    fn response(items: Vec<SearchHit>) -> SearchResponse {
        SearchResponse {
            total: Total::Exact {
                value: items.len() as u64,
            },
            items,
            page: 1,
            page_size: DEFAULT_PAGE_SIZE,
            has_more: false,
            route: "hybrid".into(),
            degraded: Vec::new(),
            relaxed: false,
            route_hint: None,
            impression_id: Some(Uuid::from_u128(1)),
            limited: false,
            facets: None,
            ask: None,
        }
    }

    fn hit(passages: &[&str]) -> SearchHit {
        SearchHit {
            entity_logicalname: "account".into(),
            record_id: Uuid::from_u128(7),
            title: Some("Gulf Falcon Logistics".into()),
            subtitle: Some(String::new()),
            score: 0.03,
            matched_legs: vec!["R3.lexical".into()],
            explain: None,
            page: None,
            passages: passages
                .iter()
                .map(|text| SearchPassage {
                    text: (*text).to_owned(),
                    ..SearchPassage::default()
                })
                .collect(),
        }
    }

    fn article(passage: &str) -> KnowledgeCitation {
        KnowledgeCitation {
            item_id: Uuid::from_u128(9),
            data_source_id: Uuid::from_u128(8),
            title: "Returns".into(),
            heading_path: vec!["Refunds".into()],
            passage: passage.into(),
            truncated: false,
            fetched_at: None,
            stale: false,
        }
    }

    /// A read with no outside effect, which keeps it in the chatbot's
    /// read-only tool set and out of every confirmation path.
    #[test]
    fn it_is_an_idempotent_read() {
        let d = descriptor();
        assert_eq!(d.risk, RiskTier::Read);
        assert_eq!(d.effect, Effect::Read);
        assert_eq!(d.retry, RetryClass::Idempotent);
        assert!(!d.agent_must_confirm);
    }

    /// The licence boundary of the HTTP route, not the AI module's.
    #[test]
    fn it_is_licensed_as_search() {
        assert_eq!(descriptor().module, MODULE_SEARCH);
    }

    /// The descriptor and the model-facing description say the same thing,
    /// including the arithmetic disclaimer.
    #[test]
    fn the_descriptor_matches_the_selection_text() {
        assert_eq!(
            crate::turn::describe_for_model(&descriptor()),
            descriptor().description
        );
    }

    /// The router names the counting tool by its id, and a model can only call
    /// a tool that exists.
    #[test]
    fn the_counting_hint_names_the_tool_that_counts() {
        let route = attome_search::router::route("how many open cases", Audience::Agent);
        let hint = RouteHintDto::of(&route).expect("a counting question");
        assert_eq!(hint.tool, crate::actions::read::QUERY_EXECUTE);
        assert!(COUNT_NOTE.contains(crate::actions::read::QUERY_EXECUTE));
    }

    /// A page of matches is not a number, a close match is not a match, and an
    /// article may say it in other words.
    #[test]
    fn results_that_are_no_answer_say_so() {
        let response = |counting: bool, relaxed: bool| SearchResponse {
            relaxed,
            route_hint: counting.then(|| RouteHintDto {
                tool: "query.execute".into(),
            }),
            ..response(Vec::new())
        };
        assert_eq!(note(&response(false, false), false), None);
        assert_eq!(
            note(&response(true, false), false).as_deref(),
            Some(COUNT_NOTE)
        );
        assert_eq!(
            note(&response(false, true), false).as_deref(),
            Some(CLOSE_MATCHES_NOTE)
        );
        let all = note(&response(true, true), true).expect("all the notes");
        for note in [COUNT_NOTE, CLOSE_MATCHES_NOTE, NO_ARTICLE_NOTE] {
            assert!(all.contains(note), "{all}");
        }
    }

    /// A model is offered one search, and the parts of it where that one is not
    /// to be had.
    #[test]
    fn a_model_is_offered_one_search() {
        let registry = crate::registry::ActionRegistry::new();
        let find = |id: &str| registry.builtin(id).expect(id);
        let parts = PARTS_OF_SEARCH.map(find);
        let ids = |offer: Vec<&ActionDescriptor>| -> Vec<&'static str> {
            offer.iter().map(|d| d.id.as_str()).collect()
        };
        let others = ["record.get", "query.execute", "knowledge.answer"].map(find);
        assert_eq!(
            ids(offered(
                parts
                    .into_iter()
                    .chain([find(SEARCH_RECORDS)])
                    .chain(others)
            )),
            [
                SEARCH_RECORDS,
                "record.get",
                "query.execute",
                "knowledge.answer"
            ]
        );
        assert_eq!(ids(offered(parts)), PARTS_OF_SEARCH);
    }

    /// What a model reads of a result: where it is and what it says.
    #[test]
    fn a_model_is_given_what_it_can_use() {
        let mut found = hit(&["The roof leaked."]);
        found.passages[0].source_entity = Some("note".into());
        let answer = for_model(&response(vec![found])).expect("serializes");
        assert_eq!(
            answer["items"],
            json!([{
                "entity_logicalname": "account",
                "record_id": Uuid::from_u128(7),
                "title": "Gulf Falcon Logistics",
                "passages": [{ "text": "The roof leaked.", "source_entity": "note" }],
            }])
        );
        assert!(answer.get("impression_id").is_none(), "{answer}");
        assert_eq!(answer["total"]["value"], 1);
    }

    /// Of a long article the part that was asked about, marked as a part; the
    /// more the records take, the less of it.
    #[test]
    fn an_article_takes_what_the_records_leave() {
        let long = format!(
            "{}Refunds are paid within 30 days. {}",
            "Nothing of interest. ".repeat(400),
            "Nothing of interest. ".repeat(800)
        );
        let shown = |records: usize| -> (usize, bool, bool) {
            let records = json!({ "items": "x".repeat(records) });
            let articles =
                articles_for_model(&records, vec![article(&long)], "refunds").expect("serializes");
            let passage = articles[0]["passage"].as_str().expect("a passage");
            (
                passage.chars().count(),
                passage.contains("Refunds are paid within 30 days."),
                articles[0]["truncated"] == true,
            )
        };
        let (alone, said, cut) = shown(100);
        assert!(alone > 10_000 && alone < MAX_ANSWER_CHARS, "{alone}");
        assert!(said && cut);
        let (beside, said, cut) = shown(9_000);
        assert!(beside > 1_800 && beside < 2_200, "{beside}");
        assert!(said && cut);
        let (least, said, _) = shown(11_400);
        assert!((500..=700).contains(&least), "{least}");
        assert!(said);

        let whole = articles_for_model(&json!({}), vec![article("Refunds: 30 days.")], "refunds")
            .expect("serializes");
        assert_eq!(whole[0]["passage"], "Refunds: 30 days.");
        assert_eq!(whole[0]["truncated"], false);
    }

    /// An answer that is too long loses the passages of the later results
    /// first, then an article, and no record.
    #[test]
    fn an_answer_is_cut_where_it_tells_least() {
        let text = "\u{0628}\n".repeat(200);
        let results = |count: usize| -> Vec<SearchHit> {
            (0..count)
                .map(|_| hit(&[text.as_str(), text.as_str()]))
                .collect()
        };
        let passages = |answer: &Value| -> Vec<usize> {
            answer["items"]
                .as_array()
                .expect("the records")
                .iter()
                .map(|item| item["passages"].as_array().expect("passages").len())
                .collect()
        };
        let cut = |count: usize, articles: usize| -> Value {
            let mut answer = for_model(&response(results(count))).expect("serializes");
            answer["articles"] = (0..articles)
                .map(|_| as_json(&article(&text)).expect("serializes"))
                .collect();
            fit(&mut answer);
            assert!(length(&answer) <= MAX_ANSWER_CHARS, "{}", length(&answer));
            answer
        };
        let short = cut(3, 2);
        assert_eq!(passages(&short), [2, 2, 2]);
        assert_eq!(short["articles"].as_array().map(Vec::len), Some(2));
        let long = cut(8, 3);
        assert_eq!(passages(&long)[..3], [2, 2, 2]);
        assert_eq!(passages(&long).len(), 8);
        assert!(passages(&long)[7] == 0, "{:?}", passages(&long));
        assert_eq!(long["articles"].as_array().map(Vec::len), Some(3));
        let longer = cut(25, 14);
        assert_eq!(passages(&longer).len(), 25);
        assert_eq!(passages(&longer)[3..], [0; 22]);
        assert!(longer["articles"].as_array().is_some_and(|a| a.len() < 14));
    }

    /// **D-512 §7.** The articles are searched within the session's knowledge
    /// scope, so a session narrowed to some collections is never shown one from
    /// another.
    #[test]
    fn articles_are_bound_by_the_session_knowledge_scope() {
        let source = include_str!("search_records.rs");
        let code = source
            .split_once("#[cfg(test)]")
            .map(|(before, _)| before)
            .expect("test marker");
        let calls: Vec<&str> = code
            .match_indices("articles_beside_records(")
            .map(|(at, _)| &code[at..at + 300])
            .collect();
        assert_eq!(calls.len(), 1);
        assert!(
            calls[0].contains("ctx.session_knowledge_source_refs.as_deref()"),
            "the articles must be searched in the session's scope: {}",
            calls[0]
        );
    }

    #[test]
    fn a_cursor_names_the_next_page() {
        assert_eq!(parse_cursor(&page_cursor(3)), Some(3));
        assert_eq!(parse_cursor("page:0"), None);
        assert_eq!(parse_cursor("3"), None);
        let parsed: SearchArgs =
            serde_json::from_value(serde_json::json!({ "query": "acme", "facets": true }))
                .expect("facets is an argument");
        assert!(parsed.facets);
    }

    #[test]
    fn unknown_arguments_are_refused() {
        let parsed: Result<SearchArgs, _> =
            serde_json::from_value(serde_json::json!({ "query": "acme", "entity": "account" }));
        assert!(parsed.is_err());
    }
}
