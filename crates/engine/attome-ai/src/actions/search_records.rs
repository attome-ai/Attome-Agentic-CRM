//! `search.records` — find records by name, keyword or partial text (C5;
//! closes G9, the tool description the old chat loop carried with no
//! action behind it).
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
//! Snippets are record text, attacker-influenceable. The agent loop wraps
//! every tool result in `Segment::Untrusted`, and the call taints the turn —
//! which is why a write proposed after a search is confirmed or approved,
//! never executed on the model's word alone.
//!
//! ## Counting questions and close matches
//!
//! Two kinds of result look like an answer and are not, so `note` says so in
//! words. A question that asks for a count gets the records that match it,
//! which are one page of them and not a number (`route_hint` names the tool
//! that counts). And when no record has every word of the query, the results
//! are only the closest ones (`relaxed`).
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

use std::future::Future;
use std::pin::Pin;

use attome_core::EngineState;
use attome_modules::MODULE_SEARCH;
use attome_search::router::Audience;
use attome_search::routes::{
    SearchOptions, SearchResponse, execute_search_with, validate_paging, validate_query,
};
use attome_types::AppError;
use serde::Deserialize;
use serde_json::Value;

use crate::context::ActionContext;
use crate::descriptor::{ActionDescriptor, ActionId, Effect, RetryClass, RiskTier};
use crate::execute::{Action, ActionResult};

/// The action id.
pub const SEARCH_RECORDS: &str = "search.records";

/// A page a model can read. The route allows 100; a tool result that size is
/// context spent on rows the model will not use, so the published schema caps
/// lower and the default is a first page, not a dump.
const DEFAULT_PAGE_SIZE: i64 = 10;

/// What the model is told when it asked for a number.
const COUNT_NOTE: &str = "This asks for a count or a total. These are the best matches, not all \
     of them: use query.execute for the number.";

/// What the model is told when nothing found has every word it asked for.
const CLOSE_MATCHES_NOTE: &str = "No record has every word of the query. These are the closest: \
     some have only some of the words, others a similar spelling. Check that one is the right \
     record before you use it.";

/// What the model must know about these results before it uses them.
fn note(response: &SearchResponse) -> Option<String> {
    let notes: Vec<&str> = [
        response.route_hint.is_some().then_some(COUNT_NOTE),
        response.relaxed.then_some(CLOSE_MATCHES_NOTE),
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
      "description": "A name, keyword, identifier or partial text to look for, e.g. a customer name or an invoice number. Not a question to count or total - use query.execute for that."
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
        "Find records by name, keyword, or partial text when you do not \
         know the id. Returns matches ranked by relevance. Do NOT use this \
         to count or total anything — it returns a page of results, not the \
         whole set, so any arithmetic over it is wrong.",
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
            let admission = crate::mcp::admission::ReadAdmission::for_caller(state, ctx)?;
            if let Some(admission) = &admission
                && let Some(entity) = attome_search::dsl::parse(&q).entity_filter
                && !admission.admits(&entity)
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
            let response =
                execute_search_with(state, &ctx.security, &q, page, page_size, audience, options)
                    .await?;
            let mut value = serde_json::to_value(&response)
                .map_err(|e| AppError::internal(format!("search serialization failed: {e}")))?;
            if let Some(object) = value.as_object_mut() {
                if response.has_more {
                    object.insert(
                        "next_cursor".to_owned(),
                        Value::String(page_cursor(page.saturating_add(1))),
                    );
                }
                if let Some(note) = note(&response) {
                    object.insert("note".to_owned(), Value::String(note));
                }
            }
            Ok(ActionResult::plain(value))
        })
    }
}

#[cfg(test)]
mod tests {
    use attome_search::routes::{RouteHintDto, Total};

    use super::*;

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

    /// A page of matches is not a number, and a close match is not a match.
    #[test]
    fn results_that_are_no_answer_say_so() {
        let response = |counting: bool, relaxed: bool| SearchResponse {
            items: Vec::new(),
            total: Total::Exact { value: 0 },
            page: 1,
            page_size: DEFAULT_PAGE_SIZE,
            has_more: false,
            route: "hybrid".into(),
            degraded: Vec::new(),
            relaxed,
            route_hint: counting.then(|| RouteHintDto {
                tool: "query.execute".into(),
            }),
            impression_id: None,
            limited: false,
            facets: None,
            ask: None,
        };
        assert_eq!(note(&response(false, false)), None);
        assert_eq!(note(&response(true, false)).as_deref(), Some(COUNT_NOTE));
        assert_eq!(
            note(&response(false, true)).as_deref(),
            Some(CLOSE_MATCHES_NOTE)
        );
        let both = note(&response(true, true)).expect("both notes");
        assert!(both.contains(COUNT_NOTE) && both.contains(CLOSE_MATCHES_NOTE));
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
