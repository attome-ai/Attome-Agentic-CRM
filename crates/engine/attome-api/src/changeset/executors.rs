//! The applier's executors for what other engines own: workflows, case
//! types, data domains, default shares, role bulk fields, label removal and
//! rule publishing. Each calls its owner's write; [`refusal`] is what a plan
//! says when that write could not succeed here.

use std::collections::{HashMap, HashSet};

use attome_core::EngineState;
use attome_core::changeset::{Layer, Op, Recording};
use attome_db::DbPool;
use attome_security::admin::{BulkField, BulkFieldMode};
use attome_types::AppError;
use serde_json::Value;
use uuid::Uuid;

use super::plan::DocOp;
use crate::bundle::model::{Bundle, DataDomainDef};
use crate::bundle::model_objects::{collect_ids, held_by, name_ids, names_of};
use crate::model_admin::pack_objects::{
    ObjectIds, collect_references, replace_references, resolve,
};

/// The operations [`run`] executes.
pub(super) fn handles(op: Op) -> bool {
    matches!(
        op,
        Op::UpsertWorkflow
            | Op::SetWorkflowDraft
            | Op::PublishWorkflow
            | Op::RetireWorkflow
            | Op::UpsertCaseDef
            | Op::RetireCaseDef
            | Op::SetRoleBulkFields
            | Op::SetEntityDefaultShare
            | Op::RemoveEntityDefaultShare
            | Op::UpsertDataDomain
            | Op::PublishRule
            | Op::ClearLabel
    )
}

/// `value` with the ids of entities, fields, views, queries, roles and model
/// objects replaced by names.
pub(crate) async fn with_names(
    conn: &mut sqlx::PgConnection,
    mut value: Value,
) -> Result<Value, AppError> {
    let mut ids = HashSet::new();
    collect_ids(&value, &mut ids);
    let names = names_of(conn, &ids.into_iter().collect::<Vec<_>>()).await?;
    name_ids(&mut value, &names);
    Ok(value)
}

/// `value` with names replaced by this deployment's ids.
async fn with_ids(db: &DbPool, mut value: Value) -> Result<Value, AppError> {
    let mut references = Vec::new();
    collect_references(&value, &mut references);
    let mut found: HashMap<String, Uuid> = HashMap::new();
    for reference in references {
        let id = resolve(db, &reference, &ObjectIds::new())
            .await?
            .ok_or_else(|| {
                AppError::Validation(format!("{reference} does not exist on this deployment"))
            })?;
        found.insert(reference, id);
    }
    replace_references(&mut value, &found);
    Ok(value)
}

fn required<'a>(op: &'a DocOp, key: &str) -> Result<&'a Value, AppError> {
    op.arg(key)
        .ok_or_else(|| AppError::Validation(format!("args.{key} is required")))
}

/// `args.fields` and `args.mode` of `set_role_bulk_fields`.
fn bulk_fields(op: &DocOp) -> Result<(BulkFieldMode, Vec<BulkField>), AppError> {
    let fields = serde_json::from_value(required(op, "fields")?.clone())
        .map_err(|e| AppError::Validation(format!("args.fields: {e}")))?;
    let mode = match op.arg("mode") {
        None => BulkFieldMode::Listed,
        Some(mode) => serde_json::from_value(mode.clone())
            .map_err(|e| AppError::Validation(format!("args.mode: {e}")))?,
    };
    Ok((mode, fields))
}

/// Why `op` could not run here, or `None`. `expected` is the configuration
/// with the changeset's other operations in place.
pub(super) async fn refusal(
    db: &DbPool,
    op: &DocOp,
    expected: &Bundle,
) -> Result<Option<String>, AppError> {
    let invalid = |reason: String| Some(format!("invalid_operation: {reason}"));
    match op.op {
        Op::UpsertWorkflow => Ok(op
            .definition::<attome_workflow::reconcile::WorkflowDef>()
            .err()
            .and_then(invalid)),
        Op::UpsertCaseDef => Ok(op
            .definition::<attome_process::reconcile::CaseDef>()
            .err()
            .and_then(invalid)),
        Op::UpsertDataDomain => Ok(op.definition::<DataDomainDef>().err().and_then(invalid)),
        Op::SetRoleBulkFields => Ok(bulk_fields(op).err().map(|e| e.to_string())),
        Op::SetWorkflowDraft => {
            let Some(graph) = op.arg("graph") else {
                return Ok(invalid("args.graph is required".into()));
            };
            let mut references = Vec::new();
            collect_references(graph, &mut references);
            for reference in references {
                if !held_by(expected, &reference)
                    && resolve(db, &reference, &ObjectIds::new()).await?.is_none()
                {
                    return Ok(Some(format!(
                        "missing_reference: the workflow refers to {reference}, which does not \
                         exist here"
                    )));
                }
            }
            Ok(None)
        }
        Op::SetEntityDefaultShare => {
            match attome_security::admin::resolve_default_share(db, op.t("share")).await {
                Ok(_) => Ok(None),
                Err(AppError::Validation(reason)) => Ok(Some(format!(
                    "missing_reference: {reason}; people and teams belong to each deployment"
                ))),
                Err(error) => Err(error),
            }
        }
        _ => Ok(None),
    }
}

/// Runs one operation [`handles`] names. Answers whether anything changed.
pub(super) async fn run(
    state: &EngineState,
    layer: Layer,
    actor: Option<Uuid>,
    op: &DocOp,
) -> Result<bool, AppError> {
    let invalid = AppError::Validation;
    match op.op {
        Op::UpsertWorkflow => {
            let def = op.definition().map_err(invalid)?;
            attome_workflow::reconcile::upsert_definition(state, actor, layer, &def).await
        }
        Op::SetWorkflowDraft => {
            let graph = with_ids(&state.base.db, required(op, "graph")?.clone()).await?;
            attome_workflow::reconcile::set_draft(state, actor, op.t("workflow"), &graph).await
        }
        Op::PublishWorkflow => {
            attome_workflow::reconcile::publish(state, actor, layer, op.t("workflow")).await
        }
        Op::RetireWorkflow => {
            attome_workflow::reconcile::retire(state, actor, op.t("workflow")).await
        }
        Op::UpsertCaseDef => {
            let def = op.definition().map_err(invalid)?;
            attome_process::reconcile::upsert_case_def(state, actor, layer, &def).await
        }
        Op::RetireCaseDef => {
            attome_process::reconcile::retire_case_def(state, actor, op.t("case_def")).await
        }
        Op::SetRoleBulkFields => {
            let (mode, fields) = bulk_fields(op)?;
            attome_security::admin::set_role_bulk_fields(state, actor, op.t("role"), mode, &fields)
                .await
        }
        Op::SetEntityDefaultShare | Op::RemoveEntityDefaultShare => {
            attome_security::admin::set_entity_default_share(
                state,
                actor,
                layer,
                op.t("entity"),
                op.t("share"),
                op.op == Op::SetEntityDefaultShare,
            )
            .await
        }
        Op::UpsertDataDomain => {
            let def: DataDomainDef = op.definition().map_err(invalid)?;
            attome_compliance::governance_admin::upsert_domain(
                state,
                actor,
                layer,
                op.t("domain"),
                def.description.as_deref(),
                def.parent.as_deref(),
            )
            .await
        }
        Op::PublishRule => {
            crate::rule_admin::publish_by_name(state, actor, op.t("entity"), op.t("rule")).await
        }
        Op::ClearLabel => {
            let mut tx = attome_db::tx::begin(&state.base.db).await?;
            let cleared = crate::metadata_label_admin::clear_label_in_tx(
                &mut tx,
                &Recording::Applying { layer },
                op.t("object_kind"),
                op.t("object_key"),
                op.t("locale"),
            )
            .await?;
            attome_db::tx::commit(tx).await?;
            Ok(cleared)
        }
        other => Err(AppError::internal(format!(
            "changeset apply: {} has no executor here",
            other.as_str()
        ))),
    }
}
