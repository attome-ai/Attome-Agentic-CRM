//! A deployment's configuration as one document — `attome-bundle/v1`.
//!
//! The document is the declarative state of the configuration metadata: what
//! `attome config pull` writes to a folder, what one deployment exports for
//! another, what a package carries. It changes nothing by itself: the
//! changeset engine (`crate::changeset`) plans the difference between it and
//! the live configuration and applies that.
//!
//! - [`model`] — the document's types and the format gate ([`parse_bundle`]);
//! - [`canonical`] — deterministic bytes and the SHA-256 [`bundle_hash`];
//! - [`export`] — live metadata as the document, every UUID reference
//!   translated to a logical key;
//! - [`plan`] — wanted against live, object by object: what the changeset
//!   planner and an install preview compare with;
//! - [`record_sets`] — reference data: resolved by key against live tables,
//!   written through the ordinary entity-mutation primitives;
//! - [`derived_id`] — deterministic ids for new rows, so the same document
//!   makes the same ids on every fresh deployment (D-374 amendment);
//! - [`pull`] — fetch and verify the document `deployment.bundle_ref` names;
//! - [`package`], [`package_routes`], [`catalogue`] — signed packages;
//! - [`routes`] — `/api/v1/admin/metadata/{export,drift,sync}`.
//!
//! **Allow-list.** Only the component types `model.rs` defines are exported
//! or planned. Users, user grants, API keys, S2S clients and secrets and
//! sessions are not in the model, so they cannot leak: there is no generic
//! table reader here.
//!
//! Identity is logical keys, never UUIDs.

pub mod canonical;
pub mod catalogue;
pub mod derived_id;
pub mod export;
/// T8-T2: what installing a package does, from its bundle plan.
pub mod install_preview;
pub mod model;
pub(crate) mod model_objects;
/// T8-T1: a bundle with a signed manifest.
pub mod package;
pub mod package_routes;
pub mod plan;
pub mod pull;
pub mod record_sets;
pub mod routes;

pub use canonical::{bundle_hash, canonical_json, hash_bytes};
pub use derived_id::derived_id;
pub use export::{PLATFORM_VERSION, applied_schema_version, export_bundle};
pub use model::{
    AppDef, AttributeDef, AttributePatch, BUNDLE_FORMAT, Bundle, BundleDependency, EntityDef,
    FieldSecurityProfileDef, FormatError, GrantCondition, KNOWN_FIELD_TYPES, PermissionSetAccess,
    PermissionSetDef, PrivilegeDef, ProfileField, QueryDef, QueryEntityMapping, QueryRef,
    RecordSet, Requires, RoleDef, RoleEntityAccess, RoleGrant, SidebarDef, ViewDef, check_format,
    parse_bundle,
};
pub use plan::{
    BundlePlan, Diff, PlanAction, PlanEntry, PlanOptions, PlanSummary, build_plan, check_requires,
    diff_bundles, plan_bundle,
};
pub use pull::{SyncOutcome, SyncStatus, fetch_and_verify, sync};
pub use record_sets::{apply_record, plan_record_sets, record_key};
