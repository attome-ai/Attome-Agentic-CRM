//! A search as a person makes it in the search box, and as the assistant makes
//! it through its own tool.

use std::sync::Arc;

use attome_ai::context::ActionContext;
use attome_ai::descriptor::RiskTier;
use attome_ai::execute::{ActionOutcome, Executors, dispatch};
use attome_ai::gate::GateInputs;
use attome_ai::registry::ActionRegistry;
use attome_config::{AiEnablement, AiSurface};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use crate::{TestApp, TestUser};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    /// Somebody at the search box.
    Person,
    /// The assistant, working for the same user.
    Assistant,
}

pub const BOTH: [Who; 2] = [Who::Person, Who::Assistant];

/// What `who` is told when they look for `query` with the rights of `user`.
pub async fn search(app: &TestApp, who: Who, user: &TestUser, query: &str) -> Value {
    if who == Who::Person {
        let escaped: String = query.bytes().map(|b| format!("%{b:02X}")).collect();
        let path = format!("/api/v1/search?q={escaped}&facets=true");
        let (status, answer) = app.request_as(&user.cookie, Method::GET, &path, None).await;
        assert_eq!(status, StatusCode::OK, "{query}: {answer}");
        return answer;
    }
    let rights = attome_security::resolve_uncached(app.db(), user.id)
        .await
        .expect("the rights of the user");
    let outcome = dispatch(
        &app.state,
        &ActionRegistry::new(),
        &Executors::new(),
        "search.records",
        &ActionContext::agent(Arc::new(rights), RiskTier::Read),
        &GateInputs {
            licensed: true,
            ai: &AiEnablement {
                enabled: true,
                chat: true,
                ..AiEnablement::default()
            },
            surface: Some(AiSurface::Chat),
            external_effects_enabled: false,
        },
        &json!({ "query": query, "facets": true }),
    )
    .await;
    match outcome {
        Ok(ActionOutcome::Completed { result, .. }) => result,
        other => panic!("{query}: {other:?}"),
    }
}

/// The titles in `answer`, best first.
pub fn titles(answer: &Value) -> Vec<&str> {
    answer["items"]
        .as_array()
        .expect("items")
        .iter()
        .map(|hit| hit["title"].as_str().unwrap_or("(no title)"))
        .collect()
}

/// Every change made so far is in the index.
pub async fn indexed(app: &TestApp) {
    crate::feed_settled(app).await;
    for _ in 0..500 {
        match attome_search::drain_tick(&app.state).await.expect("index") {
            Some(pass) if pass.read == 0 => return,
            Some(_) => {}
            // Something else is indexing.
            None => tokio::time::sleep(std::time::Duration::from_millis(50)).await,
        }
    }
    panic!("the index never caught up");
}
