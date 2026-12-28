use attome_core::EngineState;
/// Generic entity CRUD: GET / POST / PATCH / DELETE for any entity table
/// registered in entity_info. Entity logicalname is validated against the
/// DB before being used in dynamic SQL, preventing injection.
use axum::{Router, routing::get};

mod access;
mod access_explain;
/// Y12-T8: a renamed attribute's old name during its alias period.
pub(crate) mod aliases;
/// A27-T3 — changing a record's type, with a preview.
mod change_type;
pub mod clone;
/// K7-T1: declared records refuse the generic write path.
pub mod declared;
mod expand;
pub mod favourites;
/// C3-T1: the caller's feed.
pub mod feed;
mod hierarchy;
/// U6 (basic-units plan B-R12, D-601): `/{entity}/{id}/history`, the
/// record-scoped, field-security-filtered change history.
pub mod history;
mod key_address;
/// S1-T2: `GET /api/v1/{entity}`, the keyset list.
mod list;
/// M01-core C-05: the shared, RLS-aware lookup/polymorphic-reference
/// display-name batch — see its module doc comment.
mod lookup_names;
/// L1-T4: master data contributions and golden-record rebuilds.
pub mod master;
mod merge;
mod mutations;
pub mod new_record;
mod record_shares;
pub mod recycle_bin;
/// M01 Core P3 gap (D-455): `/{entity}/{id}/related/{relationship}` — the
/// generic M:M link/unlink/list API.
mod related;
mod resolve;
mod response;
/// A10-T5: why a rollup has its value.
mod rollup_explain;
mod row_version;
pub(crate) mod row_version_cache;
/// B16-T5: `GET /api/v1/scan/find`, a scanned value to the readable records
/// holding it.
pub mod scan;
/// S1-T8: record writes staged in one transaction for an all_or_none
/// composite request.
pub(crate) mod staged;
/// A document written together with its lines, for the engines that make one
/// from another (an order from a quote).
pub use staged::create_with_lines;
mod survivorship;
/// L1-T3: the source-system rank survivorship strategy.
pub use survivorship::{
    Contribution, SOURCE_SYSTEM_RANK, SourceSystemRank, TieBreak, check_rule_config,
};
pub mod tags;
/// A1-T10: opt-in time travel (history table, as-of reads, restore).
pub mod time_travel;
/// U3 (basic-units plan B-R4, D-601): `/{entity}/{id}/timeline`, the
/// entity-generic record timeline. `pub` so `attome-service`'s ticket route is a
/// thin caller of it.
pub mod timeline;
/// B1-T2: pinning timeline entries.
mod timeline_pins;
/// M10-T4: a record's pending timers.
mod timers;
mod upsert;

#[cfg(test)]
mod tests;

// Re-exports so every item that was reachable at `entity_crud::X` before this
// directory split still is (external callers: bulk.rs, admin/attribute.rs,
// admin/entity.rs, query_exec.rs, approval_admin.rs, files.rs, files_scan.rs,
// retention.rs, erasure_admin.rs, system.rs, entity_mutation.rs).
// D-477 (T3-2): pub, not pub(crate) — attome-server's approval_admin.rs,
// bulk_transform.rs, communication.rs, data_export.rs, data_profile_admin.rs,
// duplicates_admin.rs, duplicates_match.rs, files.rs, migration.rs, and
// relationship_admin.rs all call into these directly, and attome-server is now
// an external crate to this one.
/// M01 Core C-12: `resolve_cascade_dependent_access` resolves the per-dependent
/// access data `guard_cascade_dependent_access` needs, on the pool, before a
/// caller's own mutation transaction opens — `bulk.rs`'s `apply_one`/
/// `dry_run_one`/`apply_staged_one` all call it the same way
/// `mutations.rs::delete_record` (this directory) does. See
/// `access::resolve_cascade_dependent_access`'s doc comment.
pub use access::resolve_cascade_dependent_access;
pub use access::{
    LEDGER_ENTITIES, POLYMORPHIC_AUDIT_ENTITIES, POLYMORPHIC_CHILD_ENTITIES, fetch_audit_ctx,
    grant_creator_share, grant_user_share_in_tx, guard_cascade_dependent_access,
    referenced_record_visible, require_record_access, require_record_access_with,
    resolve_record_access_inputs, revoke_share_in_tx,
};
// Used only inside this crate — kept crate-private. C-10: `mutation_ring`
// (a sibling top-level module, external to this directory) is now a fourth
// caller of the first two, and the ring's hard-delete path needs the third
// (`invalidate_privilege_grant_user`) directly — see
// `GrantInvalidation::ByUser`'s doc comment for why that one case can't go
// through `invalidate_privilege_grant_target`.
/// A26-T4: a record read's access check, for the derived entity explanation.
pub(crate) use access::require_record_read;
pub(crate) use access::{bind_read_scope, bind_read_scope_as, read_scope};
pub(crate) use access::{
    invalidate_audit_user_if_systemuser, invalidate_privilege_grant_target,
    invalidate_privilege_grant_user,
};
/// U1 (basic-units plan B-R1): the parent-record gate for polymorphic child
/// entities, shared by this directory's single-record CRUD and `bulk.rs`.
pub(crate) use access::{require_child_parent_access, require_child_parent_access_for_write};
/// M01-core C-05 — `pub`, not `pub(crate)`: `query_exec.rs` (this crate, a
/// sibling module of this directory) and `attome-server`'s `documents_tree.rs`
/// (an external crate, D-477) both batch a lookup/polymorphic-reference
/// field's display name through this same RLS-aware helper instead of each
/// running its own unpredicated `WHERE id = ANY($1)`.
pub use lookup_names::{ResolvedLookup, resolve_visible};
/// D-432 / M13 — the merge core, shared by the HTTP `/{entity}/{id}/merge`
/// endpoint and `duplicates_admin`'s manual/auto-merge paths. See
/// `merge::admin_security_context`'s doc comment for the authorization
/// posture the latter two rely on. `pub`, not `pub(crate)`, since
/// `duplicates_admin.rs`/`approval_admin.rs` (D-477: now external crates)
/// call all three directly.
pub use merge::{
    MergeMove, MergePreview, MergeResponse, MergeUndone, admin_security_context, do_merge_core,
    merge_preview, undo_merge,
};
/// `pub`, not `pub(crate)` — `communication.rs` (D-477: now external) uses
/// this directly too.
pub use mutations::field_changes_from_obj;
/// C-10: `mutation_ring` calls this directly for the create/update paths'
/// file-field mirror step, rather than each mutation call site remembering
/// to call it itself. `pub(crate)`, not `pub` — no crate outside this one
/// needs it.
pub(crate) use mutations::sync_file_field_documents;
/// The record read with its full authorization, minus every transport
/// concern. `pub` (not `pub(crate)`) so `attome-ai`'s `record.get` reuses
/// THIS path rather than growing a second one — the same reasoning that makes
/// `entity_mutation` public for `attome-workflow`'s Create/Update nodes.
pub use mutations::{ACTION_RECORD_HARD_DELETE, forget_file_text, hard_delete_record_for};
pub use mutations::{
    CreateCheck, CreateCheckWarning, UpdateOutcome, create_record_for, create_record_with_id_for,
    delete_record_for, read_record, read_record_bulk, restore_record_for, update_record_for,
    update_record_for_outcome, update_record_for_with_comment, validate_create,
};
pub use recycle_bin::{LargeDelete, take_large_deletes};
/// AA7-T4: the record shape `query/changes` answers with.
pub use response::EntityRecordResponse;
/// M07 Phase A: `POST /{entity}/{id}/transition` takes an optional `If-Match`
/// (absent = the record's current version) with the same parsing rules as
/// the delete/restore paths.
pub use row_version::optional_expected_row_version;

/// `pub`, not `pub(crate)` — a dozen `attome-server` admin surfaces
/// (D-477: now an external crate) resolve a logicalname through this.
pub use resolve::resolve_entity;
/// The direct-Postgres resolver for callers holding only a `DbPool`
/// (`attome-server`'s bundle record sets).
pub use resolve::resolve_entity_from_db;

// Pulled in only to feed the pure-logic unit tests' `use super::*;` below —
// production code in this module never names these directly (each submodule
// that needs them imports them itself).
#[cfg(test)]
use crate::entity_mutation::{json_to_str, sql_cast, validate_body};
#[cfg(test)]
use attome_core::{AttrInfo, OnTargetDelete};
#[cfg(test)]
use attome_types::AppError;
#[cfg(test)]
use row_version::{
    expected_row_version, expected_upsert_row_version, if_none_match_row_version, row_version_etag,
};
#[cfg(test)]
use serde_json::Value;

// â”€â”€ Routes â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/// P-api-contract Phase 1 — this sub-tree's slice of the workspace OpenAPI
/// document; merged by `crate::openapi::openapi_document`.
pub fn openapi() -> utoipa::openapi::OpenApi {
    let mut doc = mutations::openapi_fragment();
    doc.merge(upsert::openapi_fragment());
    doc.merge(list::openapi_fragment());
    doc.merge(hierarchy::openapi_fragment());
    doc.merge(merge::openapi_fragment());
    doc.merge(change_type::openapi_fragment());
    doc.merge(timers::openapi_fragment());
    doc.merge(related::openapi_fragment());
    doc.merge(timeline::openapi_fragment());
    doc.merge(timeline_pins::openapi_fragment());
    doc.merge(feed::openapi_fragment());
    doc.merge(record_shares::openapi_fragment());
    doc.merge(access_explain::openapi_fragment());
    doc.merge(rollup_explain::openapi_fragment());
    doc.merge(history::openapi_fragment());
    doc.merge(time_travel::openapi_fragment());
    doc.merge(favourites::openapi_fragment());
    doc.merge(clone::openapi_fragment());
    doc.merge(tags::openapi_fragment());
    doc.merge(scan::openapi_fragment());
    doc.merge(recycle_bin::openapi_fragment());
    doc.merge(new_record::openapi_fragment());
    doc.merge(key_address::openapi_fragment());
    doc
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/me/recent",
            get(favourites::list_recent)
                .post(favourites::report_recent)
                .delete(favourites::delete_recent),
        )
        .route("/api/v1/me/favourites", get(favourites::list_favourites))
        .route(
            "/api/v1/{entity}/{id}/tags",
            get(tags::list_record_tags).post(tags::add_record_tag),
        )
        .route(
            "/api/v1/{entity}/{id}/tags/{tag_id}",
            axum::routing::delete(tags::remove_record_tag),
        )
        .route(
            "/api/v1/{entity}/tags/bulk",
            axum::routing::post(tags::bulk_tag_records),
        )
        .route("/api/v1/tags/suggest", get(tags::suggest_tags))
        .route("/api/v1/scan/find", get(scan::scan_find))
        .route("/api/v1/feed", get(feed::get_feed))
        .route("/api/v1/scan/act", axum::routing::post(scan::scan_act))
        .route(
            "/api/v1/admin/tags/{tag_id}/merge",
            axum::routing::post(tags::merge_tag_route),
        )
        .route(
            "/api/v1/admin/tags/{tag_id}/unmerge",
            axum::routing::post(tags::unmerge_tag_route),
        )
        .route(
            "/api/v1/tags/{tag_id}/records",
            get(tags::list_tagged_records),
        )
        .route(
            "/api/v1/admin/tag-groups",
            get(tags::list_tag_groups).post(tags::create_tag_group),
        )
        .route(
            "/api/v1/me/favourites/lists",
            axum::routing::post(favourites::create_my_list),
        )
        .route(
            "/api/v1/me/favourites/lists/{id}",
            axum::routing::put(favourites::replace_my_list).delete(favourites::delete_my_list),
        )
        .route(
            "/api/v1/teams/{team_id}/favourites/lists",
            axum::routing::post(favourites::create_team_list),
        )
        .route(
            "/api/v1/teams/{team_id}/favourites/lists/{id}",
            axum::routing::put(favourites::replace_team_list).delete(favourites::delete_team_list),
        )
        .route(
            "/api/v1/{entity}",
            get(list::list_records).post(mutations::create_record),
        )
        .route(
            "/api/v1/{entity}/upsert",
            axum::routing::post(upsert::upsert_record),
        )
        .route(
            "/api/v1/{entity}/validate",
            axum::routing::post(mutations::validate_record),
        )
        .route("/api/v1/{entity}/deleted", get(recycle_bin::list_deleted))
        .route(
            "/api/v1/admin/bin-settings",
            get(recycle_bin::list_bin_settings),
        )
        .route(
            "/api/v1/admin/bin-settings/{entity}",
            axum::routing::put(recycle_bin::put_bin_setting),
        )
        .route(
            "/api/v1/{entity}/delete-impact",
            axum::routing::post(recycle_bin::preview_delete),
        )
        .route(
            "/api/v1/{entity}/{id}/impact",
            axum::routing::post(recycle_bin::preview_impact),
        )
        .route(
            "/api/v1/bin/restore",
            axum::routing::post(recycle_bin::restore_selection),
        )
        .route(
            "/api/v1/bin/operations/{operation_id}/restore",
            axum::routing::post(recycle_bin::restore_operation),
        )
        .route("/api/v1/{entity}/new", get(new_record::new_record_defaults))
        .route(
            "/api/v1/{entity}/{id}",
            get(mutations::get_record)
                .patch(mutations::update_record)
                .delete(mutations::delete_record),
        )
        // S1-T6: a record addressed by its business key.
        .route(
            "/api/v1/{entity}/key/{keyspec}",
            get(key_address::get_by_key).patch(key_address::patch_by_key),
        )
        .route(
            "/api/v1/{entity}/{id}/restore",
            axum::routing::post(mutations::restore_record),
        )
        .route(
            "/api/v1/{entity}/{id}/children",
            get(clone::record_children),
        )
        .route(
            "/api/v1/{entity}/{id}/clone",
            axum::routing::post(clone::clone_record_route),
        )
        .route(
            "/api/v1/{entity}/{id}/clone/undo",
            axum::routing::post(clone::undo_clone_route),
        )
        .route(
            "/api/v1/{entity}/clone",
            axum::routing::post(clone::bulk_clone_route),
        )
        .route(
            "/api/v1/{entity}/{id}/hard-delete",
            axum::routing::delete(mutations::hard_delete_record),
        )
        .route(
            "/api/v1/{entity}/{id}/ancestors",
            get(hierarchy::list_ancestors),
        )
        .route(
            "/api/v1/{entity}/{id}/move-preview",
            get(hierarchy::move_preview),
        )
        .route(
            "/api/v1/{entity}/{id}/descendants",
            get(hierarchy::list_descendants),
        )
        .route(
            "/api/v1/{entity}/{id}/timeline",
            get(timeline::get_record_timeline),
        )
        .route(
            "/api/v1/{entity}/{id}/timeline/export",
            get(timeline::export_record_timeline),
        )
        .route(
            "/api/v1/{entity}/{id}/timeline/pins/{kind}/{source_id}",
            axum::routing::put(timeline_pins::pin_entry).delete(timeline_pins::unpin_entry),
        )
        .route("/api/v1/history/search", get(history::search_history_route))
        .route(
            "/api/v1/{entity}/{id}/history/restore",
            axum::routing::post(history::restore_history_route),
        )
        .route(
            "/api/v1/{entity}/{id}/history",
            get(history::get_record_history),
        )
        .route(
            "/api/v1/{entity}/{id}/restore-version",
            axum::routing::post(time_travel::restore_version_route),
        )
        .route(
            "/api/v1/admin/time-travel/{entity}",
            get(time_travel::get_time_travel).put(time_travel::put_time_travel),
        )
        .route(
            "/api/v1/{entity}/{id}/shares",
            get(record_shares::list_shares).post(record_shares::share_record),
        )
        .route(
            "/api/v1/{entity}/{id}/access/explain",
            get(access_explain::explain_access),
        )
        .route(
            "/api/v1/{entity}/{id}/rollups/{attribute}/explain",
            get(rollup_explain::explain_rollup),
        )
        .route(
            "/api/v1/{entity}/{id}/shares/{share_id}",
            axum::routing::delete(record_shares::unshare_record),
        )
        .route(
            "/api/v1/{entity}/{id}/merge",
            axum::routing::post(merge::merge_records),
        )
        .route(
            "/api/v1/{entity}/{id}/change-type",
            axum::routing::post(change_type::change_type),
        )
        .route(
            "/api/v1/{entity}/record-types",
            get(change_type::list_record_types),
        )
        .route("/api/v1/{entity}/{id}/timers", get(timers::record_timers))
        .route(
            "/api/v1/{entity}/{id}/merge/preview",
            axum::routing::post(merge::merge_preview_route),
        )
        .route(
            "/api/v1/{entity}/merges/{merge_id}/undo",
            axum::routing::post(merge::undo_merge_route),
        )
        .route(
            "/api/v1/{entity}/{id}/related/{relationship}",
            get(related::list_related)
                .post(related::link_related)
                .put(related::replace_related)
                .delete(related::unlink_related),
        )
}
