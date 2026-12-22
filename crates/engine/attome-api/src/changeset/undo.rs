//! Undoing an applied changeset.
//!
//! While a phase is applied the server keeps what it replaced
//! (`changeset_undo`): each configuration object as it was before and after,
//! and each reference record as it was before. Replaced field values go to the
//! recovery archive. An undo turns that into a changeset of its own, so going
//! back has the same plan, checks, approval, ledger and worker as going
//! forward, and can itself be undone.
//!
//! | route | does |
//! |---|---|
//! | `POST /api/v1/admin/metadata/changesets/undo` | plan the undo of one changeset |
//! | `GET  /api/v1/admin/metadata/changesets/undo/{changeset_id}` | what an undo of it left in place |
//!
//! Only what the changeset changed goes back, member by member: a change made
//! to the same object since stays. Where the same member was changed since,
//! the undo is refused and names it; `keep_later_changes` leaves those as they
//! are. A new entity or field that holds records or values is named too, and
//! removed only with `hide_data` (the data stays in the database: a removal
//! here never drops a column).

use std::collections::{BTreeMap, BTreeSet};

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::changeset::{Layer, Op};
use attome_core::{EngineState, quote_ident};
use attome_db::DbPool;
use attome_metadata::provision::field_change::Conversion;
use attome_security::MetadataRollout;
use attome_server::authz::{Admin, Authorized, Privilege};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use utoipa::ToSchema;
use uuid::Uuid;

use super::from_state::{KeptObject, PROMOTION_SCOPE, difference};
use super::ledger::{ApplySource, LedgerRow};
use super::plan::{self, ChangesetPlan, DocOp, Document, PlanContext};
use super::promotion::seal_and_plan;
use crate::bundle::export_bundle;
use crate::bundle::model::Bundle;

/// Object key (`["entities","account"]`) to its definition.
type Objects = BTreeMap<String, Value>;

/// The sections of a configuration and the members that name an object in
/// each. Fields are objects of their own, under `fields`.
pub const SECTIONS: &[(&str, &[&str])] = &[
    ("entities", &["logicalname"]),
    ("queries", &["entity", "name"]),
    ("views", &["entity", "name"]),
    ("calendars", &["name"]),
    ("sidebar", &["path"]),
    ("roles", &["name"]),
    ("privileges", &["key"]),
    ("field_security_profiles", &["name"]),
    ("permission_sets", &["name"]),
    ("state_models", &["entity_logicalname", "name"]),
    ("labels", &["object_kind", "object_ref", "locale"]),
    ("relationships", &["name"]),
    ("apps", &["name"]),
    ("rules", &["entity_logicalname", "name"]),
    ("model_objects", &["kind", "app", "name"]),
    ("workflows", &["logicalname"]),
    ("case_defs", &["name"]),
    ("data_domains", &["name"]),
    ("entity_settings", &["entity"]),
    ("role_bulk_fields", &["role"]),
];

/// The section of one entity's field.
const FIELDS: &str = "fields";

fn key_of(section: &str, parts: &[Value]) -> String {
    let mut key = vec![json!(section)];
    key.extend_from_slice(parts);
    Value::Array(key).to_string()
}

fn field_key(entity: &str, field: &str) -> String {
    key_of(FIELDS, &[json!(entity), json!(field)])
}

/// A configuration as its objects. Pure.
fn objects(bundle: &Bundle) -> Result<Objects, AppError> {
    let value = serde_json::to_value(bundle).map_err(AppError::internal)?;
    let mut out = Objects::new();
    for (section, key) in SECTIONS {
        for item in value[*section].as_array().into_iter().flatten() {
            let mut item = item.clone();
            if *section == "entities"
                && let Some(Value::Array(fields)) =
                    item.as_object_mut().and_then(|e| e.remove("attributes"))
            {
                for field in fields {
                    let key = key_of(
                        FIELDS,
                        &[item["logicalname"].clone(), field["logicalname"].clone()],
                    );
                    out.insert(key, field);
                }
            }
            let parts: Vec<Value> = key.iter().map(|k| item[*k].clone()).collect();
            out.insert(key_of(section, &parts), item);
        }
    }
    Ok(out)
}

/// `objects` as a configuration that needs what `base` needs. A field of an
/// entity that is not there is left out. Pure.
fn configuration(base: &Bundle, objects: Objects) -> Result<Bundle, AppError> {
    let mut sections: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    let mut fields: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for (key, item) in objects {
        let key: Vec<Value> = serde_json::from_str(&key).map_err(AppError::internal)?;
        let section = key.first().and_then(Value::as_str).unwrap_or_default();
        if section == FIELDS {
            let entity = key.get(1).and_then(Value::as_str).unwrap_or_default();
            fields.entry(entity.to_owned()).or_default().push(item);
        } else {
            sections.entry(section.to_owned()).or_default().push(item);
        }
    }
    for entity in sections.get_mut("entities").into_iter().flatten() {
        let name = entity["logicalname"].as_str().unwrap_or_default();
        let own = fields.remove(name).unwrap_or_default();
        entity["attributes"] = Value::Array(own);
    }
    let mut document = json!({ "format": base.format, "requires": base.requires });
    for (section, items) in sections {
        document[section] = Value::Array(items);
    }
    let mut bundle: Bundle = serde_json::from_value(document).map_err(AppError::internal)?;
    bundle.normalize();
    Ok(bundle)
}

/// The objects that differ between `before` and `after`, each side null where
/// the object is not there. Pure.
fn changed_objects(before: &Objects, after: &Objects) -> (Map<String, Value>, Map<String, Value>) {
    let keys: BTreeSet<&String> = before.keys().chain(after.keys()).collect();
    let mut old = Map::new();
    let mut new = Map::new();
    for key in keys {
        let (was, is) = (before.get(key), after.get(key));
        if was != is {
            old.insert(key.clone(), was.cloned().unwrap_or(Value::Null));
            new.insert(key.clone(), is.cloned().unwrap_or(Value::Null));
        }
    }
    (old, new)
}

// ── Keeping ─────────────────────────────────────────────────────────────────

/// A transaction for one write of the whole configuration: one row of several
/// megabytes, which the request-sized `statement_timeout` of the database
/// roles does not allow for on a slow disk.
async fn snapshot_tx(state: &EngineState) -> Result<attome_db::Tx<'_>, AppError> {
    attome_db::tx::begin_class(
        &state.base.db,
        attome_db::tx::StatementClass::Admin,
        &state.base.config,
    )
    .await
}

/// Keeps the configuration as it is before apply `apply_id` writes anything.
/// The first call wins: a resumed apply keeps what stood before all of it.
pub(super) async fn remember(
    state: &EngineState,
    apply_id: Uuid,
    live: &Bundle,
) -> Result<(), AppError> {
    let before = serde_json::to_value(objects(live)?).map_err(AppError::internal)?;
    let mut tx = snapshot_tx(state).await?;
    sqlx::query(
        "INSERT INTO changeset_undo (apply_id, before) VALUES ($1, $2) \
         ON CONFLICT (apply_id) DO NOTHING",
    )
    .bind(apply_id)
    .bind(before)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_db::tx::commit(tx).await?;
    reopen(state, apply_id, live).await
}

/// Keeps a reference record as it is before operation `seq` writes it; null
/// when the operation creates it.
pub(crate) async fn remember_record(
    db: &DbPool,
    (changeset, seq): (Uuid, i32),
    entity: &str,
    key: &Map<String, Value>,
    before: Option<Map<String, Value>>,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE changeset_undo SET records = records || jsonb_build_array($2::jsonb), \
                updated_at = now() \
          WHERE apply_id = (SELECT id FROM changeset_apply \
                             WHERE changeset_id = $1 AND phase = 'expand') \
            AND NOT records @> \
                jsonb_build_array(jsonb_build_object('seq', $3::int))",
    )
    .bind(changeset)
    .bind(json!({ "seq": seq, "entity": entity, "key": key, "before": before }))
    .bind(seq)
    .execute(db)
    .await
    .map_err(AppError::internal)?;
    Ok(())
}

/// Reduces what apply `apply_id` kept to the objects it changed.
pub(super) async fn settle(
    state: &EngineState,
    apply_id: Uuid,
    live: &Bundle,
) -> Result<(), AppError> {
    let before: Option<Value> = sqlx::query_scalar(
        "SELECT before FROM changeset_undo WHERE apply_id = $1 AND after IS NULL",
    )
    .bind(apply_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let Some(before) = before else {
        return Ok(());
    };
    let before: Objects = serde_json::from_value(before).map_err(AppError::internal)?;
    let (before, after) = changed_objects(&before, &objects(live)?);
    let mut tx = snapshot_tx(state).await?;
    sqlx::query(
        "UPDATE changeset_undo SET before = $2, after = $3, updated_at = now() \
          WHERE apply_id = $1",
    )
    .bind(apply_id)
    .bind(Value::Object(before))
    .bind(Value::Object(after))
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    attome_db::tx::commit(tx).await?;
    Ok(())
}

/// Lets a failed apply that is started again keep the state it began with.
async fn reopen(state: &EngineState, apply_id: Uuid, live: &Bundle) -> Result<(), AppError> {
    // What it changed so far, put back over the live configuration.
    let row: Option<(Value, Option<Value>)> =
        sqlx::query_as("SELECT before, after FROM changeset_undo WHERE apply_id = $1")
            .bind(apply_id)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    let Some((before, Some(_))) = row else {
        return Ok(());
    };
    let mut whole = objects(live)?;
    put_back(&mut whole, before);
    let mut tx = snapshot_tx(state).await?;
    sqlx::query("UPDATE changeset_undo SET before = $2, after = NULL WHERE apply_id = $1")
        .bind(apply_id)
        .bind(serde_json::to_value(whole).map_err(AppError::internal)?)
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    attome_db::tx::commit(tx).await?;
    Ok(())
}

fn put_back(whole: &mut Objects, before: Value) {
    let Value::Object(before) = before else {
        return;
    };
    for (key, value) in before {
        if value.is_null() {
            whole.remove(&key);
        } else {
            whole.insert(key, value);
        }
    }
}

/// After the last phase of an undo applied: marks what it undid, and gives a
/// package its earlier version back.
pub(super) async fn finished(db: &DbPool, row: &LedgerRow) -> Result<(), AppError> {
    let Some(undone) = undoes(&row.document) else {
        return Ok(());
    };
    let open: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM changeset_apply \
           WHERE changeset_id = $1 AND status <> 'succeeded')",
    )
    .bind(row.changeset_id)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    if open {
        return Ok(());
    }
    let mut tx = attome_db::tx::begin(db).await?;
    sqlx::query(
        "UPDATE changeset_undo SET undone_by = $2, updated_at = now() \
          WHERE apply_id IN (SELECT id FROM changeset_apply WHERE changeset_id = $1)",
    )
    .bind(undone)
    .bind(row.changeset_id)
    .execute(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    // Undoing an undo: what that one undid stands again.
    let standing: Option<Uuid> = sqlx::query_scalar(
        "WITH freed AS (UPDATE changeset_undo SET undone_by = NULL, updated_at = now() \
                         WHERE undone_by = $1 RETURNING apply_id) \
         SELECT a.changeset_id FROM changeset_apply a JOIN freed f ON f.apply_id = a.id LIMIT 1",
    )
    .bind(undone)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    if let Some(standing) = standing {
        crate::bundle::package::install_standing(&mut tx, standing).await?;
    }
    crate::bundle::package::install_undone(&mut tx, undone).await?;
    attome_db::tx::commit(tx).await
}

/// The name an undo's changeset carries, so its apply knows what it undoes.
const NAME_PREFIX: &str = "undo-";

fn undoes(document: &Value) -> Option<Uuid> {
    document
        .get("name")?
        .as_str()?
        .strip_prefix(NAME_PREFIX)?
        .parse()
        .ok()
}

// ── Planning ────────────────────────────────────────────────────────────────

/// `POST …/changesets/undo`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct UndoBody {
    /// The changeset to undo (`changeset_id` of its ledger rows).
    pub changeset_id: Uuid,
    /// Leave what was changed again since as it is now, instead of refusing.
    #[serde(default)]
    pub keep_later_changes: bool,
    /// Remove new entities and fields although they hold records or values.
    /// The data stays in the database and comes back with them.
    #[serde(default)]
    pub hide_data: bool,
    /// Only show the plan.
    #[serde(default)]
    pub dry_run: bool,
}

/// An undo planned as a changeset.
#[derive(Debug, Serialize, ToSchema)]
pub struct UndoPlan {
    /// The changeset it undoes, `layer/scope/seq-name`.
    pub undoes: String,
    /// The generated document; null when nothing of the changeset is left to
    /// undo, or while something refuses it.
    #[schema(value_type = Option<Object>)]
    pub changeset: Option<Value>,
    pub plan: Option<ChangesetPlan>,
    /// What was changed again since: `object: member`.
    pub changed_since: Vec<String>,
    /// New entities and fields that hold data an undo would hide.
    pub holds_data: Vec<String>,
    /// What an undo leaves in place, and why.
    pub stays: Vec<String>,
    pub kept: Vec<KeptObject>,
    /// Nothing refuses the undo.
    pub applicable: bool,
}

/// Why an undo leaves the effect of `op` in place, wholly or partly; `None`
/// when it takes all of it back. Shown in every plan, before anything is
/// applied.
pub(super) fn stays(op: &DocOp, keeps_values: bool) -> Option<&'static str> {
    match op.op {
        Op::EnsurePrivilege => Some("a new privilege stays, granted to nobody"),
        Op::UpsertTheme | Op::PublishTheme | Op::RetireTheme => {
            Some("the earlier theme is not put back; publish it again")
        }
        Op::SetEntityDefaultShare | Op::RemoveEntityDefaultShare => {
            Some("the earlier default share is not put back")
        }
        Op::DataStep if op.arg("kind").and_then(Value::as_str) == Some("split") => {
            Some("the values the split wrote stay")
        }
        Op::DataStep if op.arg("kind").and_then(Value::as_str) == Some("restore") => None,
        Op::DataStep | Op::DeleteField | Op::ChangeFieldType if !keeps_values => Some(
            "replaced values are not kept: metadata.recovery_archive_key_encryption_key is not set",
        ),
        Op::ChangeFieldType
            if op.arg("field_type").and_then(Value::as_str) == Some("rich_text") =>
        {
            Some("no conversion goes back from rich text")
        }
        Op::UpsertRecord => Some("a record it adds stays; one it changes goes back"),
        _ => None,
    }
}

#[derive(sqlx::FromRow)]
struct AppliedRow {
    changeset_ref: String,
    layer: String,
    scope: String,
    status: String,
    document: Value,
    before: Option<Value>,
    after: Option<Value>,
    records: Option<Value>,
    undone_by: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
struct KeptRecord {
    seq: i32,
    entity: String,
    key: Map<String, Value>,
    before: Option<Map<String, Value>>,
}

/// What undoing takes, before it is planned.
#[derive(Default)]
struct Undoing {
    changed_since: Vec<String>,
    stays: Vec<String>,
}

/// Turns the members of each changed object back to `before` in `now`, where
/// they still are as `after` left them. Pure.
fn turn_back(
    now: &mut Objects,
    before: &Map<String, Value>,
    after: &Map<String, Value>,
) -> Vec<String> {
    let mut changed_since = Vec::new();
    for (key, was) in before {
        let set = after.get(key).unwrap_or(&Value::Null);
        let is = now.get(key).cloned().unwrap_or(Value::Null);
        if is == *was {
            continue;
        }
        if is == *set {
            if was.is_null() {
                now.remove(key);
            } else {
                now.insert(key.clone(), was.clone());
            }
            continue;
        }
        let (Some(was), Some(set), Value::Object(mut is)) = (was.as_object(), set.as_object(), is)
        else {
            // Added, removed or replaced as a whole since.
            changed_since.push(key.clone());
            continue;
        };
        let members: BTreeSet<&String> = was.keys().chain(set.keys()).collect();
        for member in members {
            let (old, new) = (was.get(member), set.get(member));
            if old == new || is.get(member) == old {
                continue;
            }
            if is.get(member) == new {
                match old {
                    Some(old) => is.insert(member.clone(), old.clone()),
                    None => is.remove(member),
                };
            } else {
                changed_since.push(format!("{key}: {member}"));
            }
        }
        now.insert(key.clone(), Value::Object(is));
    }
    changed_since
}

fn operation(op: Op, target: Value, args: Value) -> Value {
    json!({ "op": op.as_str(), "phase": op.phase().as_str(), "target": target, "args": args })
}

/// The operations that take `doc`'s renames and type changes back, last one
/// first, and their effect on `now` and `after`, so the comparison that
/// follows does not see a renamed field as one removed and one added.
fn structural(
    doc: &Document,
    now: &mut Objects,
    before: &Map<String, Value>,
    after: &mut Map<String, Value>,
    out: &mut Undoing,
) -> Vec<Value> {
    let mut operations = Vec::new();
    let mut ops: Vec<&DocOp> = doc.operations.iter().collect();
    ops.sort_by_key(|op| std::cmp::Reverse(op.seq));
    for op in ops {
        let (entity, field) = match op.op {
            Op::RenameField | Op::ChangeFieldType => (op.t("entity"), op.t("field")),
            _ => continue,
        };
        let key = field_key(entity, field);
        if op.op == Op::RenameField {
            let Some(new) = op.arg("new_name").and_then(Value::as_str) else {
                continue;
            };
            let renamed = field_key(entity, new);
            // Renamed or removed again since: there is nothing to take back.
            let Some(mut live) = now.remove(&renamed) else {
                out.changed_since.push(renamed);
                continue;
            };
            operations.push(operation(
                Op::RenameField,
                json!({ "entity": entity, "field": new }),
                json!({ "new_name": field }),
            ));
            live["logicalname"] = json!(field);
            now.insert(key.clone(), live);
            if let Some(mut set) = after.remove(&renamed) {
                if !set.is_null() {
                    set["logicalname"] = json!(field);
                }
                after.insert(key, set);
            }
        } else {
            let was = before.get(&key).cloned().unwrap_or(Value::Null);
            let (Some(to), Some(live)) = (
                op.arg("field_type").and_then(Value::as_str),
                now.get_mut(&key),
            ) else {
                continue;
            };
            // A field of the same changeset goes as a whole.
            if was.is_null() {
                continue;
            }
            if live["field_type"] != json!(to) {
                out.changed_since.push(format!("{key}: field_type"));
                continue;
            }
            let mut forward: Conversion = op
                .arg("conversion")
                .cloned()
                .and_then(|c| serde_json::from_value(c).ok())
                .unwrap_or_default();
            forward.to_type = to.to_owned();
            if forward.from_type.is_empty() {
                forward.from_type = was["field_type"].as_str().unwrap_or_default().to_owned();
            }
            let options = was.get("options").filter(|o| !o.is_null());
            let Some(back) = forward.reverse(options) else {
                out.stays.push(format!(
                    "{entity}.{field}: no conversion goes back from {to}"
                ));
                // The type stays, so the comparison leaves it alone.
                if let Some(set) = after.get_mut(&key) {
                    set["field_type"] = was["field_type"].clone();
                }
                continue;
            };
            let to_type = back.to_type.clone();
            let conversion = serde_json::to_value(&back)
                .map(|mut c| {
                    if let Some(c) = c.as_object_mut() {
                        c.retain(|k, v| !v.is_null() && k != "to_type");
                    }
                    c
                })
                .unwrap_or(Value::Null);
            operations.push(operation(
                Op::ChangeFieldType,
                json!({ "entity": entity, "field": field }),
                json!({ "field_type": to_type, "conversion": conversion }),
            ));
            // What the conversion leaves: the target's choices, no length.
            let options = back.target_options().unwrap_or(live["options"].clone());
            for side in [Some(live), after.get_mut(&key)].into_iter().flatten() {
                if side.is_null() {
                    continue;
                }
                side["field_type"] = json!(to_type);
                side["options"] = options.clone();
                if !matches!(to_type.as_str(), "text" | "rich_text") {
                    side["max_length"] = Value::Null;
                }
            }
        }
    }
    operations
}

/// The new entities and fields `from` has and `to` has not, that hold data.
async fn holding_data(db: &DbPool, from: &Objects, to: &Objects) -> Result<Vec<String>, AppError> {
    let mut found = Vec::new();
    for key in from.keys().filter(|key| !to.contains_key(*key)) {
        let parts: Vec<Value> = serde_json::from_str(key).map_err(AppError::internal)?;
        let text = |i: usize| parts.get(i).and_then(Value::as_str).unwrap_or_default();
        let (sql, name) = match text(0) {
            "entities" => (
                format!("SELECT EXISTS (SELECT 1 FROM {})", quote_ident(text(1))),
                text(1).to_owned(),
            ),
            FIELDS if to.contains_key(&key_of("entities", &[parts[1].clone()])) => (
                format!(
                    "SELECT EXISTS (SELECT 1 FROM {} WHERE {} IS NOT NULL)",
                    quote_ident(text(1)),
                    quote_ident(text(2))
                ),
                format!("{}.{}", text(1), text(2)),
            ),
            _ => continue,
        };
        // Some fields have no column of their own (a rollup, a formula) and
        // hold nothing.
        let has_column: bool = sqlx::query_scalar(
            "SELECT to_regclass($1) IS NOT NULL AND ($2 = '' OR EXISTS ( \
               SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass($1) \
                  AND attname = $2 AND NOT attisdropped))",
        )
        .bind(quote_ident(text(1)))
        .bind(text(2))
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
        if has_column
            && sqlx::query_scalar::<_, bool>(&sql)
                .fetch_one(db)
                .await
                .map_err(AppError::internal)?
        {
            found.push(name);
        }
    }
    Ok(found)
}

/// Plans the undo `body` asks for, without storing it.
async fn plan_undo(
    state: &EngineState,
    body: &UndoBody,
    ctx: PlanContext,
) -> Result<(UndoPlan, Option<plan::Planned>), AppError> {
    let db = &state.base.db;
    let rows: Vec<AppliedRow> = sqlx::query_as(
        "SELECT a.ref AS changeset_ref, a.layer, a.scope, a.status, a.document, \
                u.before, u.after, u.records, u.undone_by \
           FROM changeset_apply a LEFT JOIN changeset_undo u ON u.apply_id = a.id \
          WHERE a.changeset_id = $1 AND a.status IN ('succeeded', 'failed', 'adopted') \
          ORDER BY a.phase DESC",
    )
    .bind(body.changeset_id)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let first = rows.first().ok_or(AppError::NotFound)?;
    if first.layer == Layer::Platform.as_str() {
        return Err(AppError::Validation(
            "a platform changeset is part of the server; it is not undone".to_owned(),
        ));
    }
    if first.scope == crate::bundle::package_routes::PACKAGE_SCOPE {
        let installs: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM package_install WHERE changeset_id = $1)",
        )
        .bind(body.changeset_id)
        .fetch_one(db)
        .await
        .map_err(AppError::internal)?;
        if !installs {
            return Err(AppError::Conflict(
                "this changeset uninstalled a package; install the package again instead",
            ));
        }
    }
    if rows.iter().any(|r| r.undone_by.is_some()) {
        return Err(AppError::Conflict("this changeset was undone"));
    }
    // A phase that failed before it wrote anything kept nothing.
    let applied: Vec<&AppliedRow> = rows
        .iter()
        .filter(|r| r.status != "failed" || r.before.is_some())
        .collect();
    if applied.is_empty()
        || applied
            .iter()
            .any(|r| r.before.is_none() || r.after.is_none())
    {
        return Err(AppError::Conflict(
            "undo_not_kept: this server did not apply the changeset itself, so it does not know \
             what it replaced",
        ));
    }
    let running: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM data_step_run WHERE changeset_id = $1 \
            AND status IN ('queued', 'claimed', 'running', 'paused')) \
          OR EXISTS (SELECT 1 FROM changeset_apply WHERE changeset_id = $1 \
            AND status IN ('queued', 'claimed', 'applying'))",
    )
    .bind(body.changeset_id)
    .fetch_one(db)
    .await
    .map_err(AppError::internal)?;
    if running {
        return Err(AppError::Conflict(
            "the changeset still runs; wait for it, or cancel its data steps, then undo it",
        ));
    }

    // Over both phases: an object as it was before the first and after the
    // last ("expand" sorts after "contract", so it comes first).
    let mut before = Map::new();
    let mut after = Map::new();
    let mut records: Vec<KeptRecord> = Vec::new();
    for row in &applied {
        for (key, value) in row.before.iter().filter_map(Value::as_object).flatten() {
            before.entry(key.clone()).or_insert_with(|| value.clone());
        }
        for (key, value) in row.after.iter().filter_map(Value::as_object).flatten() {
            after.insert(key.clone(), value.clone());
        }
        if let Some(kept) = &row.records {
            records.extend(
                serde_json::from_value::<Vec<KeptRecord>>(kept.clone())
                    .map_err(AppError::internal)?,
            );
        }
    }
    let doc =
        plan::parse_document(&first.document).map_err(|e| AppError::Validation(e.join("; ")))?;

    let live = export_bundle(&state.base.db_migrator).await?;
    let mut now = objects(&live)?;
    let mut out = Undoing::default();
    let keeps_values = attome_core::recovery_archive::ring(state.base.config.as_ref()).is_some();
    for op in &doc.operations {
        if op.op != Op::UpsertRecord
            && let Some(why) = stays(op, keeps_values)
        {
            out.stays.push(format!(
                "{} {}: {why}",
                op.op.as_str(),
                Value::Object(op.target.clone())
            ));
        }
    }
    let mut operations = structural(&doc, &mut now, &before, &mut after, &mut out);
    let from = now.clone();
    out.changed_since
        .extend(turn_back(&mut now, &before, &after));
    let holds_data = holding_data(&state.base.db_migrator, &from, &now).await?;

    let wanted = configuration(&live, now)?;
    let found = difference(&configuration(&live, from)?, &wanted, true);
    let (removals, additions): (Vec<Value>, Vec<Value>) = found
        .operations
        .into_iter()
        .partition(|op| op["phase"] == json!("contract"));
    operations.extend(additions);

    // The replaced values, once every field is back.
    let entities: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT entity_logicalname FROM recovery_archive \
          WHERE changeset_id = $1 AND restored_at IS NULL AND expires_at > now() ORDER BY 1",
    )
    .bind(body.changeset_id)
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    for entity in entities {
        // A new entity goes, and its values with it.
        if before.get(&key_of("entities", &[json!(entity)])) == Some(&Value::Null) {
            continue;
        }
        operations.push(operation(
            Op::DataStep,
            json!({ "entity": entity }),
            json!({ "kind": "restore", "changeset_id": body.changeset_id }),
        ));
    }
    records.sort_by_key(|r| std::cmp::Reverse(r.seq));
    for record in records {
        let key = Value::Object(record.key);
        match record.before {
            Some(values) => operations.push(operation(
                Op::UpsertRecord,
                json!({ "entity": record.entity, "key": key }),
                json!({ "values": values }),
            )),
            None => out.stays.push(format!(
                "{} {key}: the record was added and stays",
                record.entity
            )),
        }
    }
    operations.extend(removals);
    for (index, op) in operations.iter_mut().enumerate() {
        op["seq"] = json!(index + 1);
    }

    let mut answer = UndoPlan {
        undoes: first.changeset_ref.clone(),
        changeset: None,
        plan: None,
        applicable: false,
        changed_since: out.changed_since,
        holds_data,
        stays: out.stays,
        kept: found.kept,
    };
    let refused = (!answer.changed_since.is_empty() && !body.keep_later_changes)
        || (!answer.holds_data.is_empty() && !body.hide_data);
    if refused || operations.is_empty() {
        return Ok((answer, None));
    }
    let (document, planned) = seal_and_plan(
        state,
        &live.requires,
        operations,
        PROMOTION_SCOPE,
        &format!("{NAME_PREFIX}{}", body.changeset_id),
        format!("Undo {}", first.changeset_ref),
        ctx,
    )
    .await?;
    answer.applicable = planned.plan.applicable;
    answer.changeset = Some(document);
    answer.plan = Some(planned.plan.clone());
    Ok((answer, Some(planned)))
}

/// Undo a changeset
///
/// Plans the changeset that takes an applied one back: what it added goes, what it changed or
/// removed returns as it was, and record values its data steps and type changes replaced are put
/// back where nobody edited them since. Nothing changes until
/// `POST /api/v1/admin/metadata/changesets/apply` takes the plan's `apply_ids`, then its
/// `contract_apply_ids`. The answer names what was changed again since (`changed_since`), new
/// entities and fields that hold data (`holds_data`) and what stays (`stays`); the first two
/// refuse the undo unless `keep_later_changes` or `hide_data` accepts them. Needs the metadata
/// rollout privilege. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/metadata/changesets/undo",
    tag = "admin-changesets",
    request_body = UndoBody,
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Create)])))),
    responses(
        (status = 200, description = "The undo, planned, or what refuses it", body = UndoPlan),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks system.admin and metadata.rollout", body = ErrorResponse),
        (status = 404, description = "No such applied changeset", body = ErrorResponse),
        (status = 409, description = "Undone already, still running, or undo_not_kept", body = ErrorResponse),
        (status = 422, description = "A platform changeset", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn undo_changeset(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<MetadataRollout>>,
    Json(body): Json<UndoBody>,
) -> Result<Json<UndoPlan>, AppError> {
    let plan_ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: Some(ctx.user_id),
        trusted: false,
        accept_clashes: false,
    };
    let (mut answer, planned) = plan_undo(&state, &body, plan_ctx).await?;
    if let Some(mut planned) = planned
        && !body.dry_run
    {
        let mut stx = SecurityTx::begin(
            &state,
            SecurityEvent::new(
                MandatoryCategory::Configuration,
                AuditOperation::Create,
                ctx.user_id,
                "changeset_apply",
                None,
            )
            .named("changeset.plan_undo")
            .comment(format!("undo of {}", answer.undoes)),
        )
        .await?;
        plan::persist(stx.tx(), &mut planned, plan_ctx).await?;
        stx.commit().await?;
        answer.plan = Some(planned.plan);
    }
    Ok(Json(answer))
}

/// One value an undo left as it is, because it was edited since.
#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
pub struct LeftValue {
    entity: String,
    field: String,
    record_id: Uuid,
}

/// What an undo left in place.
#[derive(Debug, Serialize, ToSchema)]
pub struct UndoOutcome {
    /// The changeset that undid it; null while it is not undone.
    undone_by: Option<Uuid>,
    /// Values its undo has not put back.
    left: i64,
    /// The first 500 of them.
    values: Vec<LeftValue>,
}

/// Most values one report names.
const MAX_LEFT: i64 = 500;

/// What an undo left in place
///
/// The record values changeset `changeset_id` replaced that were not put back: after its undo,
/// the ones edited since. Values themselves are not shown. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/changesets/undo/{changeset_id}",
    tag = "admin-changesets",
    params(("changeset_id" = Uuid, Path, description = "The undone changeset")),
    responses(
        (status = 200, description = "What was not put back", body = UndoOutcome),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "This server kept nothing of such a changeset", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn undo_outcome(
    State(state): State<EngineState>,
    _ctx: Authorized<Admin>,
    Path(changeset_id): Path<Uuid>,
) -> Result<Json<UndoOutcome>, AppError> {
    let undone_by: Option<Uuid> = sqlx::query_scalar(
        "SELECT u.undone_by FROM changeset_undo u JOIN changeset_apply a ON a.id = u.apply_id \
          WHERE a.changeset_id = $1 ORDER BY u.undone_by NULLS LAST LIMIT 1",
    )
    .bind(changeset_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    let left: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM recovery_archive WHERE changeset_id = $1 AND restored_at IS NULL",
    )
    .bind(changeset_id)
    .fetch_one(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let values: Vec<LeftValue> = sqlx::query_as(
        "SELECT entity_logicalname AS entity, field_logicalname AS field, record_id \
           FROM recovery_archive WHERE changeset_id = $1 AND restored_at IS NULL \
          ORDER BY entity_logicalname, field_logicalname, record_id LIMIT $2",
    )
    .bind(changeset_id)
    .bind(MAX_LEFT)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(Json(UndoOutcome {
        undone_by,
        left,
        values,
    }))
}

/// Plans the undo of `changeset_id`, applies it here and now, and answers
/// what it left. Integration tests only.
#[cfg(feature = "test-support")]
pub async fn undo_now(
    state: &EngineState,
    changeset_id: Uuid,
    keep_later_changes: bool,
    hide_data: bool,
) -> Result<UndoPlan, AppError> {
    let ctx = PlanContext {
        source: ApplySource::Admin,
        requested_by: None,
        trusted: false,
        accept_clashes: false,
    };
    let body = UndoBody {
        changeset_id,
        keep_later_changes,
        hide_data,
        dry_run: false,
    };
    let (answer, planned) = plan_undo(state, &body, ctx).await?;
    if let Some(planned) = planned {
        super::promotion::apply_now(state, planned, ctx).await?;
    }
    Ok(answer)
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/admin/metadata/changesets/undo",
            post(undo_changeset),
        )
        .route(
            "/api/v1/admin/metadata/changesets/undo/{changeset_id}",
            get(undo_outcome),
        )
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(undo_changeset, undo_outcome))]
struct ApiDocFragment;

pub fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle(value: Value) -> Bundle {
        let mut document = json!({
            "format": "attome-bundle/v1",
            "requires": { "platform_version": ">=0.1.0", "schema_version": 1 }
        });
        for (key, value) in value.as_object().expect("sections") {
            document[key] = value.clone();
        }
        serde_json::from_value(document).expect("a bundle")
    }

    fn entity(name: &str, label: &str, fields: &[&str]) -> Value {
        let fields: Vec<Value> = fields
            .iter()
            .map(|f| json!({ "logicalname": f, "display_name": f, "field_type": "text" }))
            .collect();
        json!({ "logicalname": name, "display_name": label, "attributes": fields })
    }

    #[test]
    fn every_section_of_a_configuration_can_be_undone() {
        // The schema, not a value: an empty section is left out of an export.
        let schema =
            serde_json::to_value(<Bundle as utoipa::PartialSchema>::schema()).expect("a schema");
        // Never applied (`settings`), or written as records and patches.
        let elsewhere = ["settings", "record_sets", "attribute_patches"];
        for (section, _) in schema["properties"]
            .as_object()
            .expect("properties")
            .iter()
            .filter(|(_, property)| property["type"] == "array")
        {
            assert!(
                SECTIONS.iter().any(|(name, _)| name == section)
                    || elsewhere.contains(&section.as_str()),
                "section {section} is not kept for an undo"
            );
        }
    }

    #[test]
    fn a_configuration_survives_being_taken_apart() {
        let mut whole = bundle(json!({
            "entities": [entity("a", "A", &["x", "y"]), entity("b", "B", &[])],
            "apps": [{ "name": "Shop", "entities": ["a"], "roles": [], "display_order": 1, "is_active": true, "icon": "i" }]
        }));
        whole.normalize();
        let back = configuration(&whole, objects(&whole).expect("objects")).expect("rebuilt");
        assert_eq!(back, whole);
    }

    #[test]
    fn an_undo_takes_back_only_what_the_changeset_did() {
        let start = objects(&bundle(json!({ "entities": [entity("a", "A", &["x"])] }))).unwrap();
        let applied = objects(&bundle(
            json!({ "entities": [entity("a", "Account", &["x", "y"])] }),
        ))
        .unwrap();
        let (before, after) = changed_objects(&start, &applied);
        assert_eq!(before.len(), 2, "the entity and the new field");
        // Since: one more field, by someone else.
        let mut now = objects(&bundle(
            json!({ "entities": [entity("a", "Account", &["x", "y", "z"])] }),
        ))
        .unwrap();
        assert!(turn_back(&mut now, &before, &after).is_empty());
        let wanted = objects(&bundle(
            json!({ "entities": [entity("a", "A", &["x", "z"])] }),
        ))
        .unwrap();
        assert_eq!(now, wanted);
        // The label changed again since: named, and left.
        let mut now = objects(&bundle(
            json!({ "entities": [entity("a", "Client", &["x", "y"])] }),
        ))
        .unwrap();
        let since = turn_back(&mut now, &before, &after);
        assert_eq!(since, ["[\"entities\",\"a\"]: display_name"]);
        assert_eq!(
            now[&key_of("entities", &[json!("a")])]["display_name"],
            "Client"
        );
    }
}
