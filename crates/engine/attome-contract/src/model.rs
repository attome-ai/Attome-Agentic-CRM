//! `EngineModel` registration: mounted only when the `contract` module is on.
use attome_core::{EngineModel, EngineState};
use attome_modules::{MODULE_CONTRACT, ModuleId};
use axum::{
    Router,
    routing::{get, post},
};

/// Registered in `attome::boot::register_engines`.
#[derive(Debug)]
pub struct ContractModel;

/// Y4-T1: this engine's module manifest.
pub const MANIFEST: attome_core::module_manifest::ModuleManifest =
    attome_core::module_manifest::ModuleManifest {
        version: env!("CARGO_PKG_VERSION"),
        depends_on: &[],
        platform: attome_core::module_manifest::BUILT_IN_PLATFORM,
    };

impl EngineModel for ContractModel {
    fn manifest(&self) -> Option<attome_core::module_manifest::ModuleManifest> {
        Some(MANIFEST)
    }

    fn name(&self) -> &'static str {
        "attome-contract"
    }

    fn module_id(&self) -> ModuleId {
        MODULE_CONTRACT
    }

    fn owned_entities(&self) -> &'static [&'static str] {
        // `changesets/platform/0054-attome-contract.json`.
        &[
            "contract_version",
            "contract_comparison",
            "contract_import",
            "contract_playbook_rule",
            // `changesets/platform/0059-attome-contract-counterparty.json`.
            "counterparty_match_proposal",
        ]
    }

    /// W1-T5: the playbook deviations only the playbook check writes.
    fn engine_managed_fields(&self) -> &'static [(&'static str, &'static str)] {
        &[("contract", crate::playbook::DEVIATIONS_FIELD)]
    }

    /// W1-T5: the playbook check on every save of a contract or its clauses.
    fn record_checks(
        &self,
    ) -> Vec<(
        &'static str,
        std::sync::Arc<dyn attome_core::record_check::RecordCheck>,
    )> {
        vec![
            (
                "contract",
                std::sync::Arc::new(crate::playbook::PlaybookCheck),
            ),
            (
                "contract_clause",
                std::sync::Arc::new(crate::playbook::PlaybookCheck),
            ),
        ]
    }

    fn routes(&self) -> Router<EngineState> {
        Router::new()
            .route(
                "/api/v1/contract/counterparty-proposals/{id}/decide",
                post(crate::counterparty::post_decide),
            )
            .route(
                "/api/v1/contract/counterparty-match/run",
                post(crate::counterparty::post_run),
            )
            .route(
                "/api/v1/contract/contracts/{id}/draft",
                post(crate::draft::post_draft),
            )
            .route(
                "/api/v1/contract/contracts/{id}/send-for-signature",
                post(crate::signature::post_send),
            )
            .route(
                "/api/v1/contract/contracts/{id}/share-for-review",
                post(crate::negotiation::post_share),
            )
            .route(
                "/api/v1/contract/review/{token}",
                get(crate::negotiation::get_review).post(crate::negotiation::post_review),
            )
            .route(
                "/api/v1/contract/contracts/{id}/compare",
                post(crate::compare::post_compare),
            )
            // W1-T12: propose from an old contract's text; a person accepts.
            .route(
                "/api/v1/contract/imports/{id}/propose",
                post(crate::import::post_propose),
            )
            .route(
                "/api/v1/contract/imports/{id}/accept",
                post(crate::import::post_accept),
            )
    }
}
