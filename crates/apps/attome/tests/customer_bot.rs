//! N18-T4: every customer route of the web portal is a bot action or has a
//! written reason why it is not (`attome_ai::actions::customer_tasks::PORTAL_PARITY`).
//!
//! The routes come from the committed `openapi.json`, so a new portal route
//! fails this test until someone decides whether the customer bot offers it.
//! No services needed: `cargo test -p attome --test customer_bot parity`.

#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test code: a failed step should panic with its message"
)]

use std::collections::BTreeSet;
use std::path::Path;

use attome_ai::actions::customer_records::is_customer_action;
use attome_ai::actions::customer_tasks::{PORTAL_PARITY, Parity};
use serde_json::Value;

/// Every `METHOD path` of the portal's customer routes in `openapi.json`.
fn portal_routes() -> BTreeSet<String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../openapi.json");
    let text = std::fs::read_to_string(&path).expect("openapi.json");
    let doc: Value = serde_json::from_str(&text).expect("openapi.json parses");
    let mut routes = BTreeSet::new();
    for (route, ops) in doc["paths"].as_object().expect("paths") {
        if !route.starts_with("/{keyword}/") {
            continue;
        }
        for method in ["get", "post", "put", "patch", "delete"] {
            if ops.get(method).is_some() {
                routes.insert(format!("{} {route}", method.to_uppercase()));
            }
        }
    }
    routes
}

// feature: N18
#[test]
fn parity_every_portal_route_is_a_bot_action_or_has_a_reason() {
    let routes = portal_routes();
    assert!(
        routes.len() > 50,
        "the portal's routes were not found in openapi.json"
    );
    let mapped: BTreeSet<String> = PORTAL_PARITY.iter().map(|(r, _)| (*r).to_owned()).collect();
    let unmapped: Vec<&String> = routes.difference(&mapped).collect();
    assert!(
        unmapped.is_empty(),
        "portal routes with neither a bot action nor a reason in PORTAL_PARITY: {unmapped:?}"
    );
    let gone: Vec<&String> = mapped.difference(&routes).collect();
    assert!(
        gone.is_empty(),
        "PORTAL_PARITY names routes the portal no longer has: {gone:?}"
    );
    for (route, parity) in PORTAL_PARITY {
        if let Parity::Action(id) = parity {
            assert!(
                is_customer_action(id),
                "{route}: {id} is not a customer action"
            );
        }
    }
}

// feature: N18
#[test]
fn parity_every_bot_operation_meets_a_portal_route() {
    // The other way round: each portal operation the bot offers stands for a
    // portal route (the flows stand for the role's own grants instead).
    let offered: BTreeSet<&str> = PORTAL_PARITY
        .iter()
        .filter_map(|(_, p)| match p {
            Parity::Action(id) => Some(*id),
            Parity::Reason(_) => None,
        })
        .collect();
    for id in attome_ai::actions::customer_tasks::TASK_ACTIONS {
        let flows = id.starts_with("customer.flow.");
        assert!(
            flows || offered.contains(id),
            "{id} meets no portal route in PORTAL_PARITY"
        );
    }
}
