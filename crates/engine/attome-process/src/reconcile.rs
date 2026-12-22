//! The changeset applier's writes for process case definitions, by name.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, write_security_event};
use attome_core::EngineState;
use attome_core::changeset::Layer;
use attome_db::DbPool;
use attome_types::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::case_def_admin::{lock_name, validate_body};

/// A case definition as configuration carries it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, sqlx::FromRow)]
pub struct CaseDef {
    pub name: String,
    pub source: String,
    #[serde(default)]
    #[schema(value_type = Object)]
    pub activity_mapping: Value,
    #[serde(default)]
    #[schema(value_type = Object)]
    pub resource_mapping: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility_privilege: Option<String>,
    #[serde(default = "default_true")]
    pub is_active: bool,
}

fn default_true() -> bool {
    true
}

/// Every live case definition no platform release owns.
pub async fn export_case_defs(db: &DbPool) -> Result<Vec<CaseDef>, AppError> {
    sqlx::query_as(
        "SELECT name, source, activity_mapping, resource_mapping, visibility_privilege, \
                is_active \
         FROM process_case_def \
         WHERE is_deleted = false AND owner_layer <> 'platform' ORDER BY name",
    )
    .fetch_all(db)
    .await
    .map_err(AppError::internal)
}

async fn audit(
    state: &EngineState,
    tx: &mut attome_db::Tx<'_>,
    actor: Option<Uuid>,
    operation: AuditOperation,
    id: Uuid,
    name: &'static str,
) -> Result<(), AppError> {
    write_security_event(
        tx,
        &attome_audit::audit_service(state),
        SecurityEvent::new(
            MandatoryCategory::Configuration,
            operation,
            actor.unwrap_or(Uuid::nil()),
            "process_case_def",
            Some(id),
        )
        .named(name),
    )
    .await?;
    Ok(())
}

/// Creates or updates the case definition `def` names. Answers whether
/// anything changed. Its source is fixed once created.
pub async fn upsert_case_def(
    state: &EngineState,
    actor: Option<Uuid>,
    layer: Layer,
    def: &CaseDef,
) -> Result<bool, AppError> {
    let (name, _) = validate_body(&def.name, &def.source)?;
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    lock_name(&mut tx, &name).await?;
    let live: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT id, source FROM process_case_def \
         WHERE name = $1 AND is_deleted = false FOR UPDATE",
    )
    .bind(&name)
    .fetch_optional(&mut *tx)
    .await
    .map_err(AppError::internal)?;
    let (id, operation) = match live {
        Some((_, source)) if source != def.source => {
            return Err(AppError::Validation(format!(
                "case type {name} reads {source} here and {} in the changeset; its source is \
                 fixed once created",
                def.source
            )));
        }
        Some((id, _)) => {
            let changed = sqlx::query(
                "UPDATE process_case_def \
                 SET activity_mapping = $2, resource_mapping = $3, visibility_privilege = $4, \
                     is_active = $5, updated_at = NOW(), row_version = row_version + 1 \
                 WHERE id = $1 \
                   AND (activity_mapping, resource_mapping, visibility_privilege, is_active) \
                       IS DISTINCT FROM ($2, $3, $4, $5)",
            )
            .bind(id)
            .bind(&def.activity_mapping)
            .bind(&def.resource_mapping)
            .bind(&def.visibility_privilege)
            .bind(def.is_active)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?
            .rows_affected();
            if changed == 0 {
                return Ok(false);
            }
            (id, AuditOperation::Update)
        }
        None => {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO process_case_def \
                     (id, name, source, activity_mapping, resource_mapping, \
                      visibility_privilege, is_active, owner_layer) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(id)
            .bind(&name)
            .bind(&def.source)
            .bind(&def.activity_mapping)
            .bind(&def.resource_mapping)
            .bind(&def.visibility_privilege)
            .bind(def.is_active)
            .bind(layer.as_str())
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
        id,
        "changeset.apply.upsert_case_def",
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}

/// Retires the case definition `name`. Answers whether there was one.
pub async fn retire_case_def(
    state: &EngineState,
    actor: Option<Uuid>,
    name: &str,
) -> Result<bool, AppError> {
    let mut tx = attome_db::tx::begin(&state.base.db).await?;
    let id: Option<Uuid> = sqlx::query_scalar(
        "UPDATE process_case_def \
         SET is_deleted = true, is_active = false, updated_at = NOW(), \
             row_version = row_version + 1 \
         WHERE name = $1 AND is_deleted = false RETURNING id",
    )
    .bind(name)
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
        id,
        "changeset.apply.retire_case_def",
    )
    .await?;
    attome_db::tx::commit(tx).await?;
    Ok(true)
}
