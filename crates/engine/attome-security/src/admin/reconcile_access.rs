//! The changeset applier's writes for a role's bulk fields and an entity's
//! default shares: the admin routes' writes, by name instead of id, changing
//! nothing when the deployment already has the wanted state.

use attome_audit::AuditOperation;
use attome_audit::security::{MandatoryCategory, SecurityEvent, SecurityTx};
use attome_core::EngineState;
use attome_core::changeset::Layer;
use attome_db::DbPool;
use attome_types::AppError;
use uuid::Uuid;

use super::bulk_fields::{BulkField, BulkFieldMode, load, validate, write_fields};
use super::shared::{
    invalidate_sync_all, lock_live_role, mark_role_customized, resolve_entity_ref,
};
use super::shares::{capability_to_i16, resolve_principal};
use crate::db::users_holding_role;

fn event(
    actor: Option<Uuid>,
    operation: AuditOperation,
    entity: &'static str,
    id: Option<Uuid>,
    name: &'static str,
) -> SecurityEvent {
    SecurityEvent::new(
        MandatoryCategory::Access,
        operation,
        actor.unwrap_or(Uuid::nil()),
        entity,
        id,
    )
    .named(name)
}

/// Sets the bulk fields of the live role `role`. Answers whether anything
/// changed.
pub async fn set_role_bulk_fields(
    state: &EngineState,
    actor: Option<Uuid>,
    role: &str,
    mode: BulkFieldMode,
    fields: &[BulkField],
) -> Result<bool, AppError> {
    validate(state, fields)?;
    let mut wanted = fields.to_vec();
    wanted.sort();
    wanted.dedup();
    let role_id: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM role WHERE name = $1 AND is_deleted = false LIMIT 1")
            .bind(role)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?;
    let role_id =
        role_id.ok_or_else(|| AppError::Validation(format!("role {role} does not exist here")))?;
    let live = load(state, role_id).await?;
    if live.mode == mode && live.fields == wanted {
        return Ok(false);
    }
    let mut tx = SecurityTx::begin(
        state,
        event(
            actor,
            AuditOperation::Update,
            "role",
            Some(role_id),
            "changeset.apply.set_role_bulk_fields",
        ),
    )
    .await?;
    let (_, owner) = lock_live_role(&mut tx, role_id)
        .await?
        .ok_or(AppError::NotFound)?;
    write_fields(tx.tx(), role_id, mode, &wanted, owner).await?;
    mark_role_customized(&mut *tx, role_id).await?;
    tx.commit().await?;
    invalidate_sync_all(
        &state.base.security,
        users_holding_role(&state.base.db, role_id).await?,
    )
    .await?;
    Ok(true)
}

/// A default share key, `team:<name>:<capability>` or
/// `user:<email>:<capability>`, as `(is_team, principal, capability)`. Pure.
fn split_share(key: &str) -> Option<(bool, &str, &str)> {
    let (kind, rest) = key.split_once(':')?;
    let (principal, capability) = rest.rsplit_once(':')?;
    match kind {
        "team" => Some((true, principal, capability)),
        "user" => Some((false, principal, capability)),
        _ => None,
    }
}

/// The principal and capability a default share key names here; a
/// `Validation` error when this deployment has no such team or user.
pub async fn resolve_default_share(db: &DbPool, share: &str) -> Result<(i16, Uuid, i16), AppError> {
    let (is_team, principal, capability) = split_share(share)
        .ok_or_else(|| AppError::Validation(format!("\"{share}\" is not a default share key")))?;
    let (kind, id) = if is_team {
        resolve_principal(db, None, Some(principal)).await?
    } else {
        resolve_principal(db, Some(principal), None).await?
    };
    Ok((kind, id, capability_to_i16(capability)?))
}

/// Creates (`wanted`) or removes the default share `share` of `entity`.
/// Answers whether anything changed.
pub async fn set_entity_default_share(
    state: &EngineState,
    actor: Option<Uuid>,
    layer: Layer,
    entity: &str,
    share: &str,
    wanted: bool,
) -> Result<bool, AppError> {
    let entity_ref = resolve_entity_ref(&state.base.db, entity).await?;
    let (principal_type, principal_id, capability) =
        resolve_default_share(&state.base.db, share).await?;
    let (operation, name) = if wanted {
        (
            AuditOperation::Grant,
            "changeset.apply.set_entity_default_share",
        )
    } else {
        (
            AuditOperation::Revoke,
            "changeset.apply.remove_entity_default_share",
        )
    };
    let live: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM entity_default_share \
         WHERE entity_ref = $1 AND principal_type = $2 AND principal_id = $3 AND capability = $4",
    )
    .bind(entity_ref)
    .bind(principal_type)
    .bind(principal_id)
    .bind(capability)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?;
    if live.is_some() == wanted {
        return Ok(false);
    }
    let id = live.unwrap_or_else(Uuid::now_v7);
    let mut tx = SecurityTx::begin(
        state,
        event(actor, operation, "entity_default_share", Some(id), name),
    )
    .await?;
    if wanted {
        sqlx::query(
            "INSERT INTO entity_default_share \
                 (id, entity_ref, principal_type, principal_id, capability, granted_by, \
                  owner_layer) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (entity_ref, principal_type, principal_id, capability) DO NOTHING",
        )
        .bind(id)
        .bind(entity_ref)
        .bind(principal_type)
        .bind(principal_id)
        .bind(capability)
        .bind(actor)
        .bind(layer.as_str())
        .execute(&mut *tx)
        .await
        .map_err(AppError::internal)?;
    } else {
        sqlx::query("DELETE FROM entity_default_share WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(AppError::internal)?;
    }
    tx.commit().await?;
    if principal_type == 0 {
        state.base.security.invalidate_sync(principal_id).await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_share_key_splits_at_its_first_and_last_colon() {
        assert_eq!(
            split_share("team:EMEA: West:view"),
            Some((true, "EMEA: West", "view"))
        );
        assert_eq!(
            split_share("user:a@b.test:deny"),
            Some((false, "a@b.test", "deny"))
        );
        assert_eq!(split_share("role:x:view"), None);
        assert_eq!(split_share("team"), None);
    }
}
