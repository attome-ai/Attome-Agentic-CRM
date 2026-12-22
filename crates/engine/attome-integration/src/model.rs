//! `EngineModel` registration for Integration & Connectors (M59) — mounts the
//! system admin CRUD + credential/test-connection routes (`admin.rs`) and
//! the inbound webhook route (`webhook.rs`).
use attome_core::{EngineModel, EngineState};
use attome_modules::{MODULE_INTEGRATION, ModuleId};
use axum::Router;

/// Registered via `EngineSystem::builder(state).register(IntegrationModel)` —
/// only mounted when `integration` is a licensed module bit (D-010). Shares
/// `MODULE_INTEGRATION` with `attome-events` (M62/D-403) — see this crate's
/// `lib.rs` doc comment for why that is a deliberate shared bit, not a
/// collision.
#[derive(Debug)]
pub struct IntegrationModel;

/// Y4-T1: this engine's module manifest.
pub const MANIFEST: attome_core::module_manifest::ModuleManifest =
    attome_core::module_manifest::ModuleManifest {
        version: env!("CARGO_PKG_VERSION"),
        depends_on: &[],
        platform: attome_core::module_manifest::BUILT_IN_PLATFORM,
    };

impl EngineModel for IntegrationModel {
    fn manifest(&self) -> Option<attome_core::module_manifest::ModuleManifest> {
        Some(MANIFEST)
    }

    fn name(&self) -> &'static str {
        "attome-integration"
    }

    fn module_id(&self) -> ModuleId {
        MODULE_INTEGRATION
    }

    /// `changesets/platform/0005-attome-integration.json` provisions these two entities —
    /// `integration_credential` (migration `0195`) is deliberately never
    /// registered as a browsable entity, same reasoning `attome-s2s` withholds
    /// `s2s_client_key`.
    fn owned_entities(&self) -> &'static [&'static str] {
        &["integration_system", "integration_event"]
    }

    fn routes(&self) -> Router<EngineState> {
        crate::admin::routes()
            .merge(crate::webhook::routes())
            .merge(crate::warehouse_load::routes())
            // M16-T3: recording RPA steps by showing.
            .merge(crate::rpa_record::routes())
            // D15-T1: a person's own mailbox connection.
            .merge(crate::connector::adapters::user_mail_sync::routes())
            // J7-T1: online meetings.
            .merge(crate::connector::adapters::video::routes())
            // J5-T3: WhatsApp numbers, template sync and variable maps.
            .merge(crate::whatsapp_templates::routes())
    }
}
