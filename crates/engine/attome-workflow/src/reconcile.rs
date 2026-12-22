//! The changeset applier's writes for workflows, by logical name: the
//! definition, its draft graph, its publish and its retirement. Each changes
//! nothing when the deployment already has the wanted state, so an apply
//! that starts again after a stop ends the same.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_core::EngineState;
use attome_core::changeset::{Layer, Recording};
use attome_db::DbPool;
use attome_types::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

/// A workflow as configuration carries it: the definition and its published
/// graph.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, sqlx::FromRow)]
pub struct WorkflowDef {
    pub logicalname: String,
    pub name: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    #[serde(default = "default_true")]
    pub is_active: bool,
    /// Absent when no version is published.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Option<Object>)]
    pub graph: Option<Value>,
}

fn default_kind() -> String {
    "flow".to_owned()
}

fn default_true() -> bool {
    true
}

/// Every live flow no platform release owns, with its published graph.
/// Journeys, nurtures and sequences are built and run by the people of one
/// deployment and stay there.
pub async fn export_workflows(db: &DbPool) -> Result<Vec<WorkflowDef>, AppError> {
    sqlx::query_as(
        "SELECT d.logicalname, d.name, d.kind, d.is_active, \
                (SELECT v.graph FROM workflow_definition_version v \
                  WHERE v.definition_id = d.id AND v.status = 'published' \
                  ORDER BY v.version_number DESC LIMIT 1) AS graph \
         FROM workflow_definition d \
         WHERE d.is_deleted = FALSE AND d.kind = 'flow' AND d.owner_layer <> 'platform' \
         ORDER BY d.logicalname",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

async fn lock(tx: &mut attome_db::Tx<'_>, key: String) -> Result<(), AppError> {
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock($1, hashtext($2))")
        .bind(crate::ADVISORY_LOCK_NAMESPACE)
        .bind(key)
        .fetch_one(&mut **tx)
        .await
        .map_err(AppError::internal)?;
    if locked {
        Ok(())
    } else {
        Err(AppError::Conflict(
            "another request is changing this workflow",
        ))
    }
}

async fn audit(
    state: &EngineState,
    tx: &mut attome_db::Tx<'_>,
    actor: Option<Uuid>,
    operation: AuditOperation,
    (entity, id): (&'static str, Uuid),
    name: &'static str,
) -> Result<(), AppError> {
    write_security_event(
        tx,
        &attome_audit::audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            operation,
            actor.unwrap_or(Uuid::nil()),
            entity,
            Some(id),
        )
        .named(name),
    )
    .await?;
    Ok(())
}

async fn live_id(
    conn: &mut sqlx::PgConnection,
    logicalname: &str,
) -> Result<Option<Uuid>, AppError> {
    sqlx::query_scalar(
        "SELECT id FROM workflow_definition WHERE logicalname = $1 AND is_deleted = FALSE",
    )
    .bind(logicalname)
    .fetch_optional(conn)
    .await
    .map_err(AppError::internal)
}

fn missing(logicalname: &str) -> AppError {
    AppError::Validation(format!("workflow {logicalname} does not exist here"))
}

/// Creates or updates the definition of `def` (its graph is
/// [`set_draft`]'s and [`publish`]'s). Answers whether anything changed.
pub async fn upsert_definition(
    state: &EngineState,
    actor: Option<Uuid>,
    layer: Layer,
    def: &WorkflowDef,
) -> Result<bool, AppError> {
    crate::admin::check_definition(&def.logicalname, &def.name, &def.kind)?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    lock(
        &mut tx,
        format!("attome-workflow/create-definition:{}", def.logicalname),
    )
    .await?;
    // A retired definition keeps its name, so a promotion that brings the
    // workflow back restores the row.
    let row: Option<(Uuid, String, String, bool, bool)> = sqlx::query_as(
        "SELECT id, name, kind, is_active, is_deleted FROM workflow_definition \
         WHERE logicalname = $1 ORDER BY is_deleted, updated_at DESC LIMIT 1 FOR UPDATE",
    )
    .bind(&def.logicalname)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let (id, operation) = match row {
        Some((_, _, kind, _, _)) if kind != def.kind => {
            return Err(AppError::Validation(format!(
                "workflow {} is a {kind} here and a {} in the changeset; its kind is fixed once \
                 created",
                def.logicalname, def.kind
            )));
        }
        Some((_, name, _, is_active, false)) if name == def.name && is_active == def.is_active => {
            return Ok(false);
        }
        Some((id, ..)) => {
            sqlx::query(
                "UPDATE workflow_definition \
                 SET name = $2, is_active = $3, is_deleted = FALSE, updated_at = NOW(), \
                     row_version = row_version + 1 \
                 WHERE id = $1",
            )
            .bind(id)
            .bind(&def.name)
            .bind(def.is_active)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (id, AuditOperation::Update)
        }
        None => {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO workflow_definition \
                     (id, logicalname, name, created_by, created_at, updated_at, owner_layer, \
                      kind, is_active) \
                 VALUES ($1, $2, $3, $4, NOW(), NOW(), $5, $6, $7)",
            )
            .bind(id)
            .bind(&def.logicalname)
            .bind(&def.name)
            .bind(actor)
            .bind(layer.as_str())
            .bind(&def.kind)
            .bind(def.is_active)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (id, AuditOperation::Create)
        }
    };
    audit(
        state,
        &mut tx,
        actor,
        operation,
        ("workflow_definition", id),
        "changeset.apply.upsert_workflow",
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}

/// Makes `graph` the workflow's draft: its newest draft is replaced, or a
/// new version is added. Nothing changes when the newest draft, or the
/// published version when there is no draft, already is `graph`.
pub async fn set_draft(
    state: &EngineState,
    actor: Option<Uuid>,
    logicalname: &str,
    graph: &Value,
) -> Result<bool, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let definition = live_id(&mut tx, logicalname)
        .await?
        .ok_or_else(|| missing(logicalname))?;
    lock(
        &mut tx,
        format!("attome-workflow/create-version:{definition}"),
    )
    .await?;
    let newest: Option<(Uuid, String, Value)> = sqlx::query_as(
        "SELECT id, status, graph FROM workflow_definition_version \
         WHERE definition_id = $1 AND status IN ('draft', 'published') \
         ORDER BY (status = 'draft') DESC, version_number DESC LIMIT 1",
    )
    .bind(definition)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let (id, operation) = match newest {
        Some((_, _, live)) if live == *graph => return Ok(false),
        Some((id, status, _)) if status == "draft" => {
            sqlx::query(
                "UPDATE workflow_definition_version \
                 SET graph = $2, row_version = row_version + 1 \
                 WHERE id = $1 AND status = 'draft'",
            )
            .bind(id)
            .bind(graph)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (id, AuditOperation::Update)
        }
        _ => {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO workflow_definition_version \
                     (id, definition_id, version_number, graph, status, created_at) \
                 SELECT $1, $2, COALESCE(MAX(version_number), 0) + 1, $3, 'draft', NOW() \
                 FROM workflow_definition_version WHERE definition_id = $2",
            )
            .bind(id)
            .bind(definition)
            .bind(graph)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
            (id, AuditOperation::Create)
        }
    };
    audit(
        state,
        &mut tx,
        actor,
        operation,
        ("workflow_definition_version", id),
        "changeset.apply.set_workflow_draft",
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}

/// Publishes the workflow's newest draft with every check the publish route
/// makes, as the person the changeset is applied for. A workflow with no
/// draft and a published version is already there.
pub async fn publish(
    state: &EngineState,
    actor: Option<Uuid>,
    layer: Layer,
    logicalname: &str,
) -> Result<bool, AppError> {
    let (definition, draft, published): (Uuid, Option<Uuid>, bool) = sqlx::query_as(
        "SELECT d.id, \
                (SELECT v.id FROM workflow_definition_version v \
                  WHERE v.definition_id = d.id AND v.status = 'draft' \
                  ORDER BY v.version_number DESC LIMIT 1), \
                EXISTS (SELECT 1 FROM workflow_definition_version v \
                         WHERE v.definition_id = d.id AND v.status = 'published') \
         FROM workflow_definition d WHERE d.logicalname = $1 AND d.is_deleted = FALSE",
    )
    .bind(logicalname)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or_else(|| missing(logicalname))?;
    let Some(draft) = draft else {
        return if published {
            Ok(false)
        } else {
            Err(AppError::Validation(format!(
                "workflow {logicalname} has no version to publish"
            )))
        };
    };
    let actor = actor.ok_or_else(|| {
        AppError::Validation(format!(
            "workflow {logicalname} is published as the person applying the change; this apply \
             has none"
        ))
    })?;
    let ctx = attome_security::resolver::resolve_uncached(&state.base.db, actor).await?;
    crate::admin::publish_draft(
        state,
        &ctx,
        &Recording::Applying { layer },
        definition,
        draft,
    )
    .await?;
    Ok(true)
}

/// Retires the workflow. Answers whether there was one.
pub async fn retire(
    state: &EngineState,
    actor: Option<Uuid>,
    logicalname: &str,
) -> Result<bool, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let id: Option<Uuid> = sqlx::query_scalar(
        "UPDATE workflow_definition \
         SET is_deleted = TRUE, is_active = FALSE, updated_at = NOW() \
         WHERE logicalname = $1 AND is_deleted = FALSE RETURNING id",
    )
    .bind(logicalname)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let Some(id) = id else {
        return Ok(false);
    };
    audit(
        state,
        &mut tx,
        actor,
        AuditOperation::SoftDelete,
        ("workflow_definition", id),
        "changeset.apply.retire_workflow",
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}
