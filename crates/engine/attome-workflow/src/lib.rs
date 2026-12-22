pub mod admin;
pub mod assign;
pub mod catalog_backfill;
/// Z11-T15: Condition nodes as V2 rule expressions.
pub mod condition;
pub mod conflict;
pub mod dead_letter_admin;
pub mod dead_letter_source;
pub mod engine;
pub mod entity_trigger;
pub mod escalation;
pub mod graph;
pub mod instance_admin;
pub mod instance_control;
pub mod journey_control;
/// D4-T1: lead assignment rule sets.
pub mod lead_assignment;
/// L5-T2: a flow's lineage edges.
pub mod lineage_source;
/// S14-T1: the `map` node's transform.
pub mod map;
pub mod model;
pub mod node_types;
/// Workflows as configuration: the export and the applier's writes.
pub mod reconcile;
pub mod retention;
pub mod schedule_trigger;
pub mod scheduler;
/// D17-T1: sales sequences (definition kind `sequence`).
pub mod sequence;
pub mod simulate;
pub mod sla_sweep;
pub mod speed_to_lead;
pub mod timer_follow;
pub mod trigger_index;

pub use engine::WorkflowModel;

/// Advisory-lock namespace for every key taken under the `"attome-workflow/…"`
/// prefix (guidelines §2's `"{crate}/{operation}:{resource}"` convention) —
/// `admin.rs`'s definition-create, version-create, and version-publish locks.
///
/// Bound as the first argument of the two-argument
/// `pg_try_advisory_xact_lock($1, hashtext($2))` so a `hashtext` collision
/// between two unrelated keys can only happen *within* this subsystem, never
/// across subsystems (L-1 / TODO-027). The workspace-wide assignment table,
/// and the test that proves the ids stay distinct, live in
/// `crates/server/tests/advisory_lock_namespaces.rs`. Never reuse or renumber
/// an id.
pub const ADVISORY_LOCK_NAMESPACE: i32 = 7;

/// P-api-contract Phase 1 — this crate's slice of the workspace OpenAPI
/// document, merged in by `attome_api::openapi_document()`.
pub fn openapi() -> utoipa::openapi::OpenApi {
    let mut doc = admin::openapi_fragment();
    doc.merge(instance_admin::openapi_fragment());
    doc.merge(instance_control::openapi_fragment());
    doc.merge(journey_control::openapi_fragment());
    doc.merge(dead_letter_admin::openapi_fragment());
    doc.merge(simulate::openapi_fragment());
    doc.merge(sequence::openapi_fragment());
    doc
}
