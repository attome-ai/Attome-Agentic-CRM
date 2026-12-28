//! SEC-3 — structural guard over every site that writes an entity attribute's
//! name into SQL, so the SEC-1 class of bug cannot recur silently.
//!
//! # The bug class
//!
//! Entity tables carry ten system columns (`attome_core::ALL_SYSTEM_COLS`:
//! `id`, `created_at`, `created_by`, `modified_at`, `modified_by`,
//! `organization_ref`, `is_active`, `row_version`, `owner_ref`,
//! `owner_type`). Every one is owned by the engine — spliced from the
//! authenticated caller's context, or supplied by a column default — and none
//! may ever be taken from a request body. `organization_ref` decides which
//! side of the RLS boundary a row sits on, `owner_ref`/`owner_type` are
//! ownership, `created_by`/`created_at` are audit provenance, `is_active` is the
//! soft-delete flag, `id` is the primary key.
//!
//! Nothing upstream stops a body from naming one. They can be — and on
//! `user_account` are — registered metadata attributes, so
//! `validate_body` (which only rejects names *absent* from metadata) passes
//! them, and `validate_field_write_grants` (which only gates `is_sensitive`
//! and `is_write_restricted` fields) passes them too. The only thing between a request body and one of
//! these columns is the exclusion applied where the SQL is built.
//!
//! # Why structural, and not only behavioural
//!
//! Behavioural coverage lives in
//! `attome-api/tests/reserved_column_entry_points.rs`, which drives each
//! mutation endpoint and asserts no system column moved. That proves the
//! endpoints that exist today are safe. It cannot fail for an endpoint that
//! does *not* exist yet — a new mutation path simply is not in it, and nothing
//! says it should be.
//!
//! This is the half that fails on arrival. The exclusion was originally on the
//! insert builder only; the update builder was written later, right next to
//! it, and never got one — nothing failed, because nothing was watching the
//! *shape* of the code. And when SEC-1 was fixed, a third site turned up by
//! hand in `upsert_record`'s `ON CONFLICT DO UPDATE` clause — in a file that
//! was already using the filtered builders, so any file-granularity check
//! would have missed it too. Hence the granularity here is (file, enclosing
//! function).
//!
//! # What it does
//!
//! Every `quote_ident(&<x>.logicalname)` under `crates/` — the one way an
//! attribute name becomes a SQL identifier — must be registered below with a
//! classification. A site in an unregistered function fails the test until
//! someone classifies it, which is the opt-in SEC-3 asks for.
//!
//! For `Classification::ExcludesSystemCols` the claim is *verified*, not
//! trusted: the enclosing function's own text must contain an exclusion
//! against `ALL_SYSTEM_COLS`. So the only way to register a new unfiltered
//! mutation builder is to label it `Projection` or `ServerConstructed` — a
//! deliberate written claim a reviewer can check, rather than an omission
//! nobody sees.
//!
//! # What it does not prove
//!
//! That the exclusion is applied to the *right* collection, or that the
//! statement is otherwise correct — only that the function performs one at
//! all. The behavioural file is what proves the values never land.
//!
//! Runs anywhere in milliseconds with no Postgres, Redis or S3, like
//! `route_authz.rs` next door and for the same reason: a guard that skips when
//! infrastructure is missing is a guard that skips in exactly the environment
//! where nobody notices.

#![recursion_limit = "512"]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test helpers: a failed setup step should panic with its message"
)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// How a site that emits an attribute name into SQL is allowed to exist.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Classification {
    /// Builds a write (INSERT column list / UPDATE SET clause) from a
    /// caller-supplied body, and filters the system columns out. The test
    /// checks the enclosing function really does contain the exclusion.
    ExcludesSystemCols,
    /// Builds a read projection or a predicate — naming a system column here
    /// discloses nothing the caller may not already read, and writes nothing.
    Projection,
    /// Builds a write, but from data this process constructed, never from a
    /// request body. The reason must say where that data comes from.
    ServerConstructed,
}

use Classification::{ExcludesSystemCols, Projection, ServerConstructed};

/// Every function under `crates/` that turns an attribute logicalname into a
/// SQL identifier, and why it is safe. Sorted by path.
///
/// To add an entry you must state which of the three shapes the site is. If it
/// builds a write from a request body, the only correct answer is
/// `ExcludesSystemCols`, and the test will hold you to it.
const ATTRIBUTE_SQL_SITES: &[(&str, &str, Classification, &str)] = &[
    (
        "crates/engine/attome-api/src/admin/refactor_child.rs",
        "continue_link_copy",
        ServerConstructed,
        "Y2 to-many-to-many: reads ids in batches and inserts join rows built by link_sql from the entity's own lookup metadata, never from a body.",
    ),
    (
        "crates/engine/attome-metadata/src/provision/derived_entity.rs",
        "view_sql",
        Projection,
        "A derived entity's live view: a SELECT of the anchor's columns under its predicate; writes nothing.",
    ),
    (
        "crates/engine/attome-metadata/src/provision/derived_entity.rs",
        "reconcile",
        Projection,
        "Reads which anchor records match the derived entity's condition: a predicate.",
    ),
    (
        "crates/engine/attome-metadata/src/provision/derived_entity.rs",
        "refresh",
        Projection,
        "Reads the anchor's ids in batches to refresh membership: a read.",
    ),
    (
        "crates/engine/attome-metadata/src/provision/derived_entity.rs",
        "preview",
        Projection,
        "Previews which records the condition would add or drop: predicates only.",
    ),
    (
        "crates/engine/attome-metadata/src/provision/derived_entity.rs",
        "explain",
        Projection,
        "Explains one record's membership: reads the predicate's parts on that record.",
    ),
    (
        "crates/engine/attome-metadata/src/provision/derived_entity.rs",
        "member_ids",
        Projection,
        "Lists the matching anchor ids: a predicate and a read.",
    ),
    (
        "crates/engine/attome-api/src/inbound_hooks.rs",
        "record_by_key",
        Projection,
        "Finds the record whose key field equals the hook's key: a WHERE predicate, a read.",
    ),
    (
        "crates/engine/attome-api/src/quality/incremental.rs",
        "score_records",
        Projection,
        "Reads the changed records as JSON to score them: a read.",
    ),
    (
        "crates/engine/attome-core/src/formula.rs",
        "generated_part",
        Projection,
        "A stored formula's generated-column expression reads its base columns; nothing is written from a body.",
    ),
    (
        "crates/engine/attome-core/src/sql_ident.rs",
        "select_columns_access",
        Projection,
        "The field-mask-aware SELECT/RETURNING projection builder: reads only.",
    ),
    (
        "crates/engine/attome-integration/src/warehouse_export.rs",
        "run",
        Projection,
        "Reads the changed records as JSON for the warehouse export: a read.",
    ),
    (
        "crates/engine/attome-metric/src/builder.rs",
        "filter_sql",
        Projection,
        "A metric filter's condition on one attribute: a WHERE predicate, a read.",
    ),
    (
        "crates/engine/attome-metric/src/builder.rs",
        "spec_sql",
        Projection,
        "The metric's aggregate SELECT over the entity's table: a read.",
    ),
    (
        "crates/engine/attome-records/src/entity_mutation.rs",
        "recompute_time_based_formulas",
        ServerConstructed,
        "A9-T3 sweep: SET of the stored time-based formula fields to values this process just computed from the row; the columns come from metadata and no request body is involved.",
    ),
    (
        "crates/engine/attome-records/src/query_spec/aggregate.rs",
        "compile",
        Projection,
        "The query spec's aggregate SELECT over the root table: a read.",
    ),
    (
        "crates/engine/attome-records/src/field_conditions.rs",
        "reveal_in_rows",
        Projection,
        "Q15-T3: one conditionally granted field's value for the listed rows that meet its condition: a read.",
    ),
    (
        "crates/engine/attome-records/src/query_spec/compile.rs",
        "resolve",
        Projection,
        "A LEFT JOIN through a lookup hop for a path: a read.",
    ),
    (
        "crates/engine/attome-records/src/query_spec/compile.rs",
        "polymorphic_field",
        Projection,
        "A LEFT JOIN through a polymorphic lookup and its entity-name column: a read.",
    ),
    (
        "crates/engine/attome-records/src/query_spec/compile.rs",
        "exists",
        Projection,
        "An EXISTS subquery over a child or link table: a read.",
    ),
    (
        "crates/engine/attome-records/src/query_spec/compile.rs",
        "compile",
        Projection,
        "The query spec's SELECT list over the root table: a read.",
    ),
    (
        "crates/engine/attome-records/src/query_spec/compile.rs",
        "compile_scope_rows",
        Projection,
        "SELECT of the ids a scope admits: a read.",
    ),
    (
        "crates/engine/attome-search/src/corpus/record_chunks.rs",
        "reindex_source",
        Projection,
        "Reads the record's indexable fields as text to rebuild its chunks: a read.",
    ),
    (
        "crates/engine/attome-search/src/corpus/timeline.rs",
        "read",
        Projection,
        "Reads the text fields of notes, emails and activities to index them under their record: a read.",
    ),
    (
        "crates/engine/attome-search/src/passages.rs",
        "live_text",
        Projection,
        "Reads the text fields of the results of a search to show the part that matched: a read.",
    ),
    (
        "crates/engine/attome-api/src/data_profile_admin.rs",
        "one_scan",
        Projection,
        "every profiled column, quoted and cast to text, in one read-only (optionally sampled) scan.",
    ),
    (
        "crates/engine/attome-api/src/quality_score.rs",
        "score_entity",
        Projection,
        "Names the table whose live records are counted and scored: a read.",
    ),
    (
        "crates/engine/attome-api/src/quality_score.rs",
        "score_completeness",
        Projection,
        "COUNT of NULLs in a required column: a read-only score.",
    ),
    (
        "crates/engine/attome-api/src/quality_score.rs",
        "close_settled",
        Projection,
        "Tests whether a required column is still NULL, to close its data quality issue: a read.",
    ),
    (
        "crates/engine/attome-core/src/crud.rs",
        "append_only_insert",
        ServerConstructed,
        "attome-audit's `audit_header` row, built from a json! template in \
         attome-audit/src/service.rs — the only caller. Never a request body.",
    ),
    (
        "crates/engine/attome-core/src/crud.rs",
        "append_only_insert_many",
        ServerConstructed,
        "attome-audit's `audit_detail` per-field rows: same json! template \
         and the same single caller as `insert` above.",
    ),
    (
        "crates/engine/attome-metadata/src/purge.rs",
        "scrub_record",
        ExcludesSystemCols,
        "P-data-protection-governance erasure. Filters ALL_SYSTEM_COLS \
         directly — the precedent this guard generalises: a full-row NULL \
         wipe reaching the system columns would destroy the provenance that \
         restore and on_target_delete still read.",
    ),
    (
        "crates/engine/attome-core/src/sql_ident.rs",
        "select_columns_where",
        Projection,
        "The filtered SELECT/RETURNING projection builder, a sibling of select_columns_filtered: reads only.",
    ),
    (
        "crates/engine/attome-core/src/sql_ident.rs",
        "select_columns_filtered",
        Projection,
        "The shared SELECT/RETURNING projection builder — reads only.",
    ),
    (
        "crates/engine/attome-sales/src/dialer/claim.rs",
        "facts_for",
        Projection,
        "Reads the member's phone and do-not-call flag for the claim checks: a read.",
    ),
    (
        "crates/engine/attome-sales/src/scoring_run.rs",
        "score_one",
        Projection,
        "Reads one record as JSON to score it: a read; the score goes to points_score.",
    ),
    (
        "crates/engine/attome-sales/src/scoring_run.rs",
        "run",
        Projection,
        "Reads each record of the model's entity as JSON to score it: a read; scores go to points_score.",
    ),
    (
        "crates/engine/attome-search/src/corpus/mod.rs",
        "project_record_in",
        Projection,
        "SELECT list of indexable attributes for the search corpus.",
    ),
    (
        "crates/engine/attome-search/src/fallback.rs",
        "fallback_search",
        Projection,
        "AB5-T5: SELECT and ILIKE predicate on the entity's title attribute: a read.",
    ),
    (
        "crates/engine/attome-records/src/query_exec.rs",
        "entity_list_sql",
        Projection,
        "S1-T2: the keyset list's SELECT list and sort column: a read.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/hierarchy.rs",
        "list_ancestors",
        Projection,
        "Recursive CTE over the hierarchy field; a read-only structural walk.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/hierarchy.rs",
        "list_descendants",
        Projection,
        "Recursive CTE over the hierarchy field; a read-only structural walk.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/hierarchy.rs",
        "move_preview",
        Projection,
        "Recursive CTEs over the hierarchy field to preview a move; reads only.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/key_address.rs",
        "resolve_key",
        Projection,
        "S1-T2: a WHERE predicate on the attributes of a declared unique key to find the record a key address names; reads only. The PATCH by key writes through update_one.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/merge.rs",
        "do_merge_core_with_version",
        Projection,
        "A29-T3: reads the merged record's external-id values (SELECT) to keep them as links; the merge's own writes go through update_one and delete_one.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/upsert.rs",
        "resolve_lookups_by_external_id",
        Projection,
        "A29-T2: a WHERE predicate on the target's external-id attribute to find the record a lookup names; reads only.",
    ),
    (
        "crates/engine/attome-records/src/entity_crud/upsert.rs",
        "upsert_record_inner",
        Projection,
        "Quotes the `match` key's columns for the conflict predicate and the unique index. The create and update branches write through create_one/update_one, i.e. build_insert_binds/build_update_binds below, which carry the system-column exclusion; no SET clause is built here.",
    ),
    (
        "crates/engine/attome-records/src/import_validate.rs",
        "resolve_lookup_batch",
        Projection,
        "A23-T4: a SELECT and `= ANY` predicate on the lookup target's name, code or key attribute (from the import mapping, checked against the target's metadata); reads only.",
    ),
    (
        "crates/engine/attome-records/src/import_validate.rs",
        "match_existing",
        Projection,
        "A23-T4: a JOIN predicate on the job's match_columns (checked against the entity's metadata) to find the records an import row matches; reads only.",
    ),
    (
        "crates/engine/attome-records/src/access_plan.rs",
        "projection",
        Projection,
        "SELECT list of the columns the caller may read, built from the access plan.",
    ),
    (
        "crates/engine/attome-records/src/entity_mutation.rs",
        "build_insert_binds",
        ExcludesSystemCols,
        "The shared INSERT column-list builder, reached by create, upsert, \
         bulk and staged import.",
    ),
    (
        "crates/engine/attome-records/src/entity_mutation.rs",
        "build_update_binds",
        ExcludesSystemCols,
        "The shared UPDATE SET-clause builder — SEC-1 itself. Reached by the \
         interactive update path, bulk, staged import and merge alike.",
    ),
    (
        "crates/engine/attome-records/src/entity_mutation.rs",
        "guard_hierarchy_cycles",
        Projection,
        "Reads the hierarchy field to walk for a cycle before a write; the \
         write itself is build_update_binds' job.",
    ),
];

/// Spellings that count as excluding the system columns. Both resolve to
/// `attome_core::ALL_SYSTEM_COLS`; the predicate is the preferred form and
/// `purge` predates it.
const EXCLUSION_SPELLINGS: &[&str] = &["is_system_managed_column", "ALL_SYSTEM_COLS"];

/// The marker whose appearance ends the scanned region of a file. Unit tests
/// legitimately build the same SQL shapes in order to assert on them
/// (`purge.rs`'s own `set_clauses_never_touch_a_system_column` is one) and are
/// not part of the running surface. Every `#[cfg(test)]` module in this
/// workspace is the last item in its file, so truncating there is exact rather
/// than heuristic.
const TEST_MODULE_MARKER: &str = "#[cfg(test)]";

fn workspace_root() -> PathBuf {
    // CARGO_MANIFEST_DIR is crates/server; the workspace root is two up.
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("workspace root is three levels above crates/apps/attome")
        .to_path_buf()
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("read_dir {dir:?}: {e}"));
    for entry in entries {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            // `target/` is build output. `tests/` holds this file itself and
            // fixtures that deliberately model shapes the guard rejects.
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
            if matches!(
                name.as_deref(),
                Some("target") | Some("tests") | Some("benches")
            ) {
                continue;
            }
            walk(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// One discovered site: repo-relative path, enclosing function, 1-based line.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Site {
    file: String,
    function: String,
    line: usize,
}

/// Finds `quote_ident(&<x>.logicalname)` and attributes it to the nearest
/// preceding `fn` header.
///
/// A line-oriented scan, not a parse: this workspace writes one `fn` header
/// per line and never nests a function inside another, so "nearest preceding
/// `fn`" is the enclosing function. A closure inside a function is still
/// attributed to that function, which is what we want — all three `upsert`
/// sites sit inside `.map(...)` closures.
fn scan(source: &str) -> Vec<(String, usize)> {
    let mut out = Vec::new();
    let mut current = "<module>".to_owned();
    for (idx, line) in source.lines().enumerate() {
        if line.trim_start().starts_with(TEST_MODULE_MARKER) {
            break;
        }
        if let Some(name) = fn_name(line) {
            current = name;
        }
        if emits_attribute_ident(line) {
            out.push((current.clone(), idx + 1));
        }
    }
    out
}

/// `[pub[(..)]] [async] fn <name>` at the start of a line (modulo indent).
fn fn_name(line: &str) -> Option<String> {
    let mut rest = line.trim_start();
    loop {
        let before = rest;
        for prefix in [
            "pub(crate) ",
            "pub(super) ",
            "pub(self) ",
            "pub ",
            "async ",
            "const ",
            "unsafe ",
        ] {
            if let Some(stripped) = rest.strip_prefix(prefix) {
                rest = stripped;
            }
        }
        if rest == before {
            break;
        }
    }
    let rest = rest.strip_prefix("fn ")?;
    let name: String = rest
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    (!name.is_empty()).then_some(name)
}

/// `quote_ident(&<ident>.logicalname)`, tolerating whitespace. Deliberately
/// narrow: `quote_ident(&entity_logicalname)` and friends name a *table*, not
/// an attribute, and are not this guard's concern.
fn emits_attribute_ident(line: &str) -> bool {
    let Some(at) = line.find("quote_ident(") else {
        return false;
    };
    let after = line[at + "quote_ident(".len()..].trim_start();
    let Some(after) = after.strip_prefix('&') else {
        return false;
    };
    let after = after.trim_start();
    let ident: String = after
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    !ident.is_empty()
        && after[ident.len()..]
            .trim_start()
            .starts_with(".logicalname")
}

/// Executable text of `function` within `source`, from its `fn` header to the
/// next one — enough to look for the exclusion call.
///
/// Comment lines are dropped, and that is the point rather than tidiness. The
/// functions this checks all *discuss* the exclusion in prose, so leaving
/// comments in would let a `see is_system_managed_column` line that outlived
/// the call it refers to keep the guard green after the filter itself was
/// gone — the exact rot this test exists to catch. The claim has to be backed
/// by code.
fn function_text(source: &str, function: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for line in source.lines() {
        if line.trim_start().starts_with(TEST_MODULE_MARKER) {
            break;
        }
        match fn_name(line) {
            Some(name) if name == function => inside = true,
            Some(_) if inside => break,
            _ => {}
        }
        if inside && !line.trim_start().starts_with("//") {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

fn discover() -> Vec<Site> {
    let root = workspace_root();
    let mut files = Vec::new();
    walk(&root.join("crates"), &mut files);
    files.sort();

    let mut sites = Vec::new();
    for path in files {
        let source = std::fs::read_to_string(&path).expect("read source");
        let rel = path
            .strip_prefix(&root)
            .expect("path under workspace root")
            .to_string_lossy()
            .replace('\\', "/");
        for (function, line) in scan(&source) {
            sites.push(Site {
                file: rel.clone(),
                function,
                line,
            });
        }
    }
    sites
}

#[test]
fn every_attribute_sql_site_is_classified() {
    let sites = discover();
    assert!(
        !sites.is_empty(),
        "found no `quote_ident(&x.logicalname)` sites at all — the scanner is \
         broken, or the workspace layout moved. A guard that finds nothing \
         passes for the wrong reason."
    );

    let registered: BTreeSet<(&str, &str)> = ATTRIBUTE_SQL_SITES
        .iter()
        .map(|(file, function, _, _)| (*file, *function))
        .collect();

    let unregistered: Vec<String> = sites
        .iter()
        .filter(|s| !registered.contains(&(s.file.as_str(), s.function.as_str())))
        .map(|s| format!("  {}:{} in `{}`", s.file, s.line, s.function))
        .collect();

    assert!(
        unregistered.is_empty(),
        "these functions write an entity attribute name into SQL but are not \
         classified in ATTRIBUTE_SQL_SITES:\n{}\n\nAdd each one. If it builds \
         an INSERT column list or an UPDATE SET clause from a request body it \
         must filter `attome_core::ALL_SYSTEM_COLS` (use \
         `entity_mutation::is_system_managed_column`) and be classified \
         ExcludesSystemCols — otherwise a caller can set organization_ref, \
         owner_ref/owner_type, created_by/created_at, is_active, row_version or \
         id straight from the body. See SEC-1.",
        unregistered.join("\n")
    );
}

#[test]
fn no_registry_entry_is_stale() {
    let sites = discover();
    let found: BTreeSet<(String, String)> = sites
        .iter()
        .map(|s| (s.file.clone(), s.function.clone()))
        .collect();

    let stale: Vec<String> = ATTRIBUTE_SQL_SITES
        .iter()
        .filter(|(file, function, _, _)| {
            !found.contains(&((*file).to_owned(), (*function).to_owned()))
        })
        .map(|(file, function, _, _)| format!("  {file} in `{function}`"))
        .collect();

    assert!(
        stale.is_empty(),
        "these ATTRIBUTE_SQL_SITES entries no longer match any site — the \
         function was renamed, moved or deleted. Remove or update them, so the \
         registry keeps describing the code instead of drifting into \
         decoration:\n{}",
        stale.join("\n")
    );
}

#[test]
fn every_excludes_system_cols_claim_is_backed_by_the_code() {
    let root = workspace_root();
    let mut unproven = Vec::new();

    for (file, function, classification, _) in ATTRIBUTE_SQL_SITES {
        if *classification != ExcludesSystemCols {
            continue;
        }
        let source =
            std::fs::read_to_string(root.join(file)).unwrap_or_else(|e| panic!("read {file}: {e}"));
        let body = function_text(&source, function);
        assert!(
            !body.is_empty(),
            "{file}: could not locate `fn {function}` to verify its claim"
        );
        if !EXCLUSION_SPELLINGS.iter().any(|s| body.contains(s)) {
            unproven.push(format!("  {file} in `{function}`"));
        }
    }

    assert!(
        unproven.is_empty(),
        "these sites are registered ExcludesSystemCols but their function \
         contains no exclusion against ALL_SYSTEM_COLS (expected one of \
         {EXCLUSION_SPELLINGS:?}). Either the filter was removed — which \
         reopens SEC-1 on that path — or the classification is wrong:\n{}",
        unproven.join("\n")
    );
}

/// The registry is a security control, so it has to read as one.
#[test]
fn every_registry_entry_states_a_reason() {
    for (file, function, _, reason) in ATTRIBUTE_SQL_SITES {
        assert!(
            reason.len() >= 20,
            "{file} in `{function}`: the reason must say why this site is \
             safe, in enough words for a reviewer to disagree with it"
        );
    }
}

/// The scanner is the load-bearing part of this guard: if it stops matching,
/// every test above passes while checking nothing. These pin its behaviour
/// against the exact spellings the workspace uses today.
mod scanner {
    use super::{emits_attribute_ident, function_text, scan};

    #[test]
    fn matches_the_spellings_in_use() {
        assert!(emits_attribute_ident(
            "cols.push(quote_ident(&attr.logicalname));"
        ));
        assert!(emits_attribute_ident(
            "    let col = quote_ident(&a.logicalname);"
        ));
        assert!(emits_attribute_ident(
            ".map(|a| format!(\"{} = NULL\", quote_ident(&a.logicalname)))"
        ));
        assert!(emits_attribute_ident(
            "            quote_ident( & attr.logicalname ),"
        ));
    }

    #[test]
    fn ignores_table_identifiers_and_unrelated_calls() {
        assert!(!emits_attribute_ident(
            "let table = quote_ident(entity_logicalname);"
        ));
        assert!(!emits_attribute_ident(
            "let target_table = quote_ident(&target_logicalname);"
        ));
        assert!(!emits_attribute_ident(
            "let x = something(&attr.logicalname);"
        ));
    }

    #[test]
    fn attributes_a_site_to_its_enclosing_function() {
        let src = "pub fn alpha() {\n    let a = 1;\n}\n\npub(crate) fn beta(x: u8) -> u8 {\n    cols.push(quote_ident(&attr.logicalname));\n    x\n}\n";
        assert_eq!(scan(src), vec![("beta".to_owned(), 6)]);
    }

    #[test]
    fn stops_at_the_test_module() {
        let src = "pub fn alpha() {\n    let a = 1;\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn helper() {\n        cols.push(quote_ident(&attr.logicalname));\n    }\n}\n";
        assert!(scan(src).is_empty());
    }

    #[test]
    fn function_text_stops_at_the_next_function() {
        let src = "fn alpha() {\n    is_system_managed_column(\"x\");\n}\n\nfn beta() {\n    let y = 1;\n}\n";
        assert!(function_text(src, "alpha").contains("is_system_managed_column"));
        assert!(!function_text(src, "beta").contains("is_system_managed_column"));
    }

    /// A comment that outlived the call it describes must not keep an
    /// ExcludesSystemCols claim green.
    #[test]
    fn function_text_ignores_comments() {
        let src = "fn alpha() {
    // see is_system_managed_column for why
    let y = 1;
}
";
        assert!(!function_text(src, "alpha").contains("is_system_managed_column"));
    }
}
