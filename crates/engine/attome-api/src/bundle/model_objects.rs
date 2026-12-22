//! The published model objects (forms, pages, flows, navigation, ...) as part
//! of a deployment's configuration: read with names instead of ids, and
//! published from a changeset's `upsert_model_object` operations.
//!
//! Ids differ per deployment, so an exported document names what it refers
//! to, in the vocabulary a pack's model files use
//! ([`crate::model_admin::pack_objects`]): the same resolver turns the names
//! back into the target deployment's ids.
//!
//! An object an installed pack shipped and nobody changed is left out: it
//! travels with the pack.

use std::collections::{HashMap, HashSet};

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_core::EngineState;
use attome_core::changeset::{Layer as RecordLayer, Op, RecordedOp, Recording};
use attome_db::DbPool;
use attome_model::store::{self, ObjectSpec};
use attome_model::{Kind, Layer, ObjectId};
use attome_types::AppError;
use serde_json::{Value, json};
use uuid::Uuid;

use super::derived_id;
use super::model::{Bundle, COMPONENT_MODEL_OBJECT, ModelObjectDef, model_object_key};
use crate::changeset::plan::DocOp;
use crate::model_admin::pack_objects::{
    ObjectIds, collect_references, object_id, replace_references, resolve, split_reference,
};
use crate::model_admin::{kinds, refresh_cooked};

/// The app a deployment's own objects belong to.
pub const CUSTOMER_APP: &str = "customer";

// ── Read ────────────────────────────────────────────────────────────────────

#[derive(sqlx::FromRow)]
struct ObjectRow {
    kind: String,
    app: String,
    name: String,
    kind_schema_version: i32,
    doc: Value,
}

/// Every active object's newest published version, except a pack's own that
/// nobody changed, with names in place of ids.
pub(crate) async fn export_model_objects(db: &DbPool) -> Result<Vec<ModelObjectDef>, AppError> {
    let rows: Vec<ObjectRow> = sqlx::query_as(
        "SELECT o.kind, o.app, o.name, v.kind_schema_version, v.doc \
         FROM metadata_object o \
         JOIN LATERAL ( \
             SELECT kind_schema_version, doc, content_hash FROM metadata_object_version \
             WHERE object_id = o.id AND state = 'published' \
             ORDER BY version_no DESC LIMIT 1 \
         ) v ON true \
         WHERE o.is_active AND o.owner_layer <> 'platform' \
           AND NOT EXISTS ( \
             SELECT 1 FROM pack_model_object p \
             WHERE p.object_id = o.id AND p.content_hash = v.content_hash \
         ) \
         ORDER BY o.kind, o.app, o.name",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)?;
    let mut ids = HashSet::new();
    for row in &rows {
        collect_ids(&row.doc, &mut ids);
    }
    let mut conn = db.acquire().await.map_err(AppError::internal)?;
    let names = names_of(&mut conn, &ids.into_iter().collect::<Vec<_>>()).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let mut doc = row.doc;
            name_ids(&mut doc, &names);
            ModelObjectDef {
                kind: row.kind,
                app: row.app,
                name: row.name,
                schema_version: row.kind_schema_version,
                doc,
            }
        })
        .collect())
}

fn uuid_of(text: &str) -> Option<Uuid> {
    (text.len() == 36)
        .then(|| Uuid::parse_str(text).ok())
        .flatten()
}

pub(crate) fn collect_ids(value: &Value, out: &mut HashSet<Uuid>) {
    match value {
        Value::String(text) => out.extend(uuid_of(text)),
        Value::Array(items) => items.iter().for_each(|v| collect_ids(v, out)),
        Value::Object(map) => map.values().for_each(|v| collect_ids(v, out)),
        _ => {}
    }
}

/// Replaces every id `names` knows. An id it does not know is the document's
/// own (a section, a step) and stays.
pub(crate) fn name_ids(value: &mut Value, names: &HashMap<Uuid, String>) {
    match value {
        Value::String(text) => {
            if let Some(name) = uuid_of(text).and_then(|id| names.get(&id)) {
                *value = Value::String(name.clone());
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| name_ids(v, names)),
        Value::Object(map) => map.values_mut().for_each(|v| name_ids(v, names)),
        _ => {}
    }
}

/// The name reference of each id that is a live entity, field, view, query,
/// role or model object.
pub(crate) async fn names_of(
    conn: &mut sqlx::PgConnection,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, String>, AppError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, '@entity:' || logicalname FROM entity_info \
          WHERE id = ANY($1) AND is_active IS NOT FALSE AND logicalname IS NOT NULL \
         UNION ALL \
         SELECT a.id, '@attribute:' || e.logicalname || '.' || a.logicalname \
           FROM attribute_info a JOIN entity_info e ON e.id = a.entity_ref \
          WHERE a.id = ANY($1) AND a.is_active IS NOT FALSE AND e.is_active IS NOT FALSE \
            AND a.logicalname IS NOT NULL AND e.logicalname IS NOT NULL \
         UNION ALL \
         SELECT v.id, '@view:' || e.logicalname || '/' || v.name \
           FROM view v JOIN entity_info e ON e.id = v.entity_logical_name \
          WHERE v.id = ANY($1) AND v.is_active AND v.scope IN ('system', 'shared') \
            AND e.logicalname IS NOT NULL AND v.name IS NOT NULL \
         UNION ALL \
         SELECT q.id, '@query:' || COALESCE(e.logicalname, '') || '/' || q.record_no \
           FROM sql_query q LEFT JOIN entity_info e ON e.id = q.entity_logical_name \
          WHERE q.id = ANY($1) AND q.is_active IS NOT FALSE AND q.record_no IS NOT NULL \
         UNION ALL \
         SELECT id, '@role:' || name FROM role WHERE id = ANY($1) AND is_deleted = false \
         UNION ALL \
         SELECT id, '@' || kind || ':' || app || '/' || name FROM metadata_object \
          WHERE id = ANY($1) AND is_active",
    )
    .bind(ids)
    .fetch_all(conn)
    .await
    .map_err(AppError::internal)?;
    Ok(rows.into_iter().collect())
}

// ── Record ──────────────────────────────────────────────────────────────────

/// Records the publish of object `id` into the request's changeset: its
/// newest published version, as an export writes it. Run in the publish's
/// transaction, after the last object it publishes, so objects published
/// together are named in each other's documents.
pub(crate) async fn record_published(
    tx: &mut attome_db::Tx<'_>,
    recording: &Recording,
    id: Uuid,
) -> Result<(), AppError> {
    let row: ObjectRow = sqlx::query_as(
        "SELECT o.kind, o.app, o.name, v.kind_schema_version, v.doc \
         FROM metadata_object o \
         JOIN metadata_object_version v ON v.object_id = o.id AND v.state = 'published' \
         WHERE o.id = $1 ORDER BY v.version_no DESC LIMIT 1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    let mut ids = HashSet::new();
    collect_ids(&row.doc, &mut ids);
    let names = names_of(&mut *tx, &ids.into_iter().collect::<Vec<_>>()).await?;
    let mut doc = row.doc;
    name_ids(&mut doc, &names);
    let def = ModelObjectDef {
        kind: row.kind,
        app: row.app,
        name: row.name,
        schema_version: row.kind_schema_version,
        doc,
    };
    recording
        .record(
            tx,
            RecordedOp {
                op: Op::UpsertModelObject,
                object_kind: "metadata_object",
                object_ref: Some(id),
                target: json!({ "kind": def.kind, "app": def.app, "name": def.name }),
                snapshot: serde_json::to_value(&def).map_err(AppError::internal)?,
                changed: Vec::new(),
            },
        )
        .await
}

/// Records the retirement of every active object of `app`; run before it.
pub(crate) async fn record_app_retired(
    tx: &mut attome_db::Tx<'_>,
    recording: &Recording,
    app: &str,
) -> Result<(), AppError> {
    let objects: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, kind, name FROM metadata_object \
         WHERE app = $1 AND is_active ORDER BY kind, name",
    )
    .bind(app)
    .fetch_all(&mut **tx)
    .await
    .map_err(AppError::internal)?;
    for (id, kind, name) in objects {
        recording
            .record(
                tx,
                RecordedOp {
                    op: Op::RetireModelObject,
                    object_kind: "metadata_object",
                    object_ref: Some(id),
                    target: json!({ "kind": kind, "app": app, "name": name }),
                    snapshot: json!({}),
                    changed: Vec::new(),
                },
            )
            .await?;
    }
    Ok(())
}

// ── Check ───────────────────────────────────────────────────────────────────

/// Whether `reference` names something `bundle` holds.
pub(crate) fn held_by(bundle: &Bundle, reference: &str) -> bool {
    let Some((prefix, rest)) = split_reference(reference) else {
        return false;
    };
    match prefix {
        "entity" => bundle.entities.iter().any(|e| e.logicalname == rest),
        "attribute" => rest.split_once('.').is_some_and(|(entity, field)| {
            bundle.entities.iter().any(|e| {
                e.logicalname == entity && e.attributes.iter().any(|a| a.logicalname == field)
            })
        }),
        "view" => rest.split_once('/').is_some_and(|(entity, name)| {
            bundle
                .views
                .iter()
                .any(|v| v.entity == entity && v.name == name)
        }),
        "query" => rest.split_once('/').is_some_and(|(entity, name)| {
            bundle
                .queries
                .iter()
                .any(|q| q.entity.as_deref().unwrap_or_default() == entity && q.name == name)
        }),
        "role" => bundle.roles.iter().any(|r| r.name == rest),
        kind => rest.split_once('/').is_some_and(|(app, name)| {
            bundle
                .model_objects
                .iter()
                .any(|o| o.kind == kind && o.app == app && o.name == name)
        }),
    }
}

/// Why an `upsert_model_object` cannot apply, or `None`. `expected` is the
/// configuration once the changeset's earlier operations and its other model
/// objects are in place.
pub(crate) async fn upsert_refusal(
    db: &DbPool,
    op: &DocOp,
    expected: &Bundle,
) -> Result<Option<String>, AppError> {
    let def: ModelObjectDef = match op.definition() {
        Ok(def) => def,
        Err(reason) => return Ok(Some(format!("invalid_operation: {reason}"))),
    };
    if def.key() != model_object_key(op.t("kind"), op.t("app"), op.t("name")) {
        return Ok(Some(
            "invalid_operation: the target and the definition name different objects".into(),
        ));
    }
    if let Err(reason) = storable(&def) {
        return Ok(Some(reason));
    }
    let mut references = Vec::new();
    collect_references(&def.doc, &mut references);
    for reference in references {
        if !held_by(expected, &reference)
            && resolve(db, &reference, &ObjectIds::new()).await?.is_none()
        {
            return Ok(Some(format!(
                "missing_reference: it refers to {reference}, which does not exist here"
            )));
        }
    }
    if let Some(id) = object_id(db, &def.kind, &def.app, &def.name).await? {
        let mut conn = db.acquire().await.map_err(AppError::internal)?;
        if open_draft(&mut conn, id).await?.is_some() {
            return Ok(Some(OPEN_DRAFT.into()));
        }
    }
    Ok(None)
}

const OPEN_DRAFT: &str = "open_draft: the object has an unpublished draft on this deployment; \
     publish or discard it first";

/// The registered kind `def` is stored as.
fn storable(def: &ModelObjectDef) -> Result<&'static dyn Kind, String> {
    let kind = kinds()
        .get(&def.kind)
        .filter(|kind| kind.adapter_table().is_none())
        .ok_or_else(|| format!("unknown_kind: \"{}\" is not a stored kind", def.kind))?;
    let version = u32::try_from(def.schema_version).unwrap_or(0);
    if version == 0 || version > kind.schema_version() {
        return Err(format!(
            "schema_version: this deployment reads {} documents up to version {}, not {}",
            def.kind,
            kind.schema_version(),
            def.schema_version
        ));
    }
    Ok(kind.as_ref())
}

/// The content hash of the object's open draft, if one is open.
async fn open_draft(conn: &mut sqlx::PgConnection, id: Uuid) -> Result<Option<String>, AppError> {
    sqlx::query_scalar(
        "SELECT content_hash FROM metadata_object_version \
         WHERE object_id = $1 AND state = 'draft'",
    )
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(AppError::internal)
}

// ── Write ───────────────────────────────────────────────────────────────────

struct Pending {
    kind: &'static dyn Kind,
    id: Uuid,
    def: ModelObjectDef,
}

/// Publishes a run of `upsert_model_object` operations together, or retires
/// a run of `retire_model_object`: every object or none. Answers how many
/// objects changed.
pub(crate) async fn apply_model_objects(
    state: &EngineState,
    layer: RecordLayer,
    actor: Option<Uuid>,
    ops: &[&DocOp],
) -> Result<usize, AppError> {
    let changed = if ops.iter().any(|op| op.op == Op::RetireModelObject) {
        retire(state, actor, ops).await?
    } else {
        publish(state, layer, actor, ops).await?
    };
    if changed > 0 {
        refresh_cooked(state).await?;
        if let Err(error) = crate::catalog_index::rebuild_assets(state).await {
            tracing::warn!(%error, "catalog asset index not rebuilt after a changeset published model objects");
        }
    }
    Ok(changed)
}

async fn publish(
    state: &EngineState,
    layer: RecordLayer,
    actor: Option<Uuid>,
    ops: &[&DocOp],
) -> Result<usize, AppError> {
    let db = &state.base.db;
    let mut defs = Vec::with_capacity(ops.len());
    let mut ids = ObjectIds::new();
    for op in ops {
        let def: ModelObjectDef = op.definition().map_err(AppError::Validation)?;
        // An id derived from the name, so a run that starts again after a
        // stop creates the same object.
        let id = match any_object_id(db, &def).await? {
            Some(id) => id,
            None => derived_id(COMPONENT_MODEL_OBJECT, &def.key()),
        };
        ids.insert((def.kind.clone(), def.app.clone(), def.name.clone()), id);
        defs.push((def, id));
    }

    let mut pending = Vec::new();
    for (mut def, id) in defs {
        let kind = storable(&def).map_err(AppError::Validation)?;
        let mut references = Vec::new();
        collect_references(&def.doc, &mut references);
        let mut found = HashMap::new();
        for reference in references {
            let target = resolve(db, &reference, &ids).await?.ok_or_else(|| {
                AppError::Validation(format!(
                    "{} refers to {reference}, which does not exist",
                    def.key()
                ))
            })?;
            found.insert(reference, target);
        }
        replace_references(&mut def.doc, &found);
        let version = u32::try_from(def.schema_version).unwrap_or(0);
        if version != kind.schema_version() {
            def.doc = kind.upgrade(version, def.doc)?;
        }
        let hash = attome_model::canonical::content_hash(&def.doc).map_err(AppError::Validation)?;
        let live = store::published_state(db, &def.kind, &def.app, &def.name).await?;
        if live
            .and_then(|live| live.published)
            .is_some_and(|(_, published)| published == hash)
        {
            continue;
        }
        pending.push(Pending { kind, id, def });
    }
    if pending.is_empty() {
        return Ok(0);
    }
    // The gates and the tables a publish needs, before anything is saved.
    for item in &pending {
        crate::model_admin::publish_checks(state, actor, item.kind, item.id, &item.def.doc).await?;
    }
    for item in &pending {
        crate::model_admin::provision_for_publish(state, item.kind, item.id, &item.def.doc).await?;
    }

    let mut tx = attome_db::tx::begin(db).await?;
    // Every draft before the first publish, so objects may refer to each
    // other in any order.
    for item in &pending {
        let Pending { kind, id, def } = item;
        store::reactivate_by_name(&mut tx, &def.kind, &def.app, &def.name).await?;
        if open_draft(&mut tx, *id).await?.is_some() {
            return Err(AppError::Validation(format!("{}: {OPEN_DRAFT}", def.key())));
        }
        let owner = match (layer, def.app.as_str()) {
            (RecordLayer::Platform, _) => Layer::Platform,
            (_, CUSTOMER_APP) => Layer::Customer,
            _ => Layer::App,
        };
        store::save_draft(
            &mut tx,
            kinds(),
            *kind,
            &ObjectSpec {
                id: ObjectId(*id),
                name: def.name.clone(),
                app: def.app.clone(),
                layer: owner,
            },
            &def.doc,
            actor,
        )
        .await?;
    }
    for item in &pending {
        let published = attome_model::publish::publish(
            &mut tx,
            kinds(),
            &attome_model::validate::CrossChecks::default(),
            item.kind,
            item.id,
        )
        .await?;
        audit(
            state,
            &mut tx,
            actor,
            AuditOperation::Update,
            item.id,
            "changeset.apply.publish_model_object",
            format!("{} published v{}", item.def.key(), published.version_no),
        )
        .await?;
    }
    attome_db::tx::commit(tx).await?;
    Ok(pending.len())
}

/// The object's id, retired or not: a name is never reused by another row.
async fn any_object_id(db: &DbPool, def: &ModelObjectDef) -> Result<Option<Uuid>, AppError> {
    sqlx::query_scalar("SELECT id FROM metadata_object WHERE kind = $1 AND app = $2 AND name = $3")
        .bind(&def.kind)
        .bind(&def.app)
        .bind(&def.name)
        .fetch_optional(db)
        .await
        .map_err(AppError::internal)
}

async fn retire(
    state: &EngineState,
    actor: Option<Uuid>,
    ops: &[&DocOp],
) -> Result<usize, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let mut ids = Vec::new();
    for op in ops {
        let (kind, app, name) = (op.t("kind"), op.t("app"), op.t("name"));
        if let Some(id) = store::find_by_name(&mut tx, kind, app, name).await? {
            ids.push(id);
            audit(
                state,
                &mut tx,
                actor,
                AuditOperation::SoftDelete,
                id,
                "changeset.apply.retire_model_object",
                format!("{} retired", model_object_key(kind, app, name)),
            )
            .await?;
        }
    }
    let retired = store::retire_objects(&mut tx, &ids).await?;
    attome_db::tx::commit(tx).await?;
    Ok(retired)
}

async fn audit(
    state: &EngineState,
    tx: &mut attome_db::Tx<'_>,
    actor: Option<Uuid>,
    operation: AuditOperation,
    id: Uuid,
    name: &'static str,
    comment: String,
) -> Result<(), AppError> {
    write_security_event(
        tx,
        &attome_audit::audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            operation,
            actor.unwrap_or(Uuid::nil()),
            "metadata_object",
            Some(id),
        )
        .named(name)
        .comment(comment),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bundle::model::Requires;

    fn empty() -> Bundle {
        Bundle::empty(Requires {
            platform_version: ">=0.0.0".into(),
            schema_version: 0,
            modules: Vec::new(),
            depends_on_bundles: Vec::new(),
        })
    }

    #[test]
    fn known_ids_become_names_and_the_documents_own_ids_stay() {
        let entity = Uuid::now_v7();
        let own = Uuid::now_v7();
        let mut doc = json!({
            "entity": entity.to_string(),
            "sections": [{ "id": own.to_string(), "entity": entity.to_string() }],
            "title": "Main",
        });
        let mut ids = HashSet::new();
        collect_ids(&doc, &mut ids);
        assert_eq!(ids, HashSet::from([entity, own]));
        name_ids(
            &mut doc,
            &HashMap::from([(entity, "@entity:account".to_owned())]),
        );
        assert_eq!(
            doc,
            json!({
                "entity": "@entity:account",
                "sections": [{ "id": own.to_string(), "entity": "@entity:account" }],
                "title": "Main",
            })
        );
        let mut back = Vec::new();
        collect_references(&doc, &mut back);
        assert_eq!(back.len(), 2);
    }

    #[test]
    fn a_reference_is_held_by_the_object_it_names() {
        let mut bundle = empty();
        bundle.model_objects.push(ModelObjectDef {
            kind: "form".into(),
            app: CUSTOMER_APP.into(),
            name: "Main".into(),
            schema_version: 1,
            doc: json!({}),
        });
        assert!(held_by(&bundle, "@form:customer/Main"));
        assert!(!held_by(&bundle, "@form:customer/Other"));
        assert!(!held_by(&bundle, "@entity:account"));
        assert!(!held_by(&bundle, "plain text"));
    }

    #[test]
    fn an_unknown_kind_or_a_newer_document_is_refused() {
        let mut def = ModelObjectDef {
            kind: "no_such_kind".into(),
            app: CUSTOMER_APP.into(),
            name: "x".into(),
            schema_version: 1,
            doc: json!({}),
        };
        assert!(storable(&def).is_err_and(|e| e.starts_with("unknown_kind")));
        def.kind = "form".into();
        def.schema_version = 9_999;
        assert!(storable(&def).is_err_and(|e| e.starts_with("schema_version")));
        def.schema_version = 1;
        assert!(storable(&def).is_ok());
    }
}
