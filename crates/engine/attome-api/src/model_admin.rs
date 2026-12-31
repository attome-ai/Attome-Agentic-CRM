//! The metadata model's admin API (roadmap Y1-T9), under
//! `/api/v1/admin/model`.
//!
//! Thin handlers over `attome_model`: each parses its input, calls one model
//! function and shapes the response. Reads and writes need an administrator
//! (narrower delegated roles are Q12's). The only write,
//! `POST .../commands`, records one Configuration audit event in its own
//! transaction; `POST .../validate` writes nothing.
//!
//! `GET /api/v1/model/forms/{id}/plan` is the one non-admin route: any
//! signed-in user reads a published form's render plan, which the web
//! renderer draws (Y14).
//!
//! The prefix is `/admin/model`, not `/admin/metadata`, because
//! `/admin/metadata/...` already holds the bundle and sync routes, which a
//! kind of the same name would otherwise be shadowed by.

/// AA7-T5: cooked artefacts at hash-named URLs.
pub(crate) mod cooked;
/// M6-T4: fill a published flow template with its arguments.
pub(crate) mod flow_template;
/// Y11-T5: an entity's or a field's layer stack.
pub(crate) mod layers;
/// A5-T2: merging one option set value into another.
pub mod option_merge;
/// G12-T1: the model objects packs ship.
pub mod pack_objects;

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_audit::{AuditOperation, audit_service};
use attome_core::EngineState;
use attome_core::changeset::RecordingCtx;
use attome_core::links;
use attome_core::meta_registry::AttrInfo;
use attome_model::store::{self, ObjectSpec};
use attome_model::{Issue, Kind, KindRegistry, Layer, ObjectId, ObjectRef};
use attome_security::SecurityContextExt;
use attome_server::authz::{Authorized, Privilege, SelfService, area};
use attome_types::{AppError, ErrorResponse, OnePageQuery, PaginatedResponse};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::field_access::FieldAccess;

/// The process-wide kind registry (`attome_metadata::model_edit`).
pub fn kinds() -> &'static KindRegistry {
    attome_metadata::model_edit::registry()
}

/// The cooked registry of the published metadata, one per process.
pub fn cooked() -> &'static attome_model::runtime::CookedRegistry {
    static COOKED: OnceLock<attome_model::runtime::CookedRegistry> = OnceLock::new();
    COOKED.get_or_init(attome_model::runtime::CookedRegistry::default)
}

/// This node's name in `metadata_node_switch` (Y8-T4), set once at engine
/// start; `localhost:0` in a process that never set it (a test).
static NODE: OnceLock<String> = OnceLock::new();

pub(crate) fn set_node(name: String) {
    let _ = NODE.set(name);
}

fn node() -> &'static str {
    NODE.get().map_or("localhost:0", String::as_str)
}

/// How long a publisher waits for another node's pointer move before giving
/// up with a conflict (the publish itself is already committed).
const POINTER_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// Rebuilds the cooked registry from the published store, reusing unchanged
/// artefacts, and records it as the deployment's next metadata version
/// (Y8-T4): the pointer moves and every node follows it. Serialised on this
/// node so two publishes cannot interleave their swaps, and across nodes by
/// the pointer lock, held from before the cook to the record, so the version
/// recorded last is always the newest cook.
pub async fn refresh_cooked(state: &EngineState) -> Result<(), AppError> {
    static REBUILD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = REBUILD.lock().await;
    let db = &state.base.db;
    let previous = cooked().snapshot();
    let started = std::time::Instant::now();
    let mut tx = loop {
        let mut tx = attome_db::tx::begin(db).await?;
        if attome_model::switch::lock_pointer(&mut tx).await? {
            break tx;
        }
        // Dropped, so rolled back: it holds nothing yet.
        drop(tx);
        if started.elapsed() > POINTER_WAIT {
            return Err(AppError::Conflict(
                "busy_now: a metadata version switch is already in progress",
            ));
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    };
    let manifest =
        attome_model::publish::cook_published(db, kinds(), Some(&previous.manifest)).await?;
    let hash = attome_model::switch::store_manifest(db, &manifest).await?;
    let switched = attome_model::switch::record(&mut tx, &hash, None).await?;
    // AD6-T2: a new version is documented by a durable job enqueued in the
    // same transaction, so the job exists exactly when the version does.
    if switched.from != Some(switched.to) {
        attome_jobs::enqueue_in_tx(
            &mut tx,
            attome_ai::builder::docs::publish_docs_job(switched.to),
        )
        .await
        .map_err(AppError::internal)?;
    }
    attome_db::tx::commit(tx).await?;
    cooked().load_version(db, switched.to, manifest).await?;
    load_custom_actions();
    load_parent_access(db).await;
    attome_model::switch::record_node_switch(db, node(), switched.to).await?;
    Ok(())
}

/// AE1-T1: hands the loaded version's custom actions to the AI action
/// registry (its second source), replacing the previous version's.
pub fn load_custom_actions() {
    let cooked = cooked();
    let snapshot = cooked.snapshot();
    let prefix = format!("{}:", attome_model::kinds::CUSTOM_ACTION.0);
    let definitions: Vec<serde_json::Value> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| {
            cooked.get::<serde_json::Value>(attome_model::kinds::CUSTOM_ACTION.0, key)
        })
        .map(|doc| (*doc).clone())
        .collect();
    let loaded = attome_ai::custom_action::install(&definitions);
    // G6-T2: macros follow the same version.
    let prefix = format!("{}:", attome_model::kinds::MACRO.0);
    let macros: Vec<serde_json::Value> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| cooked.get::<serde_json::Value>(attome_model::kinds::MACRO.0, key))
        .map(|doc| (*doc).clone())
        .collect();
    let macros_loaded = attome_ai::macros::install(&macros);
    // Q14-T2: sharing rules follow the same version, into the record filter.
    let prefix = format!("{}:", attome_model::kinds::SHARING_RULE.0);
    let rules: Vec<attome_security::sharing_rules::SharingRule> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| {
            cooked.get::<attome_model::kinds::CookedSharingRule>(
                attome_model::kinds::SHARING_RULE.0,
                key,
            )
        })
        .filter_map(|rule| {
            attome_security::sharing_rules::SharingRule::from_parts(
                rule.id,
                rule.entity,
                (&rule.source_type, rule.source_id),
                (&rule.target_type, rule.target_id),
                &rule.level,
            )
        })
        .collect();
    let sharing_rules = rules.len();
    attome_security::sharing_rules::install(rules);
    tracing::info!(
        loaded,
        macros_loaded,
        sharing_rules,
        "custom actions, macros and sharing rules loaded"
    );
}

/// Loads the deployment's current metadata version on this node when it is
/// not the one loaded (Y8-T4). The metadata catch-up calls it, so every node
/// follows a publish, a switch or a rollback made on another. `false` when
/// the switch failed, so the node is not serving the current version: the
/// watermark poll then reports the node not ready until a retry succeeds
/// (Y8-T11).
pub(crate) async fn follow_cooked(db: &attome_db::DbPool) -> bool {
    match attome_model::switch::follow_current(db, cooked(), node()).await {
        Ok(Some(version)) => {
            tracing::info!(version, "switched to metadata version");
            load_custom_actions();
            load_parent_access(db).await;
            true
        }
        Ok(None) => true,
        Err(error) => {
            tracing::error!(%error, "could not switch to the current metadata version; will retry");
            false
        }
    }
}

/// Cold start: the current version when one is recorded, or a first cook.
pub(crate) async fn ensure_cooked(state: &EngineState) -> Result<(), AppError> {
    if cooked().snapshot().version != 0 {
        return Ok(());
    }
    let followed = attome_model::switch::follow_current(&state.base.db, cooked(), node()).await?;
    if followed.is_none() && cooked().snapshot().version == 0 {
        match refresh_cooked(state).await {
            // Another node is recording a version: serve what it records,
            // rather than answering a read with a conflict.
            Err(AppError::Conflict(_)) => {
                attome_model::switch::follow_current(&state.base.db, cooked(), node()).await?;
            }
            other => other?,
        }
    }
    // The cold-start follow loads a version without the runtime hand-offs
    // `follow_cooked` makes; make them here too.
    if cooked().snapshot().version != 0 {
        load_custom_actions();
        load_parent_access(&state.base.db).await;
    }
    Ok(())
}

/// Q14-T3: hands the loaded version's controlled-by-parent entities (and,
/// A31-T1, every entity's ownership model) to the
/// record filter, each resolved to its lookup column and parent table. On a
/// database error the previous set stays, and the next load retries.
pub(crate) async fn load_parent_access(db: &attome_db::DbPool) {
    let cooked = cooked();
    let snapshot = cooked.snapshot();
    let prefix = format!("{}:", attome_model::kinds::ENTITY_SETTINGS.0);
    let pairs: Vec<(uuid::Uuid, uuid::Uuid)> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| {
            cooked.get::<serde_json::Value>(attome_model::kinds::ENTITY_SETTINGS.0, key)
        })
        .filter_map(|doc| attome_model::kinds::entity_settings::parent_lookup(&doc))
        .collect();
    // A31-T1: each entity's ownership model, from the same artefacts.
    let ownership: Vec<(uuid::Uuid, attome_security::ownership::Ownership)> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| {
            cooked.get::<serde_json::Value>(attome_model::kinds::ENTITY_SETTINGS.0, key)
        })
        .filter_map(|doc| attome_model::kinds::entity_settings::ownership(&doc))
        .filter_map(|(entity, model)| {
            attome_security::ownership::Ownership::parse(&model).map(|m| (entity, m))
        })
        .collect();
    let owned = ownership.len();
    attome_security::ownership::install(ownership);
    // A31-T4: each entity's leaver rule, from the same artefacts.
    let leavers: Vec<(uuid::Uuid, attome_security::ownership::LeaverRule)> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| {
            cooked.get::<serde_json::Value>(attome_model::kinds::ENTITY_SETTINGS.0, key)
        })
        .filter_map(|doc| attome_model::kinds::entity_settings::leaver(&doc))
        .filter_map(|(entity, rule)| {
            attome_security::ownership::LeaverRule::parse(&rule).map(|r| (entity, r))
        })
        .collect();
    attome_security::ownership::install_leavers(leavers);
    // A31-T4: who owns what an agent creates, per entity.
    let agent_owners: Vec<(uuid::Uuid, attome_security::ownership::AgentOwner)> = snapshot
        .manifest
        .artefacts
        .keys()
        .filter(|key| key.starts_with(&prefix))
        .filter_map(|key| {
            cooked.get::<serde_json::Value>(attome_model::kinds::ENTITY_SETTINGS.0, key)
        })
        .filter_map(|doc| attome_model::kinds::entity_settings::agent_owner(&doc))
        .filter_map(|(entity, rule)| {
            attome_security::ownership::AgentOwner::parse(&rule).map(|r| (entity, r))
        })
        .collect();
    attome_security::ownership::install_agent_owners(agent_owners);
    tracing::info!(owned, "entity ownership models loaded");
    match attome_security::parent_access::resolve(db, &pairs).await {
        Ok(links) => {
            let parent_controlled = links.len();
            attome_security::parent_access::install(links);
            tracing::info!(parent_controlled, "controlled-by-parent entities loaded");
        }
        Err(error) => tracing::error!(
            %error,
            "could not load controlled-by-parent entities; the previous set stays until the next load"
        ),
    }
}

fn kind(name: &str) -> Result<&'static Arc<dyn Kind>, AppError> {
    kinds().get(name).ok_or(AppError::NotFound)
}

#[derive(Serialize, ToSchema)]
pub(crate) struct KindView {
    name: String,
    schema_version: u32,
    description: String,
    /// The JSON Schema of the kind's documents.
    #[schema(value_type = Object)]
    json_schema: Value,
    /// How many objects of the kind there are.
    object_count: i64,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ObjectSummaryView {
    id: Uuid,
    name: String,
    app: String,
    owner_layer: String,
    version_no: i64,
    state: String,
    content_hash: String,
    /// The entity it is about, by its logical name; absent for one about none.
    #[serde(skip_serializing_if = "Option::is_none")]
    entity: Option<String>,
    /// What people read as its name, where that is not `name`: a page's
    /// title, a component's label, an app's name.
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title_ar: Option<String>,
    /// An app's icon, as whole class names.
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    /// Where a page is used: `app_home`, `workspace`, `custom`, `record` or
    /// `portal`.
    #[serde(skip_serializing_if = "Option::is_none")]
    page_type: Option<String>,
    /// Who a page is for, where it says so: `public`, `portal` or `internal`.
    #[serde(skip_serializing_if = "Option::is_none")]
    audience: Option<String>,
    /// When its newest version was last saved.
    changed_at: DateTime<Utc>,
    /// Whether a version of it is in use; the newest may be a draft over it.
    published: bool,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ObjectVersionView {
    id: Uuid,
    kind: String,
    name: String,
    /// The app it came with; `customer` for the deployment's own.
    app: String,
    owner_layer: String,
    version_no: i64,
    kind_schema_version: i32,
    state: String,
    #[schema(value_type = Object)]
    doc: Value,
    content_hash: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct VersionSummaryView {
    version_no: i64,
    state: String,
    content_hash: String,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct PatchOpView {
    op: String,
    path: String,
    #[schema(value_type = Option<Object>)]
    value: Option<Value>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ReferenceView {
    from_kind: String,
    from_ref: Uuid,
    to: String,
    mode: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct IssueView {
    path: String,
    code: String,
    message: String,
}

impl From<&Issue> for IssueView {
    fn from(issue: &Issue) -> Self {
        Self {
            path: issue.path.clone(),
            code: issue.code.to_owned(),
            message: issue.message.clone(),
        }
    }
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ModelValidateResponse {
    valid: bool,
    issues: Vec<IssueView>,
    /// B22-T2: accessibility findings with their fixes (a form's or a page's
    /// labels, order and contrast). They do not stop a publish.
    warnings: Vec<String>,
    /// T7-T2: with `run_tests`, the customer tests the object can affect and
    /// how they ran (blocking ones stop a publish while the guard is on).
    tests: Vec<attome_records::customer_tests::AffectedTestResult>,
    /// T1-T4: performance findings with their fixes (a form's fields and
    /// related lists, a page's data-loading components).
    performance: Vec<String>,
    /// T1-T4: `block` when the accessibility and performance findings
    /// above would refuse a publish (`model.publish.quality_gate`), else
    /// `warn`.
    quality_gate: String,
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct ValidateRequest {
    /// The document to check, as it would be saved.
    #[schema(value_type = Object)]
    doc: Value,
    /// T7-T2: also run the customer tests the object can affect.
    #[serde(default)]
    run_tests: bool,
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct CommandsRequest {
    /// The content hash of the document the commands were made against; empty
    /// for an object that does not exist yet.
    base_hash: String,
    /// The object's name; required when it does not exist yet. For one that
    /// exists, another name than its own renames it, which only an object of
    /// the deployment allows: packs and the platform find theirs by name.
    name: Option<String>,
    /// `add`, `remove`, `move` and `set` edits, applied in order.
    #[schema(value_type = Vec<Object>)]
    commands: Vec<Value>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct CommandsResponse {
    id: Uuid,
    version_no: i64,
    content_hash: String,
    /// References to objects that do not exist; they do not block the draft.
    issues: Vec<IssueView>,
}

#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct DiffQuery {
    /// The older version.
    from: i64,
    /// The newer version.
    to: i64,
}

fn object_ref(kind: &dyn Kind, id: Uuid) -> ObjectRef {
    ObjectRef {
        kind: kind.name(),
        id: ObjectId(id),
    }
}

/// List metadata kinds
///
/// Lists every registered kind.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/kinds",
    tag = "admin",
    responses(
        (status = 200, description = "Every kind, by name", body = PaginatedResponse<KindView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_kinds(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
) -> Result<Json<PaginatedResponse<KindView>>, AppError> {
    let counts = store::count_objects(&state.base.db).await?;
    let items: Vec<KindView> = kinds()
        .iter()
        .map(|kind| KindView {
            name: kind.name().as_str().to_owned(),
            schema_version: kind.schema_version(),
            description: kind.agent_tool_description().to_owned(),
            json_schema: kind.json_schema(),
            object_count: counts.get(kind.name().as_str()).copied().unwrap_or(0),
        })
        .collect();
    let total = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(Json(PaginatedResponse {
        items,
        total,
        page: 1,
        page_size: total.max(1),
        warnings: Vec::new(),
    }))
}

/// List a kind's objects
///
/// Lists the objects of one kind.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), OnePageQuery),
    responses(
        (status = 200, description = "The kind's objects, by name", body = PaginatedResponse<ObjectSummaryView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_objects(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(kind_name): Path<String>,
    Query(page): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<ObjectSummaryView>>, AppError> {
    let kind = kind(&kind_name)?;
    let page = store::list_objects(&state.base.db, kind.name().as_str(), &page).await?;
    let entities = state.entities.load();
    Ok(Json(PaginatedResponse {
        items: page
            .items
            .into_iter()
            .map(|o| ObjectSummaryView {
                entity: o
                    .entity
                    .as_deref()
                    .and_then(|named| match Uuid::parse_str(named) {
                        Ok(id) => entities.get_by_id(id),
                        Err(_) => entities.get(named),
                    })
                    .map(|meta| meta.logicalname.clone()),
                title: o.title,
                title_ar: o.title_ar,
                icon: o.icon,
                page_type: o.page_type,
                audience: o.audience,
                changed_at: o.changed_at,
                published: o.published,
                id: o.id,
                name: o.name,
                app: o.app,
                owner_layer: o.owner_layer,
                version_no: o.version_no,
                state: o.state,
                content_hash: o.content_hash,
            })
            .collect(),
        total: page.total,
        page: page.page,
        page_size: page.page_size,
        warnings: Vec::new(),
    }))
}

fn version_view(v: store::ObjectVersion) -> ObjectVersionView {
    ObjectVersionView {
        id: v.object_id,
        kind: v.kind,
        name: v.name,
        app: v.app,
        owner_layer: v.owner_layer,
        version_no: v.version_no,
        kind_schema_version: v.kind_schema_version,
        state: v.state,
        doc: v.doc,
        content_hash: v.content_hash,
        created_at: v.created_at,
    }
}

async fn read_checked(
    state: &EngineState,
    kind_name: &str,
    id: Uuid,
    at: Option<i64>,
) -> Result<store::ObjectVersion, AppError> {
    let kind = kind(kind_name)?;
    let version = store::read(&state.base.db, id, at).await?;
    if version.kind != kind.name().as_str() {
        return Err(AppError::NotFound);
    }
    Ok(version)
}

/// Read a metadata object
///
/// Reads an object's newest version (its draft, when it has one).
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}/{id}",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id")),
    responses(
        (status = 200, description = "The newest version", body = ObjectVersionView),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind or object", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_object(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
) -> Result<Json<ObjectVersionView>, AppError> {
    Ok(Json(version_view(
        read_checked(&state, &kind_name, id, None).await?,
    )))
}

/// Read an object version
///
/// Reads one version of an object.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}/{id}/versions/{version}",
    operation_id = "get_model_version",
    tag = "admin",
    params(
        ("kind" = String, Path, description = "Kind name"),
        ("id" = Uuid, Path, description = "Object id"),
        ("version" = i64, Path, description = "Version number"),
    ),
    responses(
        (status = 200, description = "That version", body = ObjectVersionView),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind, object or version", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_version(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id, version)): Path<(String, Uuid, i64)>,
) -> Result<Json<ObjectVersionView>, AppError> {
    Ok(Json(version_view(
        read_checked(&state, &kind_name, id, Some(version)).await?,
    )))
}

/// An object's versions
///
/// Lists an object's versions, newest first.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}/{id}/history",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id"), OnePageQuery),
    responses(
        (status = 200, description = "Versions, newest first", body = PaginatedResponse<VersionSummaryView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind or object", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_history(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
    Query(page): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<VersionSummaryView>>, AppError> {
    read_checked(&state, &kind_name, id, None).await?;
    let page = store::history(&state.base.db, id, &page).await?;
    Ok(Json(PaginatedResponse {
        items: page
            .items
            .into_iter()
            .map(|v| VersionSummaryView {
                version_no: v.version_no,
                state: v.state,
                content_hash: v.content_hash,
                created_by: v.created_by,
                created_at: v.created_at,
            })
            .collect(),
        total: page.total,
        page: page.page,
        page_size: page.page_size,
        warnings: Vec::new(),
    }))
}

/// Diff two object versions
///
/// The RFC 6902 operations from one version to another.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}/{id}/diff",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id"), DiffQuery),
    responses(
        (status = 200, description = "The operations, in order", body = PaginatedResponse<PatchOpView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind, object or version", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_diff(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
    Query(query): Query<DiffQuery>,
) -> Result<Json<PaginatedResponse<PatchOpView>>, AppError> {
    read_checked(&state, &kind_name, id, None).await?;
    let ops = store::diff(&state.base.db, id, query.from, query.to).await?;
    let items: Vec<PatchOpView> = ops
        .into_iter()
        .map(|op| PatchOpView {
            op: op.op.to_owned(),
            path: op.path,
            value: op.value,
        })
        .collect();
    let total = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(Json(PaginatedResponse {
        items,
        total,
        page: 1,
        page_size: total.max(1),
        warnings: Vec::new(),
    }))
}

/// An object's references
///
/// The references an object makes.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}/{id}/references",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id"), OnePageQuery),
    responses(
        (status = 200, description = "Outgoing references", body = PaginatedResponse<ReferenceView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind or object", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn get_references(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
    Query(page): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<ReferenceView>>, AppError> {
    read_checked(&state, &kind_name, id, None).await?;
    let source = object_ref(kind(&kind_name)?.as_ref(), id);
    let page = attome_model::references::references_out(&state.base.db, &source, &page).await?;
    Ok(Json(PaginatedResponse {
        items: page
            .items
            .into_iter()
            .map(|r| ReferenceView {
                from_kind: r.from_kind,
                from_ref: r.from_ref,
                to: if r.to_attribute.is_empty() {
                    r.to_entity
                } else {
                    format!("{}.{}", r.to_entity, r.to_attribute)
                },
                mode: r.mode,
                created_at: r.created_at,
            })
            .collect(),
        total: page.total,
        page: page.page,
        page_size: page.page_size,
        warnings: Vec::new(),
    }))
}

/// Validate an object
///
/// Checks a document as it would be saved, without saving it.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/{kind}/{id}/validate",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id")),
    request_body = ValidateRequest,
    responses(
        (status = 200, description = "Whether it is valid, and every issue", body = ModelValidateResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(attome_audit::security::ExemptReason::ReadOnly, None, "checks a document and writes nothing")))),
)]
async fn validate(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
    Json(request): Json<ValidateRequest>,
) -> Result<Json<ModelValidateResponse>, AppError> {
    let kind = kind(&kind_name)?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let issues =
        attome_model::validate::validate_save(&mut tx, kinds(), kind.as_ref(), &request.doc)
            .await?;
    tx.rollback().await.map_err(AppError::internal)?;
    let tests = if request.run_tests {
        let name = attome_model::store::read(&state.base.db, id, None)
            .await
            .ok()
            .map(|o| o.name);
        let impact = attome_records::customer_tests::publish_impact(
            &state.base.db,
            kind.name().as_str(),
            id,
            name.as_deref(),
        )
        .await?;
        attome_records::customer_tests::run_affected(&state, &ctx, &impact).await?
    } else {
        Vec::new()
    };
    Ok(Json(ModelValidateResponse {
        valid: issues.is_empty(),
        issues: issues.iter().map(IssueView::from).collect(),
        warnings: a11y_warnings(kind.name().as_str(), &request.doc),
        tests,
        performance: perf_warnings(kind.name().as_str(), &request.doc),
        quality_gate: if quality_gate_blocks(&state) {
            "block"
        } else {
            "warn"
        }
        .to_owned(),
    }))
}

/// AA14-T9: the planner cost above which a view's preview warns that it is
/// slow: reading every row its query matches, on this deployment's data. The
/// same scale as the run-time ceiling a list page is held to
/// (`query_exec`'s 100,000), here for the whole result a total, a sort or an
/// export reads.
pub const VIEW_COST_WARNING: f64 = 100_000.0;

/// AA14-T9: the warning a slow view's publish preview shows, from its query
/// planned against the current data (nothing runs). None when the view names
/// no query, its query has no SQL, or it is under [`VIEW_COST_WARNING`]; a
/// plan that cannot be made is a warning too, never a failed preview.
async fn view_cost_warning(state: &EngineState, doc: &Value) -> Option<String> {
    let query_id = doc["query"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())?;
    match attome_records::query_admin::full_read_estimate(
        &state.base.db,
        &state.base.db_readonly,
        query_id,
    )
    .await
    {
        Ok(Some((cost, rows))) => view_cost_message(cost, rows),
        Ok(None) => None,
        Err(error) => {
            tracing::warn!(%query_id, %error, "view publish preview: the query's cost could not be estimated");
            Some("This view's query could not be planned, so its cost is unknown.".to_owned())
        }
    }
}

/// The slow-view warning for a plan of `cost` reading about `rows` rows. Pure.
fn view_cost_message(cost: f64, rows: i64) -> Option<String> {
    (cost > VIEW_COST_WARNING).then(|| {
        format!(
            "This view reads about {rows} rows on this deployment's data (planner cost {cost:.0}, above {VIEW_COST_WARNING:.0}): its total, sort and export will be slow. Narrow its query, or index the fields it filters and sorts on."
        )
    })
}

/// T1-T4: the performance findings of a form or page document, one line
/// each with its fix.
fn perf_warnings(kind: &str, doc: &serde_json::Value) -> Vec<String> {
    attome_model::perf::check(kind, doc)
        .iter()
        .map(attome_model::perf::PerfFinding::as_warning)
        .collect()
}

/// T1-T4: the setting that makes accessibility and performance findings
/// refuse a publish.
const QUALITY_GATE_SETTING: &str = "model.publish.quality_gate";

/// Whether accessibility and performance findings refuse a publish here.
fn quality_gate_blocks(state: &EngineState) -> bool {
    let Some(descriptor) = attome_core::setting_registry().get(QUALITY_GATE_SETTING) else {
        return false;
    };
    let (value, _) = state.settings.load().resolve(descriptor, None, None);
    value.as_str() == Some("block")
}

/// B22-T2: the accessibility findings of a form or page document, one line
/// each with its fix.
fn a11y_warnings(kind: &str, doc: &serde_json::Value) -> Vec<String> {
    attome_model::a11y::check(kind, doc)
        .iter()
        .map(attome_model::a11y::A11yFinding::as_warning)
        .collect()
}

/// Edit an object's draft
///
/// Applies edit commands to an object's draft (creating the object on its
/// first edit) and saves it.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/{kind}/{id}/commands",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id")),
    request_body = CommandsRequest,
    responses(
        (status = 200, description = "The saved draft", body = CommandsResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind, or no such object for a non-empty base hash", body = ErrorResponse),
        (status = 409, description = "The draft changed since base_hash, or another save is in progress", body = ErrorResponse),
        (status = 422, description = "A command or the resulting document is invalid", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn apply_commands(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
    Json(request): Json<CommandsRequest>,
) -> Result<Json<CommandsResponse>, AppError> {
    crate::workspace::build_tools::require_authoring_open(&state).await?;
    let kind = kind(&kind_name)?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    if let Some(name) = &request.name {
        store::rename(&mut tx, kind.name().as_str(), id, name).await?;
    }
    let edited = attome_metadata::model_edit::edit(
        &state.base.db,
        &mut tx,
        kind.as_ref(),
        attome_metadata::model_edit::EditRequest {
            id,
            base_hash: request.base_hash,
            name: request.name,
            commands: request.commands,
        },
        Some(ctx.user_id),
    )
    .await?;
    let (name, saved) = (edited.name, edited.saved);
    write_security_event(
        &mut tx,
        &audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "metadata_object",
            Some(id),
        )
        .named("model.commands")
        .comment(format!(
            "{} `{name}` draft v{}: {} command(s)",
            kind.name(),
            saved.version_no,
            edited.commands
        )),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(Json(CommandsResponse {
        id,
        version_no: saved.version_no,
        content_hash: saved.content_hash,
        issues: saved.issues.iter().map(IssueView::from).collect(),
    }))
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ModelPublishResponse {
    id: Uuid,
    version_no: i64,
    /// Reasons to look again that did not stop the publish, such as an eval
    /// suite whose score fell (N23-T2). Empty when there are none.
    warnings: Vec<String>,
}

/// G14-T1: applies the changeset that creates (or extends) a survey's
/// response entity. The same survey content gives the same changeset id and
/// keeps its sequence number, so publishing it again applies nothing.
async fn provision_survey(state: &EngineState, id: Uuid, doc: &Value) -> Result<(), AppError> {
    use attome_model::kinds::survey;
    let db = &state.base.db;
    let entity = survey::response_entity_of(doc)
        .ok_or_else(|| AppError::Validation("response_entity: required".into()))?;
    let change = survey::changeset_id(id, doc);
    let earlier: Option<i32> =
        sqlx::query_scalar("SELECT seq FROM changeset_apply WHERE changeset_id = $1 LIMIT 1")
            .bind(change)
            .fetch_optional(db)
            .await
            .map_err(AppError::internal)?;
    let seq = match earlier {
        Some(seq) => seq,
        None => {
            let last: Option<i32> = sqlx::query_scalar(
                "SELECT max(seq) FROM changeset_apply WHERE layer = 'project' AND scope = $1",
            )
            .bind(survey::scope_of(entity))
            .fetch_one(db)
            .await
            .map_err(AppError::internal)?;
            last.unwrap_or(0) + 1
        }
    };
    let document = survey::changeset_for(id, doc, seq);
    crate::changeset::boot::apply_generated_document(state, &document).await
}

/// A6-T1: the dependency's rules, as one changeset in its own scope: a rule
/// per controlling value and a default, and the rules of values the last
/// published version had and this one dropped, switched off. The same
/// content gives the same changeset id and keeps its sequence number.
async fn provision_dependency(state: &EngineState, id: Uuid, doc: &Value) -> Result<(), AppError> {
    use attome_model::kinds::dependency;
    let db = &state.base.db;
    let previous = match attome_model::store::read_published(db, id).await {
        Ok(version) => dependency::controlling_values(&version.doc),
        Err(AppError::NotFound) => Vec::new(),
        Err(other) => return Err(other),
    };
    let now = dependency::controlling_values(doc);
    let retired: Vec<String> = previous.into_iter().filter(|c| !now.contains(c)).collect();
    let change = dependency::changeset_id(id, doc, &retired);
    let earlier: Option<i32> =
        sqlx::query_scalar("SELECT seq FROM changeset_apply WHERE changeset_id = $1 LIMIT 1")
            .bind(change)
            .fetch_optional(db)
            .await
            .map_err(AppError::internal)?;
    let seq = match earlier {
        Some(seq) => seq,
        None => {
            let last: Option<i32> = sqlx::query_scalar(
                "SELECT max(seq) FROM changeset_apply WHERE layer = 'project' AND scope = $1",
            )
            .bind(dependency::scope_of(id))
            .fetch_one(db)
            .await
            .map_err(AppError::internal)?;
            last.unwrap_or(0) + 1
        }
    };
    let document = dependency::changeset_for(id, doc, &retired, seq);
    crate::changeset::boot::apply_generated_document(state, &document).await
}

/// The gates a document passes before it goes live: a publish and a
/// changeset's `upsert_model_object` share them. Answers what they warn
/// about. `actor` is `None` for a definition the platform itself applies.
pub(crate) async fn publish_checks(
    state: &EngineState,
    actor: Option<Uuid>,
    kind: &dyn Kind,
    id: Uuid,
    doc: &Value,
) -> Result<Vec<String>, AppError> {
    let name = kind.name();
    // N23-T2: an agent or prompt publishes only while its eval suites' newest
    // runs pass every safety case.
    let gate = attome_ai::publish_gate::check(&state.base.db, name.as_str(), id).await?;
    if !gate.blocked.is_empty() {
        return Err(AppError::Validation(gate.blocked.join("; ")));
    }
    // AH7-T3: an agent publishes only when its permission test passes, run
    // as the publisher under the policy its draft names.
    if let Some(actor) = actor
        && name == attome_model::kinds::agent::AGENT
    {
        attome_ai::agent_activation::check_publish(state, actor, doc).await?;
    }
    // B22-T2, T1-T4: a form's or page's accessibility and performance
    // findings warn, or refuse the publish under `model.publish.quality_gate`.
    let mut warnings = gate.warnings;
    if matches!(name.as_str(), "form" | "page") {
        let mut quality = a11y_warnings(name.as_str(), doc);
        quality.extend(perf_warnings(name.as_str(), doc));
        if !quality.is_empty() && quality_gate_blocks(state) {
            return Err(AppError::Validation(format!(
                "the quality gate refuses this publish: {}",
                quality.join("; ")
            )));
        }
        warnings.extend(quality);
    }
    Ok(warnings)
}

/// What a document needs in place before it goes live; a publish refused
/// after this leaves only empty, unused structure behind. Boxed: a survey and
/// a dependency apply a changeset, and a changeset may publish documents.
pub(crate) fn provision_for_publish<'a>(
    state: &'a EngineState,
    kind: &'a dyn Kind,
    id: Uuid,
    doc: &'a Value,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), AppError>> + Send + 'a>> {
    use attome_model::kinds;
    Box::pin(async move {
        let name = kind.name();
        if name == kinds::RECORD_TYPE {
            // A27-T1: an entity's first record type gives its table the
            // `record_type` column.
            if let Some(entity) = kinds::record_type::entity_of(doc) {
                attome_metadata::provision::record_type::ensure_column(&state.base.db, entity)
                    .await?;
            }
        } else if name == kinds::STAGE_PROCESS {
            // M7-T1: an entity's first stage process gives its table the
            // `stage` and `stage_entered_at` columns.
            if let Some(entity) = kinds::stage_process::entity_of(doc) {
                attome_metadata::provision::stage_process::ensure_columns(&state.base.db, entity)
                    .await?;
            }
        } else if name == kinds::DEPENDENCY {
            // A6-T1: a dependency's allowed-values rules.
            provision_dependency(state, id, doc).await?;
        } else if name == kinds::SURVEY {
            // G14-T1: a survey's response entity.
            provision_survey(state, id, doc).await?;
        }
        Ok(())
    })
}

/// AD8-T1: what publishing an object's open draft would change, in one
/// report: the changes against what is published, the publish checks it
/// fails now, the objects that read it, the entities and flows its customer
/// tests watch, the publish gates' refusals and warnings, and whether it
/// changes access.
#[derive(Debug, Serialize, ToSchema)]
pub struct PublishImpactReport {
    pub kind: String,
    pub id: Uuid,
    /// The draft's version, or the newest version when nothing is open.
    pub version_no: i64,
    /// Whether a draft is open; without one a publish answers 404.
    pub has_draft: bool,
    /// RFC 6902 operations from the published document to the draft's (on a
    /// first publish, one `replace` of the whole document).
    #[schema(value_type = Vec<Object>)]
    pub changes: Value,
    /// The publish checks the draft fails now, `{path, code, message}`;
    /// empty when they pass.
    #[schema(value_type = Vec<Object>)]
    pub issues: Value,
    /// Objects that read this one (the reference graph), at most
    /// [`IMPACT_DEPENDENTS`].
    #[schema(value_type = Vec<Object>)]
    pub dependents: Value,
    /// How many objects read it.
    pub dependents_total: i64,
    /// The choice fields that take their values from it, for an option set.
    pub fields: Vec<ImpactField>,
    /// The entities and flows a customer test touching them would see change.
    pub affected_entities: Vec<String>,
    pub affected_flows: Vec<String>,
    /// Why a publish would be refused now (an eval suite, the quality gate).
    pub blocked: Vec<String>,
    /// What a publish would warn about.
    pub warnings: Vec<String>,
    /// The object decides access: a sharing rule or an agent.
    pub security_change: bool,
}

/// A choice field that takes its values from an option set.
#[derive(Debug, Serialize, ToSchema)]
pub struct ImpactField {
    pub entity: String,
    pub field: String,
}

/// Most dependents one impact report lists.
pub const IMPACT_DEPENDENTS: i64 = 200;

/// Kinds whose publish changes who may read or do what.
const SECURITY_KINDS: [&str; 2] = ["sharing_rule", "agent"];

/// The publish checks' issues as `{path, code, message}`. Pure.
fn issues_json(issues: &[Issue]) -> Value {
    Value::Array(
        issues
            .iter()
            .map(|i| serde_json::json!({ "path": i.path, "code": i.code, "message": i.message }))
            .collect(),
    )
}

/// An object's publish impact
///
/// AD8-T1: what publishing the object's open draft would change, in one
/// report, without publishing anything: the diff against the published
/// version, the publish checks it fails, the objects that read it, what its
/// customer tests watch, the gates' refusals and warnings, and whether it
/// changes access.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/{kind}/{id}/impact",
    operation_id = "model_publish_impact",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id")),
    responses(
        (status = 200, description = "The impact report", body = PublishImpactReport),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind or object", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn publish_impact_report(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path((kind_name, id)): Path<(String, Uuid)>,
) -> Result<Json<PublishImpactReport>, AppError> {
    let kind = kind(&kind_name)?;
    let newest = read_checked(&state, &kind_name, id, None).await?;
    let published = match store::read_published(&state.base.db, id).await {
        Ok(published) => Some(published),
        Err(AppError::NotFound) => None,
        Err(e) => return Err(e),
    };
    let has_draft = newest.state == "draft";
    let changes = store::json_diff(
        &published.as_ref().map_or(Value::Null, |p| p.doc.clone()),
        &newest.doc,
    );
    // The publish checks, in a transaction that writes nothing.
    let issues = {
        let mut tx = attome_db::tx::begin(&state.base.db).await?;
        let issues =
            attome_model::validate::validate_save(&mut tx, kinds(), kind.as_ref(), &newest.doc)
                .await?;
        drop(tx);
        issues
    };
    let dependents = attome_model::references::references_in(
        &state.base.db,
        &object_ref(kind.as_ref(), id),
        &OnePageQuery {
            page: Some(1),
            page_size: Some(IMPACT_DEPENDENTS),
        },
    )
    .await?;
    let impact = attome_records::customer_tests::publish_impact(
        &state.base.db,
        kind.name().as_str(),
        id,
        Some(newest.name.as_str()),
    )
    .await?;
    let fields = if kind.name() == attome_model::kinds::OPTION_SET {
        option_merge::fields_of(&state.base.db, &newest.name)
            .await?
            .into_iter()
            .map(|f| ImpactField {
                entity: f.entity,
                field: f.field,
            })
            .collect()
    } else {
        Vec::new()
    };
    let gate = attome_ai::publish_gate::check(&state.base.db, kind.name().as_str(), id).await?;
    let mut blocked = gate.blocked;
    let mut warnings = gate.warnings;
    if kind.name() == attome_model::kinds::VIEW {
        warnings.extend(view_cost_warning(&state, &newest.doc).await);
    }
    if matches!(kind.name().as_str(), "form" | "page") {
        let mut quality = a11y_warnings(kind.name().as_str(), &newest.doc);
        quality.extend(perf_warnings(kind.name().as_str(), &newest.doc));
        if !quality.is_empty() && quality_gate_blocks(&state) {
            blocked.extend(quality);
        } else {
            warnings.extend(quality);
        }
    }
    Ok(Json(PublishImpactReport {
        kind: kind.name().as_str().to_owned(),
        id,
        version_no: newest.version_no,
        has_draft,
        changes: serde_json::to_value(&changes).map_err(AppError::internal)?,
        issues: issues_json(&issues),
        dependents: serde_json::to_value(&dependents.items).map_err(AppError::internal)?,
        dependents_total: dependents.total,
        fields,
        affected_entities: impact.entities.into_iter().collect(),
        affected_flows: impact.flows.into_iter().collect(),
        blocked,
        warnings,
        security_change: SECURITY_KINDS.contains(&kind.name().as_str()),
    }))
}

/// Publish an object
///
/// Publishes an object's open draft once it passes the publish checks, and
/// refreshes the cooked metadata.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/{kind}/{id}/publish",
    operation_id = "publish_model_object",
    tag = "admin",
    params(("kind" = String, Path, description = "Kind name"), ("id" = Uuid, Path, description = "Object id")),
    responses(
        (status = 200, description = "Published", body = ModelPublishResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such kind, or no open draft", body = ErrorResponse),
        (status = 409, description = "Another save is in progress", body = ErrorResponse),
        (status = 422, description = "The draft fails the publish checks, an eval suite's newest run fails a safety case (the issues are listed), an agent's permission test fails (the failing cases are listed), or customer_tests_failed (blocking customer tests failed while customer_tests.require_pass_before_publish is on)", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn publish(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    recording: RecordingCtx,
    Path((kind_name, id)): Path<(String, Uuid)>,
) -> Result<Json<ModelPublishResponse>, AppError> {
    crate::workspace::build_tools::require_authoring_open(&state).await?;
    recording.preflight(&state.base.db).await?;
    let kind = kind(&kind_name)?;
    // An object with no version at all is a 404 here; one with no open draft,
    // in the publish below.
    let draft = attome_model::store::read(&state.base.db, id, None).await?;
    let warnings = publish_checks(&state, Some(ctx.user_id), kind.as_ref(), id, &draft.doc).await?;
    // Z15-T14, T7-T2: with the guard on, the blocking customer tests this
    // object can affect (by the L5 reference graph) pass first.
    let impact = attome_records::customer_tests::publish_impact(
        &state.base.db,
        kind.name().as_str(),
        id,
        Some(draft.name.as_str()),
    )
    .await?;
    attome_records::customer_tests::publish_guard_for(&state, &ctx, &impact).await?;
    provision_for_publish(&state, kind.as_ref(), id, &draft.doc).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let published = attome_model::publish::publish(
        &mut tx,
        kinds(),
        &attome_model::validate::CrossChecks::default(),
        kind.as_ref(),
        id,
    )
    .await?;
    write_security_event(
        &mut tx,
        &audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "metadata_object",
            Some(id),
        )
        .named("model.publish")
        .comment(format!(
            "{} published v{}",
            kind.name(),
            published.version_no
        )),
    )
    .await?;
    crate::bundle::model_objects::record_published(&mut tx, &recording, id).await?;
    attome_db::tx::commit(tx).await?;
    refresh_cooked(&state).await?;
    // L4-T2: the catalog index follows the published metadata; a failure is
    // logged and the next scheduled rebuild catches up.
    if let Err(error) = crate::catalog_index::rebuild_assets(&state).await {
        tracing::warn!(%error, "catalog asset index not rebuilt after publish");
    }
    Ok(Json(ModelPublishResponse {
        id,
        version_no: published.version_no,
        warnings,
    }))
}

/// A form's cooked plan, as the cooker wrote it.
#[derive(Deserialize)]
struct CookedForm {
    entity: Uuid,
    name: String,
    sections: Vec<CookedSection>,
    #[serde(default)]
    form_kind: Option<String>,
    #[serde(default)]
    tabs: Vec<CookedTab>,
    /// Who and which records the form is for; absent for everyone.
    #[serde(default)]
    targeting: Option<Value>,
}

#[derive(Deserialize)]
struct CookedSection {
    label: String,
    #[serde(default)]
    label_ar: Option<String>,
    fields: Vec<Uuid>,
    #[serde(default)]
    columns: Option<u8>,
    /// D24-T11: `always` (absent) or `any_filled`.
    #[serde(default)]
    visible_when: Option<String>,
    #[serde(default)]
    folded: bool,
    #[serde(default)]
    related: Vec<CookedRelated>,
}

/// A list of the records that point at the one on the form.
#[derive(Deserialize)]
struct CookedRelated {
    entity: Uuid,
    /// The lookup the list follows; absent when the form leaves it to the entity.
    #[serde(default)]
    via: Option<Uuid>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    label_ar: Option<String>,
    /// Its columns; empty for the ones its entity's list has.
    #[serde(default)]
    fields: Vec<Uuid>,
    /// Typed in the form and saved with it.
    #[serde(default)]
    editable: bool,
    /// Attributes of the form's record shown under the list.
    #[serde(default)]
    totals: Vec<Uuid>,
}

#[derive(Deserialize)]
struct CookedTab {
    label: String,
    #[serde(default)]
    label_ar: Option<String>,
    sections: usize,
}

/// A label somebody wrote; a blank one is none.
fn written(label: Option<&String>) -> Option<String> {
    label.filter(|text| !text.trim().is_empty()).cloned()
}

#[derive(Serialize, ToSchema)]
pub(crate) struct FormPlan {
    id: Uuid,
    name: String,
    /// The entity's logical name, as the record API addresses it.
    entity: String,
    /// A12-T2: `main`, `quick_create`, `quick_view` or `card`.
    form_kind: String,
    sections: Vec<FormPlanSection>,
    /// A12-T2: the tabs, in order, each holding the next `sections` of
    /// `sections`; empty for a form without tabs.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tabs: Vec<FormPlanTab>,
}

/// A12-T2: one tab of a form.
#[derive(Serialize, ToSchema)]
pub(crate) struct FormPlanTab {
    label: String,
    /// What it is called in Arabic; absent when `label` serves both.
    #[serde(skip_serializing_if = "Option::is_none")]
    label_ar: Option<String>,
    /// How many of the plan's sections, after the previous tabs', it holds.
    sections: usize,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct FormPlanSection {
    label: String,
    /// What it is called in Arabic; absent when `label` serves both.
    #[serde(skip_serializing_if = "Option::is_none")]
    label_ar: Option<String>,
    /// A12-T2: the columns its fields are laid out in, 1 to 4.
    columns: u8,
    /// D24-T11: `any_filled` when the section is shown only while one of its
    /// fields has a value; absent when it is always shown.
    #[serde(skip_serializing_if = "Option::is_none")]
    visible_when: Option<String>,
    /// Its name alone shows until somebody opens it. Absent when it does not.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    folded: bool,
    fields: Vec<FormPlanField>,
    /// The lists of related records under its fields.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    related: Vec<FormPlanRelated>,
}

/// A list of the records that point at the one on the form.
#[derive(Serialize, ToSchema)]
pub(crate) struct FormPlanRelated {
    /// The listed records' entity, by its logical name.
    entity: String,
    /// The lookup of that entity that holds the form's record.
    via: String,
    /// What the list is called; absent when it is called what the entity is.
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    /// What it is called in Arabic; absent when `label` serves both.
    #[serde(skip_serializing_if = "Option::is_none")]
    label_ar: Option<String>,
    /// The attributes of its records it shows, in order, by logical name;
    /// absent for the columns their entity's list has.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    fields: Vec<String>,
    /// Its records are typed in the form and saved with it. Absent when they
    /// are not, or when the caller may not add and change them.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    editable: bool,
    /// The attributes of the form's own record shown under it, by logical
    /// name, the last one its sum.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    totals: Vec<String>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct FormPlanField {
    /// The attribute's logical name: the key of its value in a record.
    attribute: String,
    label: String,
    /// The attribute's field type number.
    field_type: i32,
    required: bool,
    /// An AI attribute (N11-T1): `record.ai_field` can suggest its value.
    ai: bool,
    /// A12-T2: the caller may not change it (a field-write grant it lacks,
    /// or a value it sees only masked); the form shows it disabled.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    read_only: bool,
    /// A12-T2: its value reaches the caller masked.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    masked: bool,
}

/// The lookup a related list follows to the form's record: the one the form
/// names, else the one called after the record's entity (`account_ref`), else
/// the first by name. `None` when the listed entity has no such lookup. Pure.
fn followed_lookup<'a>(
    attrs: &'a [AttrInfo],
    target: Uuid,
    target_name: &str,
    named: Option<&str>,
) -> Option<&'a AttrInfo> {
    let mut lookups: Vec<&AttrInfo> = attrs
        .iter()
        .filter(|attr| attr.lookup_entity_ref == Some(target))
        .collect();
    lookups.sort_by(|a, b| a.logicalname.cmp(&b.logicalname));
    match named {
        Some(named) => lookups.into_iter().find(|attr| attr.logicalname == named),
        None => {
            let own = format!("{target_name}_ref");
            lookups
                .iter()
                .find(|attr| attr.logicalname == own)
                .or(lookups.first())
                .copied()
        }
    }
}

#[derive(sqlx::FromRow)]
struct AttributeRow {
    id: Uuid,
    logicalname: String,
    name: Option<String>,
    field_type: Option<i32>,
    required: Option<bool>,
    ai: Option<bool>,
}

/// A form's render plan
///
/// The render plan of a published form: its sections and, for each field,
/// the attribute's logical name, label, type and whether it is required.
/// The form comes from the cooked registry in memory; the attribute details
/// from one bounded query (a form holds at most 400 fields). A12-T2: with its
/// kind, its tabs and each section's columns, for a caller who may read the
/// entity's records; a field the caller may not read is left out, and one
/// it may not change, or sees only masked, is marked read-only. A section's
/// lists of related records name the lookup each one follows; a list of
/// records the caller may not read is left out, and so are the columns and
/// totals of a list the caller may not read.
#[utoipa::path(
    get,
    path = "/api/v1/model/forms/{id}/plan",
    tag = "model",
    params(
        ("id" = Uuid, Path, description = "Form id"),
        ("If-None-Match" = Option<String>, Header, description = "The ETag of a plan the client holds"),
    ),
    responses(
        (status = 200, description = "The form's render plan, with a content ETag", body = FormPlan),
        (status = 304, description = "Unchanged since the ETag in If-None-Match"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read the form's entity", body = ErrorResponse),
        (status = 404, description = "No published form with this id", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn form_plan(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    ensure_cooked(&state).await?;
    let key = format!("form:{id}");
    let form = cooked()
        .get::<CookedForm>("form", &key)
        .ok_or(AppError::NotFound)?;
    let cached = state
        .entities
        .load()
        .get_by_id(form.entity)
        .map(|meta| meta.logicalname.clone());
    let entity = match cached {
        Some(name) => name,
        // The registry is refreshed in the background; a just-created entity
        // may not be in it yet.
        None => sqlx::query_scalar::<_, String>(
            "SELECT logicalname FROM entity_info WHERE id = $1 AND is_active IS NOT FALSE",
        )
        .bind(form.entity)
        .fetch_optional(&state.base.db)
        .await
        .map_err(AppError::internal)?
        .ok_or(AppError::NotFound)?,
    };
    ctx.require(&entity, "read")?;
    // A12-T2: what the caller may see and change of each attribute, decided
    // as the record routes decide it. An entity not yet in the registry
    // (just created) has no field security to apply.
    let access: HashMap<String, FieldAccess> = {
        let registry = state.entities.load();
        registry
            .get(&entity)
            .map(|meta| {
                let name = meta.primary_name_attribute.as_deref();
                meta.attrs
                    .iter()
                    .map(|attr| {
                        (
                            attr.logicalname.clone(),
                            FieldAccess::of(&state, &ctx, &entity, attr, name),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    let ids: Vec<Uuid> = form
        .sections
        .iter()
        .flat_map(|s| {
            let lists = s.related.iter().flat_map(|list| {
                let shown = list.fields.iter().chain(&list.totals).copied();
                list.via.into_iter().chain(shown)
            });
            s.fields.iter().copied().chain(lists)
        })
        .collect();
    let rows: Vec<AttributeRow> = sqlx::query_as(
        "SELECT id, logicalname, name, type AS field_type, required, \
                (options->'ai'->>'prompt') IS NOT NULL AS ai \
         FROM attribute_info WHERE id = ANY($1) AND is_active IS NOT FALSE",
    )
    .bind(&ids)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let by_id: std::collections::BTreeMap<Uuid, AttributeRow> =
        rows.into_iter().map(|row| (row.id, row)).collect();
    let related = |section: &CookedSection| -> Vec<FormPlanRelated> {
        let registry = state.entities.load();
        section
            .related
            .iter()
            .filter_map(|list| {
                let meta = registry.get_by_id(list.entity)?;
                if !ctx.allows(&meta.logicalname, "read") {
                    return None;
                }
                // A lookup since removed leaves its list out: another one
                // would list the wrong records.
                let named = match list.via {
                    Some(id) => Some(by_id.get(&id)?.logicalname.as_str()),
                    None => None,
                };
                let via = followed_lookup(&meta.attrs, form.entity, &entity, named)?;
                let shown = |attr: &AttrInfo| {
                    !matches!(
                        attome_security::field_gate::projection(
                            &ctx,
                            &meta.logicalname,
                            attr,
                            meta.primary_name_attribute.as_deref(),
                            attome_security::field_gate::Surface::Interactive,
                        ),
                        attome_core::field_mask::ColumnAccess::Hidden
                    )
                };
                let column = |id: &Uuid| {
                    let name = &by_id.get(id)?.logicalname;
                    let attr = meta.attrs.iter().find(|a| a.logicalname == *name)?;
                    shown(attr).then(|| name.clone())
                };
                let total = |id: &Uuid| {
                    let name = &by_id.get(id)?.logicalname;
                    let access = access.get(name).copied().unwrap_or(FieldAccess::OPEN);
                    access.shown.then(|| name.clone())
                };
                shown(via).then(|| FormPlanRelated {
                    entity: meta.logicalname.clone(),
                    via: via.logicalname.clone(),
                    label: written(list.label.as_ref()),
                    label_ar: written(list.label_ar.as_ref()),
                    fields: list.fields.iter().filter_map(column).collect(),
                    editable: list.editable
                        && ctx.allows(&meta.logicalname, "create")
                        && ctx.allows(&meta.logicalname, "update"),
                    totals: list.totals.iter().filter_map(total).collect(),
                })
            })
            .collect()
    };
    let sections = form
        .sections
        .iter()
        .map(|section| FormPlanSection {
            label: section.label.clone(),
            label_ar: written(section.label_ar.as_ref()),
            columns: section.columns.unwrap_or(1).clamp(1, 4),
            visible_when: section.visible_when.clone().filter(|v| v == "any_filled"),
            folded: section.folded,
            // A field whose attribute has since been removed, or that the
            // caller may not read, is left out.
            fields: section
                .fields
                .iter()
                .filter_map(|field| by_id.get(field))
                .filter_map(|row| {
                    let access = access
                        .get(&row.logicalname)
                        .copied()
                        .unwrap_or(FieldAccess::OPEN);
                    access.shown.then(|| FormPlanField {
                        attribute: row.logicalname.clone(),
                        label: row.name.clone().unwrap_or_else(|| row.logicalname.clone()),
                        field_type: row.field_type.unwrap_or(0),
                        required: row.required.unwrap_or(false),
                        ai: row.ai.unwrap_or(false),
                        read_only: access.read_only(),
                        masked: access.masked,
                    })
                })
                .collect(),
            related: related(section),
        })
        .collect();
    let plan = FormPlan {
        id,
        name: form.name.clone(),
        entity,
        form_kind: form.form_kind.clone().unwrap_or_else(|| "main".to_owned()),
        sections,
        tabs: form
            .tabs
            .iter()
            .map(|tab| FormPlanTab {
                label: tab.label.clone(),
                label_ar: written(tab.label_ar.as_ref()),
                sections: tab.sections,
            })
            .collect(),
    };
    // Y14-T2: a content ETag, so a client that already holds this plan gets
    // a bodyless 304 instead of downloading it again.
    let etag = serde_json::to_value(&plan)
        .map_err(AppError::internal)
        .and_then(|value| attome_model::canonical::content_hash(&value).map_err(AppError::internal))
        .map(|hash| format!("\"{hash}\""))?;
    let unchanged = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(',').any(|tag| tag.trim() == etag));
    let etag_header = HeaderValue::from_str(&etag).map_err(AppError::internal)?;
    if unchanged {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, etag_header)]).into_response());
    }
    Ok(([(header::ETAG, etag_header)], Json(plan)).into_response())
}

/// A12-T5: the setting naming, per entity, the published metadata form its
/// record pages open in place of the hand-written one.
pub const RUNTIME_FORMS_SETTING: &str = "forms.runtime_entities";

/// The form `entity` is switched to, from `setting` (`{entity: form id}`).
/// Pure.
pub fn runtime_form_for(setting: &Value, entity: &str) -> Option<Uuid> {
    setting.get(entity)?.as_str()?.parse().ok()
}

/// A12-T5: the entity's own published form: the untargeted main form named
/// after the entity, as a pack ships it (`packs/<pack>/model/form/<pack>/<entity>.json`).
/// `forms` is the current version's forms as (artefact key, form). Pure.
fn own_form<'a>(
    forms: impl IntoIterator<Item = (&'a str, &'a CookedForm)>,
    entity_id: Uuid,
    entity: &str,
) -> Option<Uuid> {
    forms
        .into_iter()
        .filter(|(_, form)| {
            form.entity == entity_id
                && form.name == entity
                && form.form_kind.as_deref().unwrap_or("main") == "main"
                && form.targeting.as_ref().is_none_or(Value::is_null)
        })
        .find_map(|(key, _)| key.strip_prefix("form:")?.parse().ok())
}

/// Where an entity's runtime form comes from.
#[derive(Debug, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RuntimeFormSource {
    /// The deployment named it in `forms.runtime_entities`: it replaces any
    /// hand-written form.
    Setting,
    /// The entity's own published form; a hand-written form, where the web
    /// app has one, is shown instead.
    Published,
}

/// The form an entity is switched to.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct RuntimeForm {
    /// The published form to draw with `GET /api/v1/model/forms/{id}/plan`.
    form_id: Uuid,
    /// Where the form comes from.
    source: RuntimeFormSource,
}

/// An entity's runtime form
///
/// A12-T5: the published metadata form `entity`'s record pages open: the one the deployment names
/// in `forms.runtime_entities` (`source: setting`, in place of any hand-written form), else the
/// entity's own published main form, named after it, for everyone (`source: published`, which a
/// hand-written form overrides); 404 when there is neither. Anyone who may read the entity's
/// records.
#[utoipa::path(
    get,
    path = "/api/v1/model/entities/{entity}/runtime-form",
    tag = "model",
    params(("entity" = String, Path, description = "The entity's logical name")),
    responses(
        (status = 200, description = "The form the entity is switched to", body = RuntimeForm),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "The caller may not read the entity's records", body = ErrorResponse),
        (status = 404, description = "The entity has no metadata form", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn runtime_form(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(entity): Path<String>,
) -> Result<Json<RuntimeForm>, AppError> {
    ctx.require(&entity, "read")?;
    let descriptor = attome_core::setting_registry()
        .get(RUNTIME_FORMS_SETTING)
        .ok_or(AppError::NotFound)?;
    let (value, _) = state.settings.load().resolve(descriptor, None, None);
    if let Some(form_id) = runtime_form_for(&value, &entity) {
        return Ok(Json(RuntimeForm {
            form_id,
            source: RuntimeFormSource::Setting,
        }));
    }
    let entity_id = state
        .entities
        .load()
        .get(&entity)
        .map(|meta| meta.entity_id)
        .ok_or(AppError::NotFound)?;
    ensure_cooked(&state).await?;
    let registry = cooked();
    let forms: Vec<(String, Arc<CookedForm>)> = registry
        .hashes("form")
        .into_iter()
        .filter_map(|(key, _)| {
            let form = registry.get::<CookedForm>("form", &key)?;
            Some((key, form))
        })
        .collect();
    let form_id = own_form(
        forms
            .iter()
            .map(|(key, form)| (key.as_str(), form.as_ref())),
        entity_id,
        &entity,
    )
    .ok_or(AppError::NotFound)?;
    Ok(Json(RuntimeForm {
        form_id,
        source: RuntimeFormSource::Published,
    }))
}

/// An entity's default form
///
/// The render plan of the form an entity has when no form is published for
/// it (A12-T1): one main form whose one section holds the entity's live
/// attributes, oldest first, up to the form limit. Nothing is stored; a
/// published form replaces it. Administrators only, like the entity schema.
#[utoipa::path(
    get,
    path = "/api/v1/model/entities/{entity}/default-form",
    tag = "model",
    params(("entity" = String, Path, description = "The entity's logical name")),
    responses(
        (status = 200, description = "The entity's default render plan", body = FormPlan),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such entity", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn default_form_plan(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(entity): Path<String>,
) -> Result<Json<FormPlan>, AppError> {
    let entity_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM entity_info WHERE logicalname = $1 AND is_active IS NOT FALSE",
    )
    .bind(&entity)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    let limit = i64::try_from(attome_model::kinds::form::MAX_FIELDS).unwrap_or(i64::MAX);
    let rows: Vec<AttributeRow> = sqlx::query_as(
        "SELECT id, logicalname, name, type AS field_type, required,                 (options->'ai'->>'prompt') IS NOT NULL AS ai          FROM attribute_info WHERE entity_ref = $1 AND is_active IS NOT FALSE          ORDER BY id LIMIT $2",
    )
    .bind(entity_id)
    .bind(limit)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let doc = attome_model::kinds::form::default_form(entity_id, &ids);
    let label = doc["sections"][0]["label"]
        .as_str()
        .unwrap_or("General")
        .to_owned();
    Ok(Json(FormPlan {
        // A default form has no stored object; its id is nil.
        id: Uuid::nil(),
        name: "default".to_owned(),
        entity,
        form_kind: "main".to_owned(),
        sections: vec![FormPlanSection {
            label,
            label_ar: None,
            columns: 1,
            visible_when: None,
            folded: false,
            fields: rows
                .iter()
                .map(|row| FormPlanField {
                    attribute: row.logicalname.clone(),
                    label: row.name.clone().unwrap_or_else(|| row.logicalname.clone()),
                    field_type: row.field_type.unwrap_or(0),
                    required: row.required.unwrap_or(false),
                    ai: row.ai.unwrap_or(false),
                    // Administrators only: every field in full.
                    read_only: false,
                    masked: false,
                })
                .collect(),
            related: Vec::new(),
        }],
        tabs: Vec::new(),
    }))
}

/// The page an entity's records open on (D1-T2).
#[derive(Serialize, ToSchema)]
pub(crate) struct RecordPageRef {
    /// The published page's id, for `GET /api/v1/cooked/page`.
    id: Uuid,
    name: String,
}

/// An entity's record page
///
/// The published record page marked `"default": true` for an entity
/// (D1-T2): the customer's own first, then an installed app's, by name.
/// 404 when the entity has none, and its records open on their form. Any
/// signed-in person may ask; the page's components read data under their
/// own rights.
#[utoipa::path(
    get,
    path = "/api/v1/model/entities/{entity}/record-page",
    tag = "model",
    params(("entity" = String, Path, description = "The entity's logical name")),
    responses(
        (status = 200, description = "The entity's record page", body = RecordPageRef),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 404, description = "No such entity, or it has no record page", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn record_page(
    State(state): State<EngineState>,
    _ctx: Authorized<SelfService>,
    Path(entity): Path<String>,
) -> Result<Json<RecordPageRef>, AppError> {
    let entity_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM entity_info WHERE logicalname = $1 AND is_active IS NOT FALSE",
    )
    .bind(&entity)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    let found: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT o.id, o.name FROM metadata_object o            JOIN LATERAL (                SELECT doc FROM metadata_object_version                 WHERE object_id = o.id AND state = 'published'                 ORDER BY version_no DESC LIMIT 1            ) v ON true           WHERE o.kind = 'page' AND o.is_active             AND v.doc->>'page_type' = 'record' AND v.doc->>'entity' = $1             AND v.doc->'default' = 'true'::jsonb           ORDER BY (o.app = 'customer') DESC, o.app, o.name           LIMIT 1",
    )
    .bind(entity_id.to_string())
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    let (id, name) = found.ok_or(AppError::NotFound)?;
    Ok(Json(RecordPageRef { id, name }))
}

/// One object of a blueprint and what applying it would do (N12-T3).
#[derive(Serialize, ToSchema)]
pub(crate) struct BlueprintItem {
    path: String,
    kind: String,
    name: String,
    /// The existing object's id; `null` for a new one.
    id: Option<Uuid>,
    /// `new` | `changed` | `same`.
    status: String,
    /// The version that is published now, which a rollback returns to.
    published_version: Option<i64>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct BlueprintPlan {
    items: Vec<BlueprintItem>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct BlueprintApplied {
    /// Every object the apply published, with the version it published and
    /// the one it replaced (pass these to rollback to undo).
    items: Vec<BlueprintAppliedItem>,
}

#[derive(Serialize, Deserialize, ToSchema)]
pub(crate) struct BlueprintAppliedItem {
    id: Uuid,
    kind: String,
    version_no: i64,
    /// `null` when the object was new.
    previous_version: Option<i64>,
}

#[derive(Deserialize, ToSchema)]
pub(crate) struct BlueprintRollback {
    items: Vec<BlueprintAppliedItem>,
}

/// One readable blueprint file.
struct BlueprintObject {
    path: String,
    kind: &'static Arc<dyn Kind>,
    object: attome_model::files::FileObject,
}

/// Reads blueprint files, refusing the set when any is unreadable, invalid
/// or of an adapter kind.
fn read_blueprint(request: &ModelFiles) -> Result<Vec<BlueprintObject>, AppError> {
    if request.files.len() > MAX_IMPORT_FILES {
        return Err(AppError::Validation(format!(
            "a blueprint holds at most {MAX_IMPORT_FILES} files"
        )));
    }
    let mut out = Vec::with_capacity(request.files.len());
    let mut issues = Vec::new();
    for file in &request.files {
        match attome_model::files::from_file(kinds(), std::path::Path::new(&file.path), &file.text)
        {
            Ok(object) => {
                let Some(kind) = kinds().get(object.kind.as_str()) else {
                    continue;
                };
                if kind.adapter_table().is_some() {
                    issues.push(Issue::new(
                        &file.path,
                        "adapter_kind",
                        format!("{} objects are not part of a blueprint", object.kind),
                    ));
                    continue;
                }
                issues.extend(
                    attome_model::validate::validate_edit(kind.as_ref(), &object.doc)
                        .into_iter()
                        .map(|issue| Issue {
                            path: format!("{}{}", file.path, issue.path),
                            ..issue
                        }),
                );
                out.push(BlueprintObject {
                    path: file.path.clone(),
                    kind,
                    object,
                });
            }
            Err(issue) => issues.push(issue),
        }
    }
    if issues.is_empty() {
        Ok(out)
    } else {
        Err(attome_model::validate::publish_error(&issues))
    }
}

/// Plan a blueprint
///
/// What applying a blueprint would change, without changing anything
/// (N12-T3): each object new, changed or the same as what is published.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/blueprint/plan",
    tag = "admin",
    request_body = ModelFiles,
    responses(
        (status = 200, description = "Each object's status", body = BlueprintPlan),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "A file is unreadable or invalid; the issues are listed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(attome_audit::security::ExemptReason::ReadOnly, None, "plans a blueprint and writes nothing")))),
)]
async fn blueprint_plan(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Json(request): Json<ModelFiles>,
) -> Result<Json<BlueprintPlan>, AppError> {
    let objects = read_blueprint(&request)?;
    let mut items = Vec::with_capacity(objects.len());
    for BlueprintObject { path, kind, object } in objects {
        let kind_name = kind.name();
        let existing = store::published_state(
            &state.base.db,
            kind_name.as_str(),
            &object.app,
            &object.name,
        )
        .await?;
        let hash =
            attome_model::canonical::content_hash(&object.doc).map_err(AppError::Validation)?;
        let (id, published_version, status) = match existing {
            None => (None, None, "new"),
            Some(found) => match found.published {
                Some((version, published_hash)) if published_hash == hash => {
                    (Some(found.id), Some(version), "same")
                }
                Some((version, _)) => (Some(found.id), Some(version), "changed"),
                None => (Some(found.id), None, "changed"),
            },
        };
        items.push(BlueprintItem {
            path,
            kind: kind_name.as_str().to_owned(),
            name: object.name,
            id,
            status: status.to_owned(),
            published_version,
        });
    }
    Ok(Json(BlueprintPlan { items }))
}

/// Apply a blueprint
///
/// Applies a blueprint (N12-T3): every new or changed object is saved and
/// published in one transaction, so a blueprint lands whole or not at all.
/// Objects already the same are left alone.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/blueprint/apply",
    tag = "admin",
    request_body = ModelFiles,
    responses(
        (status = 200, description = "What was published, with the versions it replaced", body = BlueprintApplied),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "Another save of one of the objects is in progress", body = ErrorResponse),
        (status = 422, description = "A file is invalid or an object fails the publish checks, or customer_tests_failed (blocking customer tests failed while customer_tests.require_pass_before_publish is on)", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn blueprint_apply(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    recording: RecordingCtx,
    Json(request): Json<ModelFiles>,
) -> Result<Json<BlueprintApplied>, AppError> {
    crate::workspace::build_tools::require_authoring_open(&state).await?;
    recording.preflight(&state.base.db).await?;
    let objects = read_blueprint(&request)?;
    // Z15-T14: with the guard on, blocking customer tests pass first.
    attome_records::customer_tests::publish_guard(&state, &ctx).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let mut items = Vec::new();
    for BlueprintObject { kind, object, .. } in &objects {
        let kind_name = kind.name();
        let existing = store::published_state(
            &state.base.db,
            kind_name.as_str(),
            &object.app,
            &object.name,
        )
        .await?;
        let hash =
            attome_model::canonical::content_hash(&object.doc).map_err(AppError::Validation)?;
        let previous_version = existing
            .as_ref()
            .and_then(|e| e.published.as_ref())
            .map(|p| p.0);
        if existing
            .as_ref()
            .and_then(|e| e.published.as_ref())
            .is_some_and(|(_, published_hash)| *published_hash == hash)
        {
            continue;
        }
        let id = existing.map_or_else(Uuid::now_v7, |e| e.id);
        let spec = ObjectSpec {
            id: ObjectId(id),
            name: object.name.clone(),
            app: object.app.clone(),
            layer: if object.app == "customer" {
                Layer::Customer
            } else {
                Layer::App
            },
        };
        store::save_draft(
            &mut tx,
            kinds(),
            kind.as_ref(),
            &spec,
            &object.doc,
            Some(ctx.user_id),
        )
        .await?;
        let published = attome_model::publish::publish(
            &mut tx,
            kinds(),
            &attome_model::validate::CrossChecks::default(),
            kind.as_ref(),
            id,
        )
        .await?;
        items.push(BlueprintAppliedItem {
            id,
            kind: kind_name.as_str().to_owned(),
            version_no: published.version_no,
            previous_version,
        });
    }
    write_security_event(
        &mut tx,
        &audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "metadata_object",
            None,
        )
        .named("model.blueprint.apply")
        .comment(format!(
            "{} object(s) published from a blueprint",
            items.len()
        )),
    )
    .await?;
    for item in &items {
        crate::bundle::model_objects::record_published(&mut tx, &recording, item.id).await?;
    }
    attome_db::tx::commit(tx).await?;
    refresh_cooked(&state).await?;
    Ok(Json(BlueprintApplied { items }))
}

/// Roll a blueprint back
///
/// Rolls a blueprint back (N12-T3): each object returns to the version it
/// had before, published again as a new version; an object the blueprint
/// created is left as it is, for an administrator to retire.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/blueprint/rollback",
    tag = "admin",
    request_body = BlueprintRollback,
    responses(
        (status = 200, description = "What was republished", body = BlueprintApplied),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "An object or version is unknown", body = ErrorResponse),
        (status = 409, description = "Another save of one of the objects is in progress", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn blueprint_rollback(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    recording: RecordingCtx,
    Json(request): Json<BlueprintRollback>,
) -> Result<Json<BlueprintApplied>, AppError> {
    crate::workspace::build_tools::require_authoring_open(&state).await?;
    recording.preflight(&state.base.db).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let mut items = Vec::new();
    for item in &request.items {
        let Some(previous) = item.previous_version else {
            continue;
        };
        let kind = kind(&item.kind)?;
        let old = store::read(&state.base.db, item.id, Some(previous)).await?;
        if old.kind != kind.name().as_str() {
            return Err(AppError::NotFound);
        }
        let current = store::read(&state.base.db, item.id, None).await?;
        let spec = ObjectSpec {
            id: ObjectId(item.id),
            name: current.name.clone(),
            app: "customer".to_owned(),
            layer: Layer::Customer,
        };
        store::save_draft(
            &mut tx,
            kinds(),
            kind.as_ref(),
            &spec,
            &old.doc,
            Some(ctx.user_id),
        )
        .await?;
        let published = attome_model::publish::publish(
            &mut tx,
            kinds(),
            &attome_model::validate::CrossChecks::default(),
            kind.as_ref(),
            item.id,
        )
        .await?;
        items.push(BlueprintAppliedItem {
            id: item.id,
            kind: item.kind.clone(),
            version_no: published.version_no,
            previous_version: Some(item.version_no),
        });
    }
    write_security_event(
        &mut tx,
        &audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "metadata_object",
            None,
        )
        .named("model.blueprint.rollback")
        .comment(format!("{} object(s) rolled back", items.len())),
    )
    .await?;
    for item in &items {
        crate::bundle::model_objects::record_published(&mut tx, &recording, item.id).await?;
    }
    attome_db::tx::commit(tx).await?;
    refresh_cooked(&state).await?;
    Ok(Json(BlueprintApplied { items }))
}

/// A menu as one caller sees it (A21-T2).
#[derive(Serialize, ToSchema)]
pub(crate) struct MenuView {
    id: Uuid,
    name: String,
    /// Each `{label, items: [{label, kind, target?, url?, badge?, route?}]}`;
    /// `route` is the item's address in the web app.
    #[schema(value_type = Vec<Object>)]
    groups: Vec<Value>,
    /// `<group>/<item>` of this caller's landing page, when the menu sets one.
    landing: Option<String>,
}

/// The groups and landing page `roles` may see: an item limited to roles
/// shows only to a holder of one of them (an administrator sees all), and a
/// group left with no items is dropped. Visibility never grants access to
/// what an item opens; that stays the target's own check.
pub(crate) fn menu_for(
    menu: &Value,
    roles: &[Uuid],
    is_admin: bool,
) -> (Vec<Value>, Option<String>) {
    let may_see = |item: &Value| {
        is_admin
            || match item["roles"].as_array() {
                None => true,
                Some(list) if list.is_empty() => true,
                Some(list) => list.iter().any(|r| {
                    r.as_str()
                        .and_then(|t| Uuid::parse_str(t).ok())
                        .is_some_and(|id| roles.contains(&id))
                }),
            }
    };
    let groups: Vec<Value> = menu["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|group| {
            let items: Vec<Value> = group["items"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| may_see(item))
                .map(|item| {
                    let mut item = item.clone();
                    if let Some(object) = item.as_object_mut() {
                        object.remove("roles");
                    }
                    item
                })
                .collect();
            (!items.is_empty())
                .then(|| serde_json::json!({ "label": group["label"], "items": items }))
        })
        .collect();
    let landing = menu["landing"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|entry| {
            entry["role"]
                .as_str()
                .and_then(|t| Uuid::parse_str(t).ok())
                .is_some_and(|id| roles.contains(&id))
        })
        .and_then(|entry| entry["item"].as_str().map(str::to_owned));
    (groups, landing)
}

/// A published menu as an app somebody can pick.
pub(crate) struct MenuApp {
    pub(crate) id: Uuid,
    pub(crate) name: String,
    pub(crate) icon: Option<String>,
}

/// The app a published menu makes for a holder of `roles`; none when it holds
/// nothing they may see. Pure.
fn menu_app(id: Uuid, menu: &Value, roles: &[Uuid], is_admin: bool) -> Option<MenuApp> {
    let said = |value: &Value| {
        value
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    (!menu_for(menu, roles, is_admin).0.is_empty()).then(|| MenuApp {
        id,
        name: said(&menu["settings"]["name"])
            .or_else(|| said(&menu["name"]))
            .unwrap_or_default(),
        icon: said(&menu["settings"]["icon"]),
    })
}

/// Every published menu with something in it for a holder of `roles`, by name.
pub(crate) async fn menu_apps(
    state: &EngineState,
    roles: &[Uuid],
    is_admin: bool,
) -> Result<Vec<MenuApp>, AppError> {
    ensure_cooked(state).await?;
    let mut apps: Vec<MenuApp> = cooked()
        .hashes("navigation")
        .into_iter()
        .filter_map(|(key, _)| {
            let id = Uuid::parse_str(key.strip_prefix("navigation:")?).ok()?;
            let menu = cooked().get::<Value>("navigation", &key)?;
            menu_app(id, &menu, roles, is_admin)
        })
        .collect();
    apps.sort_by_key(|app| app.name.to_lowercase());
    Ok(apps)
}

/// Where an item of a menu opens in the web app; none for what no page
/// shows. `list_of` and `form_of` say which record type a view and a form
/// belong to. Pure.
fn menu_route(
    item: &Value,
    list_of: &HashMap<Uuid, String>,
    form_of: &HashMap<Uuid, String>,
) -> Option<String> {
    let url = item["url"].as_str().filter(|url| url.starts_with('/'));
    let id = item["target"]
        .as_str()
        .and_then(|text| Uuid::parse_str(text).ok());
    match (item["kind"].as_str()?, id) {
        ("url", _) => url.map(str::to_owned),
        ("view", Some(id)) => list_of
            .get(&id)
            .map(|entity| format!("{}?view={id}", links::records(entity))),
        ("form", Some(id)) => form_of.get(&id).map(|entity| links::new_record(entity)),
        ("page", Some(id)) => Some(links::page(id)),
        ("dashboard", Some(id)) => Some(links::dashboard(id)),
        ("report", Some(id)) => Some(links::record("attome_report", id)),
        _ => None,
    }
}

/// Gives every item the address it opens (`route`).
async fn add_menu_routes(state: &EngineState, groups: &mut [Value]) -> Result<(), AppError> {
    let targets = |groups: &[Value], kind: &str| -> Vec<Uuid> {
        groups
            .iter()
            .filter_map(|group| group["items"].as_array())
            .flatten()
            .filter(|item| item["kind"] == kind)
            .filter_map(|item| Uuid::parse_str(item["target"].as_str()?).ok())
            .collect()
    };
    let views = targets(groups, "view");
    let list_of: HashMap<Uuid, String> = if views.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, (Uuid, String)>(
            "SELECT v.id, e.logicalname FROM view v \
             JOIN entity_info e ON e.id = v.entity_logical_name \
             WHERE v.id = ANY($1) AND v.is_active = true",
        )
        .bind(&views)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?
        .into_iter()
        .collect()
    };
    let registry = state.entities.load();
    let form_of: HashMap<Uuid, String> = targets(groups, "form")
        .into_iter()
        .filter_map(|id| {
            let form = cooked().get::<CookedForm>("form", &format!("form:{id}"))?;
            let entity = registry.get_by_id(form.entity)?;
            Some((id, entity.logicalname.clone()))
        })
        .collect();
    for item in groups
        .iter_mut()
        .filter_map(|group| group["items"].as_array_mut())
        .flatten()
    {
        if let Some(route) = menu_route(item, &list_of, &form_of) {
            item["route"] = route.into();
        }
    }
    Ok(())
}

/// A published menu
///
/// A published menu, filtered to what the caller may see (A21-T2).
#[utoipa::path(
    get,
    path = "/api/v1/model/navigation/{id}",
    tag = "model",
    params(("id" = Uuid, Path, description = "Menu (navigation object) id")),
    responses(
        (status = 200, description = "The menu as this caller sees it", body = MenuView),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 404, description = "No published menu with this id", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn menu(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
) -> Result<Json<MenuView>, AppError> {
    ensure_cooked(&state).await?;
    let cooked_menu = cooked()
        .get::<Value>("navigation", &format!("navigation:{id}"))
        .ok_or(AppError::NotFound)?;
    let roles = ctx.role_ids.clone().unwrap_or_default();
    let (mut groups, landing) = menu_for(&cooked_menu, &roles, ctx.is_admin);
    add_menu_routes(&state, &mut groups).await?;
    Ok(Json(MenuView {
        id,
        name: cooked_menu["name"].as_str().unwrap_or_default().to_owned(),
        groups,
        landing,
    }))
}

/// `POST /api/v1/model/navigation/{id}/opened`.
#[derive(Deserialize, ToSchema)]
pub(crate) struct MenuItemOpened {
    /// The item, as `<group label>/<item label>`.
    item: String,
}

/// Count a menu item open
///
/// A21-T5: counts one open of a menu item for today.
#[utoipa::path(
    post,
    path = "/api/v1/model/navigation/{id}/opened",
    tag = "model",
    params(("id" = Uuid, Path, description = "The navigation")),
    request_body = MenuItemOpened,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::Telemetry,
        None,
        "counts a menu item's opens; no business or security effect"
    )))),
    responses(
        (status = 204, description = "Counted"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 422, description = "No item, or an item over 300 characters", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn menu_item_opened(
    State(state): State<EngineState>,
    _ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Json(body): Json<MenuItemOpened>,
) -> Result<axum::http::StatusCode, AppError> {
    let item = body.item.trim();
    if item.is_empty() || item.chars().count() > 300 {
        return Err(AppError::Validation("item is 1 to 300 characters".into()));
    }
    sqlx::query(
        "INSERT INTO menu_item_use (menu_id, item, day, opens) VALUES ($1, $2, CURRENT_DATE, 1) \
         ON CONFLICT (menu_id, item, day) DO UPDATE SET opens = menu_item_use.opens + 1",
    )
    .bind(id)
    .bind(item)
    .execute(&state.base.db)
    .await
    .map_err(attome_db::classify)?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// One menu item's use over the period.
#[derive(Serialize, ToSchema, Debug, PartialEq, Eq)]
pub(crate) struct MenuItemUsage {
    /// `<group label>/<item label>`.
    item: String,
    opens: i64,
    last_opened: Option<chrono::NaiveDate>,
    /// Not opened in the period: a candidate to hide.
    unused: bool,
}

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct MenuUsageQuery {
    /// Days to look back, 1 to 365 (default 60).
    days: Option<i64>,
}

/// The `<group>/<item>` paths of every item in a cooked menu.
pub(crate) fn menu_item_paths(menu: &Value) -> Vec<String> {
    menu["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|group| {
            let group_label = group["label"].as_str().unwrap_or_default().to_owned();
            group["items"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |item| {
                    item["label"]
                        .as_str()
                        .map(|label| format!("{group_label}/{label}"))
                })
        })
        .collect()
}

/// A6-T4: how many live records a dependency's newest version would not
/// allow, and a few of their ids.
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct DependencyImpact {
    /// Live records whose dependent value the matrix (or its default) does
    /// not allow for their controlling value.
    pub count: i64,
    /// Up to 20 of them, for a person to look at.
    pub sample_ids: Vec<Uuid>,
}

/// The pairs a matrix allows, as two parallel lists, and its keys. Pure.
fn dependency_pairs(doc: &Value) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut controlling = Vec::new();
    let mut dependent = Vec::new();
    let mut keys = Vec::new();
    if let Some(matrix) = doc.get("matrix").and_then(Value::as_object) {
        for (code, allowed) in matrix {
            keys.push(code.clone());
            for value in allowed.as_array().into_iter().flatten() {
                if let Some(value) = value.as_str() {
                    controlling.push(code.clone());
                    dependent.push(value.to_owned());
                }
            }
        }
    }
    (controlling, dependent, keys)
}

/// A6-T4: the records an edited dependency would refuse
///
/// Counts the entity's live records whose dependent value the dependency's
/// newest version (the draft being edited) does not allow, so a person sees
/// the effect before publishing. Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/dependency/{id}/impact",
    tag = "model",
    params(("id" = Uuid, Path, description = "The dependency")),
    responses(
        (status = 200, description = "How many live records would not fit, and some of them", body = DependencyImpact),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 404, description = "No such dependency", body = ErrorResponse),
        (status = 422, description = "Its entity or attributes do not exist", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn dependency_impact(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(id): Path<Uuid>,
) -> Result<Json<DependencyImpact>, AppError> {
    let version = store::read(&state.base.db, id, None).await?;
    if version.kind != attome_model::kinds::DEPENDENCY.0 {
        return Err(AppError::NotFound);
    }
    let doc = &version.doc;
    let text = |key: &str| doc.get(key).and_then(Value::as_str).unwrap_or_default();
    let (entity, controlling, dependent) = (text("entity"), text("controlling"), text("dependent"));
    // Identifiers come from the live registry, never from the document alone.
    let registry = state.entities.load();
    let meta = registry
        .get(entity)
        .ok_or_else(|| AppError::Validation(format!("entity {entity} does not exist")))?;
    for attr in [controlling, dependent] {
        if !meta.attrs.iter().any(|a| a.logicalname == attr) {
            return Err(AppError::Validation(format!(
                "{entity} has no attribute {attr}"
            )));
        }
    }
    let (pair_c, pair_d, keys) = dependency_pairs(doc);
    let default: Option<Vec<String>> = doc.get("default").and_then(Value::as_array).map(|items| {
        items
            .iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    });
    let sql = format!(
        "SELECT count(*) OVER (), id FROM {table} \
         WHERE (is_active IS NULL OR is_active = true) AND {c} IS NOT NULL AND {d} IS NOT NULL \
           AND (({c}::text = ANY($3) AND NOT EXISTS ( \
                   SELECT 1 FROM unnest($1::text[], $2::text[]) AS p(c, d) \
                    WHERE p.c = {c}::text AND p.d = {d}::text)) \
                OR ($4 AND NOT ({c}::text = ANY($3)) AND NOT ({d}::text = ANY($5)))) \
         ORDER BY id LIMIT 20",
        table = attome_core::quote_ident(entity),
        c = attome_core::quote_ident(controlling),
        d = attome_core::quote_ident(dependent),
    );
    let rows: Vec<(i64, Uuid)> =
        sqlx::query_as(&attome_db::tag_dynamic("model.dependency_impact", &sql))
            .bind(&pair_c)
            .bind(&pair_d)
            .bind(&keys)
            .bind(default.is_some())
            .bind(default.unwrap_or_default())
            .fetch_all(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    Ok(Json(DependencyImpact {
        count: rows.first().map_or(0, |(n, _)| *n),
        sample_ids: rows.into_iter().map(|(_, id)| id).collect(),
    }))
}

/// Menu item usage
///
/// A21-T5: each item of a published menu with its opens over the last
/// `days` (default 60), the items nobody opened flagged `unused`.
/// Administrators only.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/navigation/{id}/usage",
    tag = "model",
    params(("id" = Uuid, Path, description = "The navigation"), MenuUsageQuery),
    responses(
        (status = 200, description = "Each item's opens, the unused ones flagged", body = attome_types::PaginatedResponse<MenuItemUsage>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller is not an administrator", body = ErrorResponse),
        (status = 404, description = "No such published menu", body = ErrorResponse),
        (status = 422, description = "days is out of range", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn menu_usage(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(id): Path<Uuid>,
    axum::extract::Query(query): axum::extract::Query<MenuUsageQuery>,
) -> Result<Json<attome_types::PaginatedResponse<MenuItemUsage>>, AppError> {
    let days = query.days.unwrap_or(60);
    if !(1..=365).contains(&days) {
        return Err(AppError::Validation("days is 1 to 365".into()));
    }
    ensure_cooked(&state).await?;
    let cooked_menu = cooked()
        .get::<Value>("navigation", &format!("navigation:{id}"))
        .ok_or(AppError::NotFound)?;
    let rows: Vec<(String, i64, Option<chrono::NaiveDate>)> = sqlx::query_as(
        "SELECT item, SUM(opens)::bigint, MAX(day) FROM menu_item_use \
         WHERE menu_id = $1 AND day > CURRENT_DATE - $2::int GROUP BY item",
    )
    .bind(id)
    .bind(i32::try_from(days).map_err(AppError::internal)?)
    .fetch_all(&state.base.db)
    .await
    .map_err(attome_db::classify)?;
    let used: std::collections::HashMap<String, (i64, Option<chrono::NaiveDate>)> = rows
        .into_iter()
        .map(|(item, opens, last)| (item, (opens, last)))
        .collect();
    let items: Vec<MenuItemUsage> = menu_item_paths(&cooked_menu)
        .into_iter()
        .map(|item| {
            let (opens, last_opened) = used.get(&item).copied().unwrap_or((0, None));
            MenuItemUsage {
                unused: opens == 0,
                item,
                opens,
                last_opened,
            }
        })
        .collect();
    let total = i64::try_from(items.len()).map_err(AppError::internal)?;
    Ok(Json(attome_types::PaginatedResponse::new(
        items,
        total,
        1,
        total.max(1),
    )))
}

/// One object as a readable text file (Y1-T10).
#[derive(Serialize, Deserialize, ToSchema)]
pub(crate) struct ModelFile {
    /// `<kind>/<app>/<name>.json`, always with `/` separators.
    path: String,
    /// Pretty JSON with sorted keys and a trailing newline.
    text: String,
}

/// A set of object files. Not a paginated list: an export is one artefact,
/// written to a directory whole and read back whole.
#[derive(Serialize, Deserialize, ToSchema)]
pub(crate) struct ModelFiles {
    files: Vec<ModelFile>,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ImportResponse {
    /// The drafts saved, in file order.
    drafts: Vec<CommandsResponse>,
    /// A22-T1: the objects left as they were (`kind/app/name`): each is
    /// what is published already and has no draft open, so importing the
    /// files an export wrote saves nothing.
    unchanged: Vec<String>,
}

/// The most files one import takes.
const MAX_IMPORT_FILES: usize = 5_000;

/// Export metadata objects
///
/// Exports the newest version (the draft, when there is one) of every object
/// in the store, one file per object. Adapter kinds (entities, attributes)
/// live in their own tables and travel in bundles, not here.
#[utoipa::path(
    get,
    path = "/api/v1/admin/model/export",
    tag = "admin",
    responses(
        (status = 200, description = "Every stored object as a file, by path", body = ModelFiles),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn export_files(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
) -> Result<Json<ModelFiles>, AppError> {
    let stored: Vec<String> = kinds()
        .iter()
        .filter(|kind| kind.adapter_table().is_none())
        .map(|kind| kind.name().as_str().to_owned())
        .collect();
    let rows = store::export_newest(&state.base.db, &stored).await?;
    let mut files = Vec::with_capacity(rows.len());
    for row in rows {
        let Some(kind) = kinds().get(&row.kind) else {
            continue;
        };
        let object = attome_model::files::FileObject {
            kind: kind.name(),
            app: row.app,
            name: row.name,
            schema_version: u32::try_from(row.kind_schema_version).unwrap_or(0),
            doc: row.doc,
        };
        let (path, text) = attome_model::files::to_file(&object);
        let path: Vec<String> = path
            .iter()
            .map(|part| part.to_string_lossy().into_owned())
            .collect();
        files.push(ModelFile {
            path: path.join("/"),
            text,
        });
    }
    Ok(Json(ModelFiles { files }))
}

/// Retire an app's objects
///
/// A21-T4: retires every active object of one app in one transaction and
/// refreshes the cooked metadata, so the app stops applying at once. Versions
/// are kept, and importing the app again brings the objects back. Entities,
/// their records and the fields they added stay. Refused when an object outside
/// the app still refers to one. Calling it again retires nothing. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/apps/{app}/retire",
    operation_id = "retire_model_app",
    tag = "admin",
    params(("app" = String, Path, description = "The app's name")),
    responses(
        (status = 200, description = "How many objects were retired", body = RetireAppResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "Another save of one of the objects is in progress", body = ErrorResponse),
        (status = 422, description = "`customer` or an app with platform objects, or something outside the app still refers to it", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::SoftDelete)])))),
)]
async fn retire_app(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    recording: RecordingCtx,
    Path(app): Path<String>,
) -> Result<Json<RetireAppResponse>, AppError> {
    crate::workspace::build_tools::require_authoring_open(&state).await?;
    recording.preflight(&state.base.db).await?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    crate::bundle::model_objects::record_app_retired(&mut tx, &recording, &app).await?;
    let retired = store::retire_app(&mut tx, &app).await?;
    write_security_event(
        &mut tx,
        &audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::SoftDelete,
            ctx.user_id,
            "metadata_object",
            None,
        )
        .named("model.app_retired")
        .comment(format!("{app}: {retired} object(s) retired")),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    refresh_cooked(&state).await?;
    if let Err(error) = crate::catalog_index::rebuild_assets(&state).await {
        tracing::warn!(%error, "catalog asset index not rebuilt after an app's removal");
    }
    Ok(Json(RetireAppResponse { retired }))
}

/// What an app's removal did.
#[derive(Serialize, ToSchema)]
pub(crate) struct RetireAppResponse {
    retired: usize,
}

/// Import metadata objects
///
/// Imports object files as drafts: an object with the same kind, app and
/// name gets a new draft, any other is created. Nothing is published. An
/// object whose file is what is published already, with no draft open, is
/// left as it is and listed as unchanged (A22-T1), so importing an export
/// saves nothing. Every file is read (and upgraded to its kind's current
/// shape) before anything is saved, and all drafts save in one
/// transaction, so a bad file saves nothing.
#[utoipa::path(
    post,
    path = "/api/v1/admin/model/import",
    tag = "admin",
    request_body = ModelFiles,
    responses(
        (status = 200, description = "The drafts saved", body = ImportResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "Another save of one of the objects is in progress", body = ErrorResponse),
        (status = 422, description = "A file is unreadable or its document invalid; the issues are listed", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn import_files(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    Json(request): Json<ModelFiles>,
) -> Result<Json<ImportResponse>, AppError> {
    crate::workspace::build_tools::require_authoring_open(&state).await?;
    if request.files.len() > MAX_IMPORT_FILES {
        return Err(AppError::Validation(format!(
            "an import takes at most {MAX_IMPORT_FILES} files"
        )));
    }
    let mut objects = Vec::with_capacity(request.files.len());
    let mut issues = Vec::new();
    for file in &request.files {
        match attome_model::files::from_file(kinds(), std::path::Path::new(&file.path), &file.text)
        {
            Ok(object) => {
                let Some(kind) = kinds().get(object.kind.as_str()) else {
                    continue;
                };
                if kind.adapter_table().is_some() {
                    issues.push(Issue::new(
                        &file.path,
                        "adapter_kind",
                        format!("{} objects are not imported as files", object.kind),
                    ));
                    continue;
                }
                issues.extend(
                    attome_model::validate::validate_edit(kind.as_ref(), &object.doc)
                        .into_iter()
                        .map(|issue| Issue {
                            path: format!("{}{}", file.path, issue.path),
                            ..issue
                        }),
                );
                objects.push((kind, object));
            }
            Err(issue) => issues.push(issue),
        }
    }
    if !issues.is_empty() {
        return Err(attome_model::validate::publish_error(&issues));
    }

    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let mut drafts = Vec::with_capacity(objects.len());
    let mut unchanged = Vec::new();
    let mut returned = false;
    for (kind, object) in &objects {
        let kind_name = kind.name();
        // A21-T4: an object an app's removal retired comes back as itself.
        returned |=
            store::reactivate_by_name(&mut tx, kind_name.as_str(), &object.app, &object.name)
                .await?;
        // A22-T1: the published version already holds this file.
        let hash =
            attome_model::canonical::content_hash(&object.doc).map_err(AppError::Validation)?;
        if let Some(existing) = attome_model::store::published_state(
            &state.base.db,
            kind_name.as_str(),
            &object.app,
            &object.name,
        )
        .await?
            && existing.published.as_ref().map(|(_, h)| h.as_str()) == Some(hash.as_str())
            && !pack_objects::has_draft(&mut tx, existing.id).await?
        {
            unchanged.push(format!(
                "{}/{}/{}",
                kind_name.as_str(),
                object.app,
                object.name
            ));
            continue;
        }
        let id = store::find_by_name(&mut tx, kind_name.as_str(), &object.app, &object.name)
            .await?
            .unwrap_or_else(Uuid::now_v7);
        let spec = ObjectSpec {
            id: ObjectId(id),
            name: object.name.clone(),
            app: object.app.clone(),
            layer: if object.app == "customer" {
                Layer::Customer
            } else {
                Layer::App
            },
        };
        let saved = store::save_draft(
            &mut tx,
            kinds(),
            kind.as_ref(),
            &spec,
            &object.doc,
            Some(ctx.user_id),
        )
        .await?;
        drafts.push(CommandsResponse {
            id,
            version_no: saved.version_no,
            content_hash: saved.content_hash,
            issues: saved.issues.iter().map(IssueView::from).collect(),
        });
    }
    write_security_event(
        &mut tx,
        &audit_service(&state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            ctx.user_id,
            "metadata_object",
            None,
        )
        .named("model.import")
        .comment(format!(
            "{} draft(s) imported from files, {} unchanged",
            drafts.len(),
            unchanged.len()
        )),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    // A file the published version already holds saves no draft, so nothing
    // would publish a returned object back into the cooked metadata.
    if returned {
        refresh_cooked(&state).await?;
    }
    Ok(Json(ImportResponse { drafts, unchanged }))
}

/// One guided tour as a signed-in person receives it (B14-T1).
#[derive(Debug, Clone, Serialize, ToSchema)]
pub(crate) struct TourView {
    id: String,
    name: String,
    /// `{ "en": .., "ar": .. }`.
    #[schema(value_type = Object)]
    title: Value,
    /// The app path prefix the tour belongs to.
    route: String,
    /// Starts by itself the first time the person opens `route`.
    auto_start: bool,
    /// `[{ selector, title?, text, placement? }]`.
    #[schema(value_type = Vec<Object>)]
    steps: Value,
}

/// The published tours a caller with `roles` sees: those naming no role, or
/// one of `roles`; an administrator sees every tour. Sorted by route, then
/// name. Pure.
fn tours_for(tours: &[Value], roles: &[Uuid], is_admin: bool) -> Vec<TourView> {
    let mut out: Vec<TourView> = tours
        .iter()
        .filter(|tour| {
            let named: Vec<Uuid> = tour["roles"]
                .as_array()
                .map(|rs| {
                    rs.iter()
                        .filter_map(|r| r.as_str().and_then(|s| Uuid::parse_str(s).ok()))
                        .collect()
                })
                .unwrap_or_default();
            is_admin || named.is_empty() || named.iter().any(|r| roles.contains(r))
        })
        .filter_map(|tour| {
            Some(TourView {
                id: tour["id"].as_str()?.to_owned(),
                name: tour["name"].as_str().unwrap_or_default().to_owned(),
                title: tour["title"].clone(),
                route: tour["route"].as_str()?.to_owned(),
                auto_start: tour["auto_start"].as_bool().unwrap_or(false),
                steps: tour["steps"].clone(),
            })
        })
        .collect();
    out.sort_by(|a, b| a.route.cmp(&b.route).then_with(|| a.name.cmp(&b.name)));
    out
}

/// The guided tours this caller may see (B14-T1).
///
/// Every published tour that names none of the roles or one the caller holds
/// (an administrator sees all), with its steps in English and Arabic. The web
/// app starts a tour by itself once per person on its route, and offers it
/// again on request.
#[utoipa::path(
    get,
    path = "/api/v1/model/tours",
    tag = "model",
    responses(
        (status = 200, description = "The tours this caller sees", body = PaginatedResponse<TourView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn tours(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
) -> Result<Json<PaginatedResponse<TourView>>, AppError> {
    ensure_cooked(&state).await?;
    let registry = cooked();
    let all: Vec<Value> = registry
        .hashes("tour")
        .into_iter()
        .filter_map(|(key, _)| registry.get::<Value>("tour", &key).map(|v| (*v).clone()))
        .collect();
    let roles = ctx.role_ids.clone().unwrap_or_default();
    let items = tours_for(&all, &roles, ctx.is_admin);
    let total = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(Json(PaginatedResponse::new(items, total, 1, total.max(1))))
}

// ── G6-T3: reply suggestions ────────────────────────────────────────────────

const REPLY_TEMPLATE_KIND: &str = "reply_template";

#[derive(Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
struct ReplySuggestQuery {
    /// The record's entity, e.g. `service_ticket`.
    entity: String,
    /// Only this record.
    record_id: Uuid,
    /// The channel the reply is for (`email`, `sms`, `whatsapp`, `chat`,
    /// `portal`); `email` when unset.
    channel: Option<String>,
}

/// Every text value of a record, for a record the search index has not
/// reached yet.
fn record_text(data: &Value) -> String {
    data.as_object()
        .map(|o| {
            o.values()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default()
}

/// The queues the caller works in, for queue-scoped templates. A deployment
/// without the service module has none.
async fn caller_queues(state: &EngineState, user_id: Uuid) -> Result<Vec<Uuid>, AppError> {
    let provisioned: bool =
        sqlx::query_scalar("SELECT to_regclass('service_work_queue_member') IS NOT NULL")
            .fetch_one(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    if !provisioned {
        return Ok(Vec::new());
    }
    sqlx::query_scalar(
        "SELECT queue_ref FROM service_work_queue_member \
          WHERE user_ref = $1 AND (is_active IS NULL OR is_active = true) \
            AND queue_ref IS NOT NULL",
    )
    .bind(user_id)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)
}

/// Suggested replies
///
/// The likely replies for a record (G6-T3).
///
/// Ranks the reply templates the caller may use by what was used on similar
/// earlier records of the same entity, by how much of the template's wording
/// the record shares, and by how often it is used, best first (at most 5).
/// Each comes rendered for the record and channel, with the reasons it was
/// suggested. The caller must be able to read the record.
#[utoipa::path(
    get,
    path = "/api/v1/model/reply-suggestions",
    tag = "model",
    params(ReplySuggestQuery),
    responses(
        (status = 200, description = "The suggested replies, best first", body = PaginatedResponse<attome_ai::reply_suggest::Suggestion>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller may not read the record", body = ErrorResponse),
        (status = 404, description = "No such record", body = ErrorResponse),
        (status = 422, description = "Unknown channel", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn reply_suggestions(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Query(q): Query<ReplySuggestQuery>,
) -> Result<Json<PaginatedResponse<attome_ai::reply_suggest::Suggestion>>, AppError> {
    use attome_ai::reply_suggest::{self, Candidate, SimilarUse, Viewer};

    let channel = q.channel.as_deref().unwrap_or("email");
    if !attome_model::kinds::reply_template::CHANNELS.contains(&channel) {
        return Err(AppError::Validation(
            "channel is email, sms, whatsapp, chat or portal".into(),
        ));
    }
    let record =
        attome_records::entity_crud::read_record(&state, &ctx, &q.entity, q.record_id).await?;

    let indexed: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT title_norm, body_indexed \
           FROM search_index \
          WHERE corpus = 'record' AND entity_logicalname = $1 AND record_id = $2",
    )
    .bind(&q.entity)
    .bind(q.record_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    // The index keeps a title as it is written; its words are looked up like
    // the text's.
    let case_indexed = match indexed {
        Some((title, body)) => format!(
            "{} {}",
            reply_suggest::index_text(&title.unwrap_or_default()),
            body.unwrap_or_default()
        ),
        None => reply_suggest::index_text(&record_text(record.data())),
    };

    ensure_cooked(&state).await?;
    let registry = cooked();
    let viewer = Viewer {
        user_id: ctx.user_id,
        is_admin: ctx.is_admin,
        team_ids: ctx.team_ids.clone(),
        role_ids: ctx.role_ids.clone().unwrap_or_default(),
        queue_ids: caller_queues(&state, ctx.user_id).await?,
    };
    let templates: HashMap<String, Arc<Value>> = registry
        .hashes(REPLY_TEMPLATE_KIND)
        .into_iter()
        .filter_map(|(key, _)| registry.get::<Value>(REPLY_TEMPLATE_KIND, &key))
        .filter(|doc| reply_suggest::visible(doc, &viewer))
        .filter_map(|doc| Some((doc["id"].as_str()?.to_owned(), doc)))
        .collect();
    let candidates: Vec<Candidate> = templates
        .iter()
        .map(|(id, doc)| {
            let folder = doc["folder"].as_str().map(str::to_owned);
            let text = format!(
                "{} {}",
                folder.as_deref().unwrap_or_default(),
                doc["body"].as_str().unwrap_or_default()
            );
            Candidate {
                id: id.clone(),
                name: doc["name"].as_str().unwrap_or_default().to_owned(),
                folder,
                indexed: reply_suggest::index_text(&text),
            }
        })
        .collect();

    let mut similar: HashMap<String, SimilarUse> = HashMap::new();
    if let Some(query) = reply_suggest::any_term_query(&reply_suggest::terms(&case_indexed))
        && !candidates.is_empty()
    {
        let rows: Vec<(String, f64, i64)> = sqlx::query_as(
            "SELECT u.template_id, max(ts_rank(s.tsv, q))::float8, count(DISTINCT u.record_id) \
               FROM reply_template_use u \
               JOIN search_index s \
                 ON s.corpus = 'record' AND s.entity_logicalname = u.entity_logicalname \
                AND s.record_id = u.record_id \
              CROSS JOIN to_tsquery('attome_search', $3) q \
              WHERE u.entity_logicalname = $1 AND u.record_id <> $2 AND s.tsv @@ q \
                AND u.used_at > NOW() - interval '365 days' \
              GROUP BY u.template_id",
        )
        .bind(&q.entity)
        .bind(q.record_id)
        .bind(&query)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?;
        for (id, best_rank, cases) in rows {
            similar.insert(id, SimilarUse { best_rank, cases });
        }
    }
    let usage: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(
        "SELECT template_id, count(*) FROM reply_template_use \
          WHERE used_at > NOW() - interval '90 days' GROUP BY template_id",
    )
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .into_iter()
    .collect();

    let empty = serde_json::Map::new();
    let fields = record.data().as_object().unwrap_or(&empty);
    let items = reply_suggest::rank(&case_indexed, &candidates, &similar, &usage, |id| {
        templates
            .get(id)
            .map(|doc| attome_model::kinds::reply_template::render(doc, channel, fields))
            .unwrap_or_default()
    });
    let total = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(Json(PaginatedResponse::new(items, total, 1, total.max(1))))
}

/// `POST /api/v1/model/reply-templates/{id}/used`.
#[derive(Deserialize, ToSchema)]
pub(crate) struct ReplyTemplateUsed {
    /// The record the reply was for.
    entity: String,
    record_id: Uuid,
}

/// Records that a reply template was used on a record (G6-T3).
///
/// The reply suggestions learn from it: what was used on similar records,
/// and how often. The caller must be able to read the record.
#[utoipa::path(
    post,
    path = "/api/v1/model/reply-templates/{id}/used",
    tag = "model",
    params(("id" = Uuid, Path, description = "The reply template's id")),
    request_body = ReplyTemplateUsed,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::Telemetry,
        None,
        "counts a reply template's use for suggestions; the reply itself is audited where it is sent"
    )))),
    responses(
        (status = 204, description = "Counted"),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller may not read the record", body = ErrorResponse),
        (status = 404, description = "No such record", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn reply_template_used(
    State(state): State<EngineState>,
    ctx: Authorized<SelfService>,
    Path(id): Path<Uuid>,
    Json(body): Json<ReplyTemplateUsed>,
) -> Result<StatusCode, AppError> {
    attome_records::entity_crud::read_record(&state, &ctx, &body.entity, body.record_id).await?;
    sqlx::query(
        "INSERT INTO reply_template_use (template_id, entity_logicalname, record_id, used_by) \
         VALUES ($1, $2, $3, $4)",
    )
    .bind(id.to_string())
    .bind(&body.entity)
    .bind(body.record_id)
    .bind(ctx.user_id)
    .execute(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize, ToSchema)]
pub(crate) struct VersionSwitchResponse {
    /// The version current before; `null` when none was.
    from: Option<i64>,
    /// The version current now. Every node switches to it on its next
    /// metadata catch-up.
    to: i64,
}

impl From<attome_model::switch::Switched> for VersionSwitchResponse {
    fn from(switched: attome_model::switch::Switched) -> Self {
        Self {
            from: switched.from,
            to: switched.to,
        }
    }
}

/// Commits a pointer move with its audit event, then loads the version on
/// this node; the other nodes follow on the doorbell.
async fn finish_switch(
    state: &EngineState,
    mut tx: attome_db::Tx<'_>,
    actor: Uuid,
    switched: attome_model::switch::Switched,
    name: &'static str,
) -> Result<Json<VersionSwitchResponse>, AppError> {
    let from = switched
        .from
        .map_or_else(|| "none".to_owned(), |v| v.to_string());
    write_security_event(
        &mut tx,
        &audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            AuditOperation::Update,
            actor,
            "metadata_current",
            None,
        )
        .named(name)
        .comment(format!("metadata version {from} -> {}", switched.to)),
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    follow_cooked(&state.base.db).await;
    Ok(Json(switched.into()))
}

/// Makes an already published metadata version current (Y8-T4). Its cooked
/// artefacts are loaded as they are; nothing is cooked.
#[utoipa::path(
    post,
    path = "/api/v1/admin/metadata/versions/{version}/switch",
    description = "Points the deployment at a recorded metadata version; every node loads it on its next catch-up (Y8-T4). Audited.",
    operation_id = "switch_metadata_version",
    tag = "admin",
    params(("version" = i64, Path, description = "A published metadata version")),
    responses(
        (status = 200, description = "Switched", body = VersionSwitchResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such published version", body = ErrorResponse),
        (status = 409, description = "Another version switch is in progress", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn switch_version(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
    Path(version): Path<i64>,
) -> Result<Json<VersionSwitchResponse>, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let switched = attome_model::switch::set_current(&mut tx, version).await?;
    finish_switch(&state, tx, ctx.user_id, switched, "metadata.version_switch").await
}

/// Rolls the metadata back one version (Y8-T4): the pointer moves to the
/// highest published version below the current one, whose artefacts are
/// kept, so nothing is cooked. Drafts and published objects are not changed;
/// the next publish cooks them again.
#[utoipa::path(
    post,
    path = "/api/v1/admin/metadata/rollback",
    description = "Points the deployment back at the version before the current one; every node follows (Y8-T4). Audited.",
    operation_id = "rollback_metadata_version",
    tag = "admin",
    responses(
        (status = 200, description = "Rolled back", body = VersionSwitchResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 409, description = "No earlier version, or another version switch is in progress", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
    extensions(("x-audit" = json!(attome_audit::security::x_audit(&[(attome_audit::AuditCategory::Configuration, AuditOperation::Update)])))),
)]
async fn rollback_version(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::DataModel>>,
) -> Result<Json<VersionSwitchResponse>, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let switched = attome_model::switch::rollback(&mut tx).await?;
    finish_switch(
        &state,
        tx,
        ctx.user_id,
        switched,
        "metadata.version_rollback",
    )
    .await
}

/// One recorded metadata version (Y8-T12).
#[derive(Serialize, ToSchema)]
pub(crate) struct MetadataVersionView {
    version: i64,
    published_at: DateTime<Utc>,
    published_by: Option<Uuid>,
    /// Whether the deployment serves this version now.
    current: bool,
    /// How many nodes have switched to it.
    nodes: i64,
}

/// Lists the recorded metadata versions, newest first, with the current one
/// marked (Y8-T12).
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/versions",
    description = "Lists the recorded metadata versions, newest first, with the current one and how many nodes serve each (Y8-T12).",
    operation_id = "list_metadata_versions",
    tag = "admin",
    params(OnePageQuery),
    responses(
        (status = 200, description = "The versions", body = PaginatedResponse<MetadataVersionView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn list_versions(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Query(page): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<MetadataVersionView>>, AppError> {
    let page = attome_model::switch::versions(&state.base.db, &page).await?;
    Ok(Json(PaginatedResponse {
        items: page
            .items
            .into_iter()
            .map(|v| MetadataVersionView {
                version: v.version,
                published_at: v.published_at,
                published_by: v.published_by,
                current: v.current,
                nodes: v.nodes,
            })
            .collect(),
        total: page.total,
        page: page.page,
        page_size: page.page_size,
        warnings: page.warnings,
    }))
}

/// One node's switch to a metadata version (Y8-T10).
#[derive(Serialize, ToSchema)]
pub(crate) struct NodeSwitchView {
    /// The node, as `host:port`.
    node_id: String,
    /// When the node started serving the version.
    switched_at: DateTime<Utc>,
}

/// The language of a version's documentation.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct VersionDocQuery {
    /// `en` (the default) or `ar`.
    pub lang: Option<String>,
}

/// A published version's documentation
///
/// AD6-T2: the documentation the publish of `version` generated: its
/// entities and fields, flows, rules and the changes since the version
/// before, as Markdown in English or Arabic. 404 until the job has written
/// it.
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/versions/{version}/docs",
    operation_id = "get_metadata_version_docs",
    tag = "admin",
    params(("version" = i64, Path, description = "A published metadata version"), VersionDocQuery),
    responses(
        (status = 200, description = "The version's documentation", body = attome_ai::builder::docs::VersionDoc),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such version, or its documentation is not written yet", body = ErrorResponse),
        (status = 422, description = "A language other than en and ar", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn version_docs(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(version): Path<i64>,
    Query(query): Query<VersionDocQuery>,
) -> Result<Json<attome_ai::builder::docs::VersionDoc>, AppError> {
    let lang = query.lang.as_deref().unwrap_or("en");
    if !attome_ai::builder::docs::LANGS.contains(&lang) {
        return Err(AppError::Validation("lang is en or ar".into()));
    }
    attome_ai::builder::docs::read_doc(&state, version, lang)
        .await?
        .map(Json)
        .ok_or(AppError::NotFound)
}

/// What switching to a metadata version would change (A22-T4).
#[derive(Serialize, ToSchema)]
pub(crate) struct VersionPreview {
    /// The version current now; `null` when none is.
    from: Option<i64>,
    /// The version previewed.
    to: i64,
    /// Artefacts it has and the current version does not.
    added: Vec<String>,
    /// Artefacts the current version has and it does not.
    removed: Vec<String>,
    /// Artefacts both have, cooked differently.
    changed: Vec<String>,
}

/// Previews a switch to a metadata version (A22-T4).
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/versions/{version}/preview",
    description = "Shows what making a recorded metadata version current would add, remove and change, before `switch` does it. Changes nothing.",
    operation_id = "preview_metadata_version",
    tag = "admin",
    params(("version" = i64, Path, description = "A published metadata version")),
    responses(
        (status = 200, description = "What would change", body = VersionPreview),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such published version", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn version_preview(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(version): Path<i64>,
) -> Result<Json<VersionPreview>, AppError> {
    let (from, changes) = attome_model::switch::preview(&state.base.db, version).await?;
    Ok(Json(VersionPreview {
        from,
        to: version,
        added: changes.added,
        removed: changes.removed,
        changed: changes.changed,
    }))
}

/// The version a version diff compares against (U7-T1).
#[derive(Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct VersionDiffQuery {
    /// The version to compare from (older or newer).
    against: i64,
}

/// Compares two recorded metadata versions (U7-T1): what the path's version
/// has that `against` lacks (`added`), lacks (`removed`) and has cooked
/// differently (`changed`). Changes nothing.
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/versions/{version}/diff",
    description = "Compares two recorded metadata versions by artefact: added, removed and changed going from `against` to the path's version (U7-T1). Changes nothing.",
    operation_id = "diff_metadata_versions",
    tag = "admin",
    params(("version" = i64, Path, description = "A published metadata version"), VersionDiffQuery),
    responses(
        (status = 200, description = "What differs", body = VersionPreview),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Either version was never published", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn version_diff(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(version): Path<i64>,
    Query(query): Query<VersionDiffQuery>,
) -> Result<Json<VersionPreview>, AppError> {
    let changes = attome_model::switch::diff(&state.base.db, query.against, version).await?;
    Ok(Json(VersionPreview {
        from: Some(query.against),
        to: version,
        added: changes.added,
        removed: changes.removed,
        changed: changes.changed,
    }))
}

/// Lists the nodes serving a metadata version, earliest switch first
/// (Y8-T10). A node missing from the list has not loaded the version yet.
#[utoipa::path(
    get,
    path = "/api/v1/admin/metadata/versions/{version}/nodes",
    description = "Lists each node's switch to a recorded metadata version, earliest first (Y8-T10).",
    operation_id = "list_metadata_version_nodes",
    tag = "admin",
    params(("version" = i64, Path, description = "A published metadata version"), OnePageQuery),
    responses(
        (status = 200, description = "The nodes that switched to the version", body = PaginatedResponse<NodeSwitchView>),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "No such published version", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn version_nodes(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::DataModel>>,
    Path(version): Path<i64>,
    Query(page): Query<OnePageQuery>,
) -> Result<Json<PaginatedResponse<NodeSwitchView>>, AppError> {
    let page = attome_model::switch::node_switches(&state.base.db, version, &page).await?;
    Ok(Json(PaginatedResponse {
        items: page
            .items
            .into_iter()
            .map(|n| NodeSwitchView {
                node_id: n.node_id,
                switched_at: n.switched_at,
            })
            .collect(),
        total: page.total,
        page: page.page,
        page_size: page.page_size,
        warnings: page.warnings,
    }))
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route("/api/v1/admin/metadata/versions", get(list_versions))
        .route(
            "/api/v1/admin/metadata/versions/{version}/switch",
            post(switch_version),
        )
        .route(
            "/api/v1/admin/metadata/versions/{version}/preview",
            get(version_preview),
        )
        .route(
            "/api/v1/admin/metadata/versions/{version}/diff",
            get(version_diff),
        )
        .route(
            "/api/v1/admin/metadata/versions/{version}/nodes",
            get(version_nodes),
        )
        .route(
            "/api/v1/admin/metadata/versions/{version}/docs",
            get(version_docs),
        )
        .route("/api/v1/admin/metadata/rollback", post(rollback_version))
        .route(
            "/api/v1/admin/metadata/{kind}/{key}/layers",
            get(layers::layer_stack),
        )
        .route(
            "/api/v1/admin/metadata/conflicts",
            get(layers::list_conflicts),
        )
        .route(
            "/api/v1/admin/metadata/conflicts/{id}/resolve",
            post(layers::resolve_conflict),
        )
        .route(
            "/api/v1/admin/metadata/{kind}/{key}/reset",
            post(layers::reset_customisation),
        )
        .route(
            "/api/v1/admin/metadata/resets/{reset_id}/undo",
            post(layers::undo_reset),
        )
        .route(
            "/api/v1/admin/metadata/upgrade-impact",
            get(layers::upgrade_impact),
        )
        .route(
            "/api/v1/admin/metadata/app-layers",
            get(layers::list_app_layers),
        )
        .route(
            "/api/v1/admin/metadata/{kind}/{key}/layers/diff",
            get(layers::layer_diff),
        )
        .route(
            "/api/v1/admin/model/option_set/{id}/merge",
            post(option_merge::merge_values),
        )
        .route(
            "/api/v1/admin/model/flow_template/{id}/instantiate",
            post(flow_template::instantiate),
        )
        .route("/api/v1/admin/model/kinds", get(list_kinds))
        .route(
            "/api/v1/admin/model/pack-objects",
            get(pack_objects::list_pack_objects),
        )
        .route("/api/v1/model/navigation/{id}", get(menu))
        .route(
            "/api/v1/model/navigation/{id}/opened",
            axum::routing::post(menu_item_opened),
        )
        .route("/api/v1/admin/model/navigation/{id}/usage", get(menu_usage))
        .route(
            "/api/v1/admin/model/dependency/{id}/impact",
            get(dependency_impact),
        )
        .route("/api/v1/admin/model/export", get(export_files))
        .route("/api/v1/admin/model/import", post(import_files))
        .route("/api/v1/admin/model/blueprint/plan", post(blueprint_plan))
        .route("/api/v1/admin/model/blueprint/apply", post(blueprint_apply))
        .route(
            "/api/v1/admin/model/blueprint/rollback",
            post(blueprint_rollback),
        )
        .route("/api/v1/admin/model/{kind}", get(list_objects))
        .route("/api/v1/admin/model/{kind}/{id}", get(get_object))
        .route(
            "/api/v1/admin/model/{kind}/{id}/versions/{version}",
            get(get_version),
        )
        .route("/api/v1/admin/model/{kind}/{id}/history", get(get_history))
        .route("/api/v1/admin/model/{kind}/{id}/diff", get(get_diff))
        .route(
            "/api/v1/admin/model/{kind}/{id}/references",
            get(get_references),
        )
        .route("/api/v1/admin/model/{kind}/{id}/validate", post(validate))
        .route(
            "/api/v1/admin/model/{kind}/{id}/commands",
            post(apply_commands),
        )
        .route("/api/v1/admin/model/{kind}/{id}/publish", post(publish))
        .route(
            "/api/v1/admin/model/{kind}/{id}/impact",
            get(publish_impact_report),
        )
        .route("/api/v1/admin/model/apps/{app}/retire", post(retire_app))
        .route("/api/v1/model/forms/{id}/plan", get(form_plan))
        .route(
            "/api/v1/model/entities/{entity}/default-form",
            get(default_form_plan),
        )
        .route(
            "/api/v1/model/entities/{entity}/runtime-form",
            get(runtime_form),
        )
        .route(
            "/api/v1/model/entities/{entity}/record-page",
            get(record_page),
        )
        .route("/api/v1/model/tours", get(tours))
        .route("/api/v1/model/reply-suggestions", get(reply_suggestions))
        .route(
            "/api/v1/model/reply-templates/{id}/used",
            post(reply_template_used),
        )
}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(
        menu_item_opened,
        menu_usage,
        dependency_impact,
        list_kinds,
        list_objects,
        get_object,
        get_version,
        get_history,
        get_diff,
        get_references,
        validate,
        apply_commands,
        publish,
        publish_impact_report,
        retire_app,
        switch_version,
        version_preview,
        version_diff,
        list_versions,
        version_nodes,
        version_docs,
        rollback_version,
        option_merge::merge_values,
        layers::layer_stack,
        layers::layer_diff,
        layers::list_conflicts,
        layers::resolve_conflict,
        layers::reset_customisation,
        layers::undo_reset,
        layers::upgrade_impact,
        layers::list_app_layers,
        flow_template::instantiate,
        pack_objects::list_pack_objects,
        record_page,
        export_files,
        import_files,
        blueprint_plan,
        blueprint_apply,
        blueprint_rollback,
        menu,
        form_plan,
        default_form_plan,
        runtime_form,
        tours,
        reply_suggestions,
        reply_template_used
    ),
    components(schemas(
        KindView,
        ObjectSummaryView,
        ObjectVersionView,
        VersionSummaryView,
        PatchOpView,
        ReferenceView,
        IssueView,
        ValidateRequest,
        ModelValidateResponse,
        CommandsRequest,
        CommandsResponse,
        ModelPublishResponse,
        VersionSwitchResponse,
        NodeSwitchView,
        MetadataVersionView,
        option_merge::MergeValuesRequest,
        option_merge::MergeValuesQueued,
        layers::LayerValueView,
        layers::PropertyStackView,
        layers::LayerDifferenceView,
        layers::LayerConflictView,
        layers::ResolveConflictBody,
        layers::ResetBody,
        layers::ResetChangeView,
        layers::ResetView,
        layers::UpgradeImpactView,
        flow_template::InstantiateRequest,
        flow_template::InstantiateResponse,
        pack_objects::PackObjectRow,
        RecordPageRef,
        ModelFile,
        ModelFiles,
        MenuView,
        BlueprintItem,
        BlueprintPlan,
        BlueprintApplied,
        BlueprintAppliedItem,
        BlueprintRollback,
        ImportResponse,
        FormPlan,
        FormPlanSection,
        FormPlanField
    ))
)]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod impact_tests {
    use super::*;

    /// AD8-T1: the publish checks' issues reach the report as plain
    /// `{path, code, message}` objects, and access kinds are named.
    /// AA14-T9: a view over the cost line warns with its rows and cost; one
    /// under it says nothing.
    #[test]
    fn a_slow_view_warns_and_a_quick_one_does_not() {
        assert_eq!(view_cost_message(VIEW_COST_WARNING, 10), None);
        let warning = view_cost_message(2_500_000.0, 1_000_000).expect("slow");
        assert!(warning.contains("1000000 rows"), "{warning}");
        assert!(warning.contains("2500000"), "{warning}");
    }

    #[test]
    fn the_impact_report_lists_issues_and_names_access_kinds() {
        let issues = vec![Issue::new(
            "/columns/0",
            "required",
            "a column names its attribute",
        )];
        let json = issues_json(&issues);
        assert_eq!(json[0]["path"], "/columns/0");
        assert_eq!(json[0]["code"], "required");
        assert_eq!(json[0]["message"], "a column names its attribute");
        assert!(SECURITY_KINDS.contains(&attome_model::kinds::SHARING_RULE.as_str()));
        assert!(SECURITY_KINDS.contains(&attome_model::kinds::agent::AGENT.as_str()));
        let first = store::json_diff(&Value::Null, &serde_json::json!({ "a": 1 }));
        assert_eq!(first.len(), 1, "a first publish is one change");
    }
}

#[cfg(test)]
mod menu_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tours_are_filtered_by_role_and_sorted_by_route() {
        let sales = Uuid::now_v7();
        let support = Uuid::now_v7();
        let tour = |id: &str, route: &str, roles: Vec<Uuid>| {
            json!({
                "id": id, "name": id, "route": route, "roles": roles, "auto_start": true,
                "title": { "en": id }, "steps": [{ "selector": "#x", "text": { "en": "x" } }]
            })
        };
        let all = vec![
            tour("deals", "/xrm/entity/opportunity", vec![sales]),
            tour("home", "/xrm", vec![]),
            tour("cases", "/xrm/entity/service_ticket", vec![support]),
        ];
        let ids = |views: Vec<TourView>| views.into_iter().map(|v| v.id).collect::<Vec<_>>();
        assert_eq!(ids(tours_for(&all, &[sales], false)), ["home", "deals"]);
        assert_eq!(ids(tours_for(&all, &[], false)), ["home"]);
        assert_eq!(ids(tours_for(&all, &[], true)), ["home", "deals", "cases"]);
        let no_route = json!({ "id": "x", "steps": [] });
        assert!(tours_for(&[no_route], &[], true).is_empty());
    }

    #[test]
    fn menu_item_paths_name_each_item_by_group() {
        let menu = json!({ "groups": [
            { "label": "Sales", "items": [{ "label": "Accounts" }, { "label": "Deals" }] },
            { "label": "Help", "items": [{ "label": "Guide" }] }
        ] });
        assert_eq!(
            menu_item_paths(&menu),
            vec![
                "Sales/Accounts".to_owned(),
                "Sales/Deals".to_owned(),
                "Help/Guide".to_owned()
            ]
        );
    }

    #[test]
    fn a_menu_shows_each_role_only_its_items_and_landing() {
        let (sales, support) = (Uuid::now_v7(), Uuid::now_v7());
        let menu = json!({
            "groups": [
                { "label": "Sales", "items": [
                    { "label": "Accounts", "kind": "url", "url": "/a", "roles": [sales.to_string()] },
                    { "label": "Help", "kind": "url", "url": "/h" }
                ] },
                { "label": "Support", "items": [
                    { "label": "Cases", "kind": "url", "url": "/c", "roles": [support.to_string()] }
                ] }
            ],
            "landing": [{ "role": support.to_string(), "item": "Support/Cases" }]
        });
        let (groups, landing) = menu_for(&menu, &[sales], false);
        assert_eq!(groups.len(), 1, "the support group has nothing for sales");
        assert_eq!(groups[0]["items"].as_array().map(Vec::len), Some(2));
        assert!(
            groups[0]["items"][0].get("roles").is_none(),
            "roles are not sent"
        );
        assert_eq!(landing, None);
        let (groups, landing) = menu_for(&menu, &[support], false);
        assert_eq!(groups.len(), 2);
        assert_eq!(landing.as_deref(), Some("Support/Cases"));
        let (groups, _) = menu_for(&menu, &[], true);
        assert_eq!(groups.len(), 2, "an administrator sees everything");
    }

    #[test]
    fn a_menu_is_an_app_for_whoever_sees_something_in_it() {
        let (id, sales) = (Uuid::now_v7(), Uuid::now_v7());
        let mut menu = json!({
            "name": "sales",
            "groups": [{ "label": "Boards", "items": [
                { "label": "Pipeline", "kind": "url", "url": "/p", "roles": [sales.to_string()] }
            ] }],
            "settings": { "name": " Sales ", "icon": "las la-chart-line" }
        });
        let app = menu_app(id, &menu, &[sales], false).expect("sales sees the board");
        assert_eq!(app.name, "Sales");
        assert_eq!(app.icon.as_deref(), Some("las la-chart-line"));
        assert!(menu_app(id, &menu, &[], false).is_none(), "nothing in it");
        menu["settings"] = json!({ "name": "" });
        let app = menu_app(id, &menu, &[], true).expect("an administrator sees all");
        assert_eq!((app.name.as_str(), app.icon), ("sales", None));
    }

    // regression: only a form in an app's menu led anywhere.
    #[test]
    fn every_item_of_a_menu_has_the_address_it_opens() {
        let (view, form, other) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
        let list_of = HashMap::from([(view, "deal".to_owned())]);
        let form_of = HashMap::from([(form, "lead".to_owned())]);
        let route = |kind: &str, target: Uuid| {
            let item = json!({ "label": "x", "kind": kind, "target": target.to_string() });
            menu_route(&item, &list_of, &form_of)
        };
        assert_eq!(
            route("view", view),
            Some(format!("/xrm/entity/deal/list?view={view}"))
        );
        assert_eq!(
            route("form", form).as_deref(),
            Some("/xrm/entity/lead/form")
        );
        assert_eq!(route("page", other), Some(format!("/xrm/pages/{other}")));
        assert_eq!(
            route("dashboard", other),
            Some(format!("/xrm/dashboard/view?id={other}"))
        );
        assert_eq!(route("view", other), None, "the view is gone");
        assert_eq!(route("flow", other), None, "no page shows a flow");
        let link = |url: &str| {
            menu_route(
                &json!({ "label": "x", "kind": "url", "url": url }),
                &list_of,
                &form_of,
            )
        };
        assert_eq!(link("/xrm/my-work").as_deref(), Some("/xrm/my-work"));
        assert_eq!(link("https://acme.sa/help"), None, "it leaves the app");
    }
}

#[cfg(test)]
mod runtime_form_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn runtime_form_is_read_per_entity() {
        let id = Uuid::now_v7();
        let setting = json!({ "deal": id.to_string(), "lead": "not an id" });
        assert_eq!(runtime_form_for(&setting, "deal"), Some(id));
        assert_eq!(runtime_form_for(&setting, "lead"), None);
        assert_eq!(runtime_form_for(&setting, "account"), None);
        assert_eq!(runtime_form_for(&json!({}), "deal"), None);
    }

    fn form(entity: Uuid, name: &str, kind: Option<&str>, targeting: Option<Value>) -> CookedForm {
        CookedForm {
            entity,
            name: name.to_owned(),
            sections: Vec::new(),
            form_kind: kind.map(str::to_owned),
            tabs: Vec::new(),
            targeting,
        }
    }

    fn lookup(name: &str, target: Option<Uuid>) -> AttrInfo {
        serde_json::from_value(json!({
            "logicalname": name, "field_type_int": 11, "is_sensitive": false,
            "is_sortable": true, "is_filterable": true, "lookup_entity_ref": target,
        }))
        .expect("an attribute as the registry holds it")
    }

    // regression: related lists were kept with the form and never drawn.
    #[test]
    fn a_related_list_follows_the_lookup_to_the_form_s_record() {
        let (account, contact) = (Uuid::now_v7(), Uuid::now_v7());
        let attrs = [
            lookup("agency_ref", Some(account)),
            lookup("account_ref", Some(account)),
            lookup("contact_ref", Some(contact)),
        ];
        let found = |named: Option<&str>| {
            followed_lookup(&attrs, account, "account", named).map(|a| a.logicalname.as_str())
        };
        assert_eq!(found(None), Some("account_ref"));
        assert_eq!(found(Some("agency_ref")), Some("agency_ref"));
        // A lookup to something else would list the wrong records.
        assert_eq!(found(Some("contact_ref")), None);
        let other = followed_lookup(&attrs[..1], account, "account", None);
        assert_eq!(other.map(|a| a.logicalname.as_str()), Some("agency_ref"));
        assert!(followed_lookup(&attrs, Uuid::now_v7(), "deal", None).is_none());
    }

    // feature: A12
    #[test]
    fn an_entity_s_own_form_is_its_untargeted_main_form_named_after_it() {
        let deal = Uuid::now_v7();
        let other = Uuid::now_v7();
        let own = Uuid::now_v7();
        let own_key = format!("form:{own}");
        let forms = [
            (
                "form:quick".to_owned(),
                form(deal, "deal", Some("quick_create"), None),
            ),
            (
                "form:targeted".to_owned(),
                form(deal, "deal", None, Some(json!({"roles": ["sales"]}))),
            ),
            (
                "form:renamed".to_owned(),
                form(deal, "deal_wide", Some("main"), None),
            ),
            (
                "form:elsewhere".to_owned(),
                form(other, "deal", Some("main"), None),
            ),
            (own_key, form(deal, "deal", Some("main"), Some(Value::Null))),
        ];
        let found = own_form(forms.iter().map(|(k, f)| (k.as_str(), f)), deal, "deal");
        assert_eq!(found, Some(own));
        assert_eq!(
            own_form(
                forms.iter().take(4).map(|(k, f)| (k.as_str(), f)),
                deal,
                "deal"
            ),
            None,
            "a quick-create, targeted, differently named or other entity's form is not the entity's own",
        );
    }
}
