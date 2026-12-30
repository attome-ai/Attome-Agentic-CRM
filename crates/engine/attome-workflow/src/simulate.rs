//! Dry-run / simulate (M06 checklist item 2) — executes a workflow graph
//! in-memory against a supplied trigger payload and returns the full node
//! trace, without ever performing a real database write, entity mutation,
//! notification dispatch, webhook call, or approval request. See D-431 for
//! the contract this module exists to uphold: **nothing in this module may
//! produce a real side effect, under any node type, ever.**
//!
//! Deliberately reuses `scheduler`'s graph-traversal primitives
//! (`ready_nodes`, `resolve_input`, `mark_untaken_branch`,
//! `propagate_skips`, `join_mode_and_threshold`, `eval_condition`) rather
//! than re-implementing them: those functions decide *which nodes are ready
//! and in what order*, which is exactly the behavior a dry run needs to
//! prove matches the live engine. Only how a ready node's own side effect
//! (or lack of one) is produced differs — that is this module's
//! `simulate_node`, the dry-run counterpart of `scheduler::execute_node`.
//!
//! Not routed through `attome_ai::Executors`: node execution in this crate
//! was never dispatched through that AI-tool-invocation abstraction to begin
//! with — `scheduler::execute_node` calls `entity_mutation`,
//! `attome_notification::dispatch`, `reqwest`, and `attome_approval` directly, so
//! there is no existing "executor" seam to add a `DryRun` variant to. A
//! native dry-run mode in this crate is the smaller, more honest change than
//! forcing this crate's oldest and most-tested code path through a
//! different abstraction it doesn't otherwise use (guidelines §1: extend an
//! existing boundary, don't relocate a concept to force a fit).
//!
//! **The pass is synchronous and writes nothing.** No node simulated in the
//! pass performs I/O of any kind, which is what makes "never a real side
//! effect" true by construction rather than by a per-node discipline that
//! could silently slip: `simulate_entity_write` checks the entity registry
//! (`state.entities`, an in-process `ArcSwap` snapshot, not a query) and
//! nothing else touches the database, the network, or the job queue.
//!
//! **M4-T1: reads around the pass.** [`run_simulation_reading`] may read
//! real data, always as the person simulating (`read_record`, the same
//! record-level and field access as `GET /api/v1/{entity}/{id}`): before
//! the pass, the record named in the request becomes the trigger's output;
//! after it, each update step's trace gains the record's current values of
//! the fields it would change (`before`) beside the computed ones
//! (`values`). Reads never write, so the D-431 contract holds.

use std::collections::{HashMap, HashSet};

use attome_core::EngineState;
use attome_server::authz::{Authorized, Privilege, area};
use attome_types::{AppError, ErrorResponse};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::post,
};
use serde_json::Value;
use uuid::Uuid;

use crate::graph::{Graph, GraphNode};
use crate::model::{NodeRunState, SimulateNodeTrace, SimulateRequestBody, SimulateResponse};
use crate::node_types::NodeType;
use crate::scheduler;

/// Same shape as `scheduler::MAX_PASS_ITERATIONS` — a malformed or cyclic
/// draft graph (simulate deliberately does not require full
/// `graph::validate()` first, so a still-being-edited graph can be tested)
/// must fail this bound rather than spin forever on the request thread.
const MAX_SIMULATE_ITERATIONS: usize = 2000;

/// Simulate a workflow version
///
/// Runs the version's graph in memory against the trigger payload given and returns every node's
/// trace. Nothing is written, sent or requested, whatever the nodes are, and a draft that is still
/// being edited can be simulated. Automation administrators only.
#[utoipa::path(
    post,
    path = "/api/v1/workflow/definitions/{id}/versions/{version_id}/simulate",
    tag = "workflow",
    params(
        ("id" = Uuid, Path, description = "The definition"),
        ("version_id" = Uuid, Path, description = "The version"),
    ),
    request_body = SimulateRequestBody,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::DryRun,
        None,
        "D-431: this module executes a workflow graph purely in-memory and may never \
         perform a real database write, entity mutation, notification dispatch, \
         webhook call, or approval request under any node type — nothing here has \
         a persistent effect to audit.",
    )))),
    responses(
        (status = 200, description = "Success", body = SimulateResponse),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn simulate_version(
    State(state): State<EngineState>,
    ctx: Authorized<Privilege<area::Automation>>,
    Path((definition_id, version_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<SimulateRequestBody>,
) -> Result<Json<SimulateResponse>, AppError> {
    let graph_json: Value = sqlx::query_scalar(
        "SELECT graph FROM workflow_definition_version WHERE id = $1 AND definition_id = $2",
    )
    .bind(version_id)
    .bind(definition_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    let graph = Graph::parse(&graph_json)
        .map_err(|e| AppError::Validation(format!("graph did not parse: {e}")))?;

    let trigger_payload = match &body.read_record {
        Some(record) => with_real_record(&state, &ctx, body.trigger_payload, record).await?,
        None => body.trigger_payload,
    };
    let module_steps = dry_run_module_steps(&state, &graph, &trigger_payload).await;
    let (status, trace) = run_simulation_reading(
        &state,
        &ctx,
        &graph,
        trigger_payload,
        &body.approval_decisions,
        &module_steps,
    )
    .await;
    Ok(Json(SimulateResponse { status, trace }))
}

/// M4-T1: `payload` with the record merged in as `{entity, record_id,
/// record}`, read as `ctx` (a record `ctx` may not read is the same 403/404
/// the record's own GET answers).
pub async fn with_real_record(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    payload: Value,
    record: &crate::model::SimulateRecordRef,
) -> Result<Value, AppError> {
    let read =
        attome_records::entity_crud::read_record(state, ctx, &record.entity, record.id).await?;
    let data = serde_json::to_value(read)
        .map_err(AppError::internal)?
        .get("data")
        .cloned()
        .unwrap_or(Value::Null);
    Ok(merge_record(payload, &record.entity, record.id, data))
}

/// T7-T1: `attome-workflow`'s `attome_core::WorkflowSimulator`: the
/// published, active version of a workflow named by its logical name, run
/// through [`run_simulation`] on the payload. Nothing is written.
#[derive(Debug)]
pub struct PublishedWorkflowSimulator;

impl attome_core::WorkflowSimulator for PublishedWorkflowSimulator {
    fn simulate<'a>(
        &'a self,
        state: &'a EngineState,
        definition_logicalname: &'a str,
        payload: Value,
    ) -> attome_core::WorkflowSimulateFuture<'a> {
        Box::pin(async move {
            let graph_json: Value = sqlx::query_scalar(
                "SELECT v.graph FROM workflow_definition_version v \
                 JOIN workflow_definition d ON d.id = v.definition_id \
                 WHERE d.logicalname = $1 AND v.status = 'published' \
                   AND d.is_active = TRUE AND d.is_deleted = FALSE",
            )
            .bind(definition_logicalname)
            .fetch_optional(&state.base.db)
            .await
            .map_err(AppError::internal)?
            .ok_or_else(|| {
                AppError::Validation(format!(
                    "workflow {definition_logicalname:?} has no published, active version"
                ))
            })?;
            simulated(state, &graph_json, payload)
        })
    }

    fn simulate_graph<'a>(
        &'a self,
        state: &'a EngineState,
        graph: &'a Value,
        payload: Value,
    ) -> attome_core::WorkflowSimulateFuture<'a> {
        Box::pin(async move { simulated(state, graph, payload) })
    }
}

/// T7-T1, M4-T2: `graph` simulated on `payload`: its status and the nodes it
/// reached (skipped ones left out).
fn simulated(
    state: &EngineState,
    graph_json: &Value,
    payload: Value,
) -> Result<attome_core::WorkflowSimulation, AppError> {
    let graph = Graph::parse(graph_json).map_err(AppError::internal)?;
    let (status, trace) = run_simulation(state, &graph, payload, &HashMap::new());
    Ok(attome_core::WorkflowSimulation {
        status,
        reached: trace
            .into_iter()
            .filter(|n| n.status != "skipped")
            .map(|n| n.node_id)
            .collect(),
    })
}

/// The trigger payload with the read record merged over it.
pub(crate) fn merge_record(payload: Value, entity: &str, id: Uuid, data: Value) -> Value {
    let mut out = match payload {
        Value::Object(map) => map,
        Value::Null => serde_json::Map::new(),
        other => {
            let mut map = serde_json::Map::new();
            map.insert("payload".into(), other);
            map
        }
    };
    out.insert("entity".into(), Value::String(entity.to_owned()));
    out.insert("record_id".into(), Value::String(id.to_string()));
    out.insert("record".into(), data);
    Value::Object(out)
}

/// M4-T1: [`run_simulation_with`], then each update step's trace gains the
/// record's current values of the fields it would change, read as `ctx`. A
/// record `ctx` cannot read leaves `before_error` instead; nothing fails.
pub async fn run_simulation_reading(
    state: &EngineState,
    ctx: &attome_server::security::SecurityContext,
    graph: &Graph,
    trigger_payload: Value,
    approval_decisions: &HashMap<String, String>,
    module_steps: &ModuleStepDryRuns,
) -> (String, Vec<SimulateNodeTrace>) {
    let (status, mut trace) = run_simulation_with(
        state,
        graph,
        trigger_payload,
        approval_decisions,
        module_steps,
    );
    for entry in &mut trace {
        if entry.node_type != "update_record" || entry.status != "succeeded" {
            continue;
        }
        let (Some(entity), Some(id)) = (
            entry
                .output
                .get("entity")
                .and_then(Value::as_str)
                .map(str::to_owned),
            entry
                .output
                .get("record_id")
                .and_then(Value::as_str)
                .and_then(|s| Uuid::parse_str(s).ok()),
        ) else {
            continue;
        };
        let fields: Vec<String> = entry
            .output
            .get("fields")
            .and_then(Value::as_array)
            .map(|f| {
                f.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let read = attome_records::entity_crud::read_record(state, ctx, &entity, id).await;
        let Value::Object(output) = &mut entry.output else {
            continue;
        };
        match read.and_then(|r| serde_json::to_value(r).map_err(AppError::internal)) {
            Ok(record) => {
                output.insert("before".into(), pick_fields(record.get("data"), &fields));
            }
            Err(e) => {
                output.insert("before_error".into(), Value::String(e.to_string()));
            }
        }
    }
    (status, trace)
}

/// The named fields of a record's `data`, `null` for one the caller may not
/// see (the read already left it out).
pub(crate) fn pick_fields(data: Option<&Value>, fields: &[String]) -> Value {
    let mut out = serde_json::Map::new();
    for field in fields {
        out.insert(
            field.clone(),
            data.and_then(|d| d.get(field))
                .cloned()
                .unwrap_or(Value::Null),
        );
    }
    Value::Object(out)
}

/// E8-T2: what each module step's handler says it would do. The handlers
/// are async and the pass below is not, so they run first, each with
/// `simulate = true` (it changes nothing) and the trigger payload as its
/// input. A node whose handler is missing, unlicensed or refuses its
/// configuration maps to the error the pass reports for it.
pub async fn dry_run_module_steps(
    state: &EngineState,
    graph: &Graph,
    trigger_payload: &Value,
) -> ModuleStepDryRuns {
    let mut out = HashMap::new();
    for node in &graph.nodes {
        if NodeType::parse(&node.node_type) != Some(NodeType::ModuleStep) {
            continue;
        }
        let config = node.config.get("config").cloned().unwrap_or(Value::Null);
        let result = match scheduler::module_step_handler(state, node) {
            Err(e) => Err(e.to_string()),
            Ok(handler) => match handler.validate_config(&config) {
                Err(reason) => Err(reason),
                Ok(()) => handler
                    .run(
                        state,
                        attome_core::workflow_step::StepInvocation {
                            instance_id: Uuid::nil(),
                            node_id: node.id.clone(),
                            correlation_entity_id: None,
                            config,
                            input: trigger_payload.clone(),
                            simulate: true,
                            run_as_user: None,
                            idempotency_key: None,
                        },
                    )
                    .await
                    .map_err(|e| e.to_string()),
            },
        };
        out.insert(node.id.clone(), result);
    }
    out
}

/// Each module step's dry-run outcome, by node id.
pub type ModuleStepDryRuns =
    HashMap<String, Result<attome_core::workflow_step::StepOutcome, String>>;

/// A dry-run node outcome — the `simulate_node` counterpart of
/// `scheduler::NodeOutcome`, minus the wait-resumption metadata a real
/// checkpoint needs (`match_type`/`condition`/`resume_at`), since nothing
/// here is ever actually parked in `workflow_trigger_index`.
enum SimOutcome {
    Succeeded {
        output: Value,
        would_have: Option<String>,
    },
    /// Only `Condition`/`Approval` produce this, same as live.
    Branch {
        taken_port: &'static str,
        output: Value,
        would_have: Option<String>,
    },
    /// What a real pass would have checkpointed as `waiting` — the
    /// simulated branch stops here; nothing downstream of it can run in
    /// this simulate pass, matching how a real `waiting` node_run never
    /// satisfies `upstream_settled`.
    WouldWait {
        reason: String,
        eventual_output: Value,
    },
}

/// Runs `graph` against `trigger_payload` to completion (or the first
/// genuine suspension point / failure), returning the top-level outcome —
/// `"completed"`, `"would_wait"`, or `"failed"` — plus one [`SimulateNodeTrace`]
/// per node the run actually reached.
///
/// `pub`, not `pub(crate)`, on purpose: `tests/execution.rs` calls this
/// directly, the same "bypass the HTTP admin layer, exercise the engine
/// primitive itself" convention `publish_workflow`'s doc comment in that
/// file already documents for `graph::validate`/`trigger_index::
/// rebuild_entry_rows`.
pub fn run_simulation(
    state: &EngineState,
    graph: &Graph,
    trigger_payload: Value,
    approval_decisions: &HashMap<String, String>,
) -> (String, Vec<SimulateNodeTrace>) {
    run_simulation_with(
        state,
        graph,
        trigger_payload,
        approval_decisions,
        &HashMap::new(),
    )
}

/// [`run_simulation`] with each module step's handler outcome from
/// [`dry_run_module_steps`]. A module step missing from `module_steps` is
/// only checked (handler registered, licensed, configuration accepted).
#[expect(
    clippy::expect_used,
    reason = "each expect() here guards an invariant its message states"
)]
pub fn run_simulation_with(
    state: &EngineState,
    graph: &Graph,
    trigger_payload: Value,
    approval_decisions: &HashMap<String, String>,
    module_steps: &ModuleStepDryRuns,
) -> (String, Vec<SimulateNodeTrace>) {
    let Some(entry_node) = graph
        .nodes
        .iter()
        .find(|n| NodeType::parse(&n.node_type) == Some(NodeType::Trigger))
    else {
        return (
            "failed".to_string(),
            vec![SimulateNodeTrace {
                node_id: String::new(),
                node_type: String::new(),
                status: "failed".into(),
                taken_port: None,
                output: Value::Null,
                would_have: None,
                error: Some("graph has no Trigger node".into()),
            }],
        );
    };
    let entry_id = entry_node.id.clone();

    let mut node_runs: HashMap<String, NodeRunState> = HashMap::new();
    let mut node_data: serde_json::Map<String, Value> = serde_json::Map::new();
    let mut trace: Vec<SimulateNodeTrace> = Vec::new();

    {
        let mut nr = scheduler::new_node_run_state(&entry_id);
        nr.status = "succeeded".into();
        node_runs.insert(entry_id.clone(), nr);
    }
    node_data.insert(entry_id.clone(), trigger_payload.clone());
    trace.push(SimulateNodeTrace {
        node_id: entry_id.clone(),
        node_type: entry_node.node_type.clone(),
        status: "succeeded".into(),
        taken_port: None,
        output: trigger_payload,
        would_have: None,
        error: None,
    });

    let mut failed = false;
    let mut iterations = 0usize;

    'pass: loop {
        iterations += 1;
        if iterations > MAX_SIMULATE_ITERATIONS {
            failed = true;
            break 'pass;
        }

        let ready = scheduler::ready_nodes(graph, &node_runs, &node_data);
        if ready.is_empty() {
            if !scheduler::propagate_skips(graph, &node_data, &mut node_runs) {
                break 'pass;
            }
            continue 'pass;
        }

        for node_id in ready {
            let node = graph
                .node(&node_id)
                .expect("ready_nodes only returns real node ids");
            let input = scheduler::resolve_input(graph, node, &node_data);
            node_runs
                .entry(node_id.clone())
                .or_insert_with(|| scheduler::new_node_run_state(&node_id));

            let Some(node_type) = NodeType::parse(&node.node_type) else {
                let msg = format!(
                    "node {:?} has unknown type {:?}: not in this build's node-type registry",
                    node.id, node.node_type
                );
                let entry = node_runs.get_mut(&node_id).expect("just inserted above");
                entry.status = "failed".into();
                entry.last_error = Some(msg.clone());
                trace.push(SimulateNodeTrace {
                    node_id: node_id.clone(),
                    node_type: node.node_type.clone(),
                    status: "failed".into(),
                    taken_port: None,
                    output: Value::Null,
                    would_have: None,
                    error: Some(msg),
                });
                failed = true;
                continue;
            };

            match simulate_node(
                state,
                node,
                node_type,
                &input,
                approval_decisions,
                module_steps,
            ) {
                Ok(SimOutcome::Succeeded { output, would_have }) => {
                    {
                        let entry = node_runs.get_mut(&node_id).expect("inserted above");
                        entry.status = "succeeded".into();
                    }
                    node_data.insert(node_id.clone(), output.clone());
                    trace.push(SimulateNodeTrace {
                        node_id: node_id.clone(),
                        node_type: node.node_type.clone(),
                        status: "succeeded".into(),
                        taken_port: None,
                        output,
                        would_have,
                        error: None,
                    });
                }
                Ok(SimOutcome::Branch {
                    taken_port,
                    output,
                    would_have,
                }) => {
                    {
                        let entry = node_runs.get_mut(&node_id).expect("inserted above");
                        entry.status = "succeeded".into();
                    }
                    node_data.insert(node_id.clone(), output.clone());
                    scheduler::mark_untaken_branch(graph, &node_id, taken_port, &mut node_runs);
                    trace.push(SimulateNodeTrace {
                        node_id: node_id.clone(),
                        node_type: node.node_type.clone(),
                        status: "succeeded".into(),
                        taken_port: Some(taken_port.to_string()),
                        output,
                        would_have,
                        error: None,
                    });
                }
                Ok(SimOutcome::WouldWait {
                    reason,
                    eventual_output,
                }) => {
                    {
                        let entry = node_runs.get_mut(&node_id).expect("inserted above");
                        entry.status = "waiting".into();
                    }
                    trace.push(SimulateNodeTrace {
                        node_id: node_id.clone(),
                        node_type: node.node_type.clone(),
                        status: "waiting".into(),
                        taken_port: None,
                        output: eventual_output,
                        would_have: Some(reason),
                        error: None,
                    });
                }
                Err(e) => {
                    let msg = e.to_string();
                    {
                        let entry = node_runs.get_mut(&node_id).expect("inserted above");
                        entry.status = "failed".into();
                        entry.last_error = Some(msg.clone());
                    }
                    trace.push(SimulateNodeTrace {
                        node_id: node_id.clone(),
                        node_type: node.node_type.clone(),
                        status: "failed".into(),
                        taken_port: None,
                        output: Value::Null,
                        would_have: None,
                        error: Some(msg),
                    });
                    failed = true;
                }
            }
        }

        if failed {
            break 'pass;
        }
    }

    // Skip-propagation (`mark_untaken_branch`/`propagate_skips`) can settle a
    // node without it ever being "ready" in the loop above — record those
    // too, so the trace reflects every node_run the run actually touched,
    // not only the ones that executed.
    let already_traced: HashSet<String> = trace.iter().map(|t| t.node_id.clone()).collect();
    for (node_id, nr) in &node_runs {
        if nr.status == "skipped" && !already_traced.contains(node_id.as_str()) {
            let node_type = graph
                .node(node_id)
                .map(|n| n.node_type.clone())
                .unwrap_or_default();
            trace.push(SimulateNodeTrace {
                node_id: node_id.clone(),
                node_type,
                status: "skipped".into(),
                taken_port: None,
                output: Value::Null,
                would_have: None,
                error: None,
            });
        }
    }

    let waiting_any = node_runs.values().any(|nr| nr.status == "waiting");
    let status = if failed {
        "failed"
    } else if waiting_any {
        "would_wait"
    } else {
        "completed"
    };
    (status.to_string(), trace)
}

fn simulate_node(
    state: &EngineState,
    node: &GraphNode,
    node_type: NodeType,
    input: &Value,
    approval_decisions: &HashMap<String, String>,
    module_steps: &ModuleStepDryRuns,
) -> Result<SimOutcome, AppError> {
    match node_type {
        // Materialized before the pass loop starts (mirrors
        // `scheduler::execute_claimed`'s own entry handling) — `ready_nodes`
        // never returns an entry node, so this arm is unreachable in
        // practice; it exists only so the match stays exhaustive.
        NodeType::Trigger => Ok(SimOutcome::Succeeded {
            output: input.clone(),
            would_have: None,
        }),
        NodeType::Condition => {
            let value = input.get("value").cloned().unwrap_or(Value::Null);
            let taken = scheduler::eval_condition(&node.config, &value);
            Ok(SimOutcome::Branch {
                taken_port: if taken { "true" } else { "false" },
                output: value,
                would_have: None,
            })
        }
        NodeType::Split | NodeType::Join => Ok(SimOutcome::Succeeded {
            output: input.get("in").cloned().unwrap_or(Value::Null),
            would_have: None,
        }),
        NodeType::CreateRecord | NodeType::UpdateRecord => {
            simulate_entity_write(state, node, node_type, input)
        }
        NodeType::RestoreRecord => simulate_restore_record(state, node, input),
        // M11-T1: a dry run picks nobody and writes nothing.
        NodeType::Assign => Ok(SimOutcome::Succeeded {
            output: serde_json::json!({ "id": scheduler::wired_record("assign", input).ok() }),
            would_have: Some(format!(
                "would assign the record by {}",
                node.config
                    .get("strategy")
                    .and_then(Value::as_str)
                    .unwrap_or("round_robin")
            )),
        }),
        // A15-T9: a dry run looks nothing up and follows `none`.
        NodeType::DuplicateCheck => Ok(SimOutcome::Branch {
            taken_port: "none",
            output: serde_json::json!({ "matches": [], "hidden": 0 }),
            would_have: Some("would look the record up under its duplicate rules".to_owned()),
        }),
        NodeType::SendNotification => Ok(simulate_send_notification(node, input)),
        NodeType::Webhook => simulate_webhook(node, input),
        NodeType::Approval => Ok(simulate_approval(node, input, approval_decisions)),
        NodeType::Wait => Ok(simulate_wait(node)),
        NodeType::WaitForEvent => Ok(simulate_wait_for_event(node)),
        NodeType::SubWorkflow => simulate_sub_workflow(node),
        NodeType::ForEach => simulate_for_each(node, input),
        NodeType::AgentStep => simulate_agent_step(node, input),
        NodeType::Route => Ok(simulate_route(node, approval_decisions)),
        NodeType::ModuleStep => simulate_module_step(state, node, module_steps),
        // S14-T1: a dry run calls nothing; a map is pure, so it maps for real.
        NodeType::Connector => {
            let (system, operation) = scheduler::connector_target(node)?;
            Ok(SimOutcome::Succeeded {
                output: serde_json::json!({
                    "would_call": true,
                    "system": system,
                    "operation": operation,
                    "params": input.get("params").cloned().unwrap_or(Value::Null),
                    "body": input.get("body").cloned().unwrap_or(Value::Null),
                }),
                would_have: Some(format!("would call {operation} of {system}")),
            })
        }
        NodeType::Map => Ok(SimOutcome::Succeeded {
            output: scheduler::map_output(node, input)?,
            would_have: None,
        }),
        // AE1-T3: a dry run runs nothing.
        NodeType::CustomAction => {
            let action = scheduler::custom_action_id(node)?;
            Ok(SimOutcome::Succeeded {
                output: serde_json::json!({
                    "would_run": action,
                    "args": input.get("args").cloned().unwrap_or(Value::Null),
                }),
                would_have: Some(format!("would run the custom action {action}")),
            })
        }
    }
}

/// E8-T2: maps the handler's dry-run outcome the way the live scheduler
/// maps the real one.
fn simulate_module_step(
    state: &EngineState,
    node: &GraphNode,
    module_steps: &ModuleStepDryRuns,
) -> Result<SimOutcome, AppError> {
    use attome_core::workflow_step::StepOutcome;
    match module_steps.get(&node.id) {
        Some(Err(reason)) => Err(AppError::Validation(format!(
            "module step {:?}: {reason}",
            node.id
        ))),
        Some(Ok(StepOutcome::Done(output))) => Ok(SimOutcome::Succeeded {
            output: output.clone(),
            would_have: Some("would run the module step".into()),
        }),
        Some(Ok(StepOutcome::Waiting { wait_event, .. })) => Ok(SimOutcome::WouldWait {
            reason: match wait_event {
                Some(event) => format!("would wait for {event}"),
                None => "would wait until the step is due again".into(),
            },
            eventual_output: Value::Null,
        }),
        Some(Ok(StepOutcome::Blocked {
            reason,
            continue_after: true,
        })) => Ok(SimOutcome::Succeeded {
            output: serde_json::json!({ "blocked": reason }),
            would_have: Some(format!("would be blocked ({reason}) and go on")),
        }),
        Some(Ok(StepOutcome::Blocked {
            reason,
            continue_after: false,
        })) => Ok(SimOutcome::WouldWait {
            reason: format!("would be blocked ({reason}) and retry later"),
            eventual_output: serde_json::json!({ "blocked": reason }),
        }),
        Some(Ok(StepOutcome::Exit { reason })) => Ok(SimOutcome::WouldWait {
            reason: format!("would end the instance: {reason}"),
            eventual_output: serde_json::json!({ "exit": reason }),
        }),
        None => {
            let handler = scheduler::module_step_handler(state, node)?;
            handler
                .validate_config(node.config.get("config").unwrap_or(&Value::Null))
                .map_err(AppError::Validation)?;
            Ok(SimOutcome::Succeeded {
                output: Value::Null,
                would_have: Some(format!("would run module step {}", handler.key())),
            })
        }
    }
}

/// M33 Phase 1 (D-460). Never calls `route.classify` — like every other
/// `simulate_*` function, this reports what a real run would validate
/// without spending a model call or logging a suggestion. Reuses the same
/// `decisions` map `simulate_approval` reads, keyed by node id: a caller can
/// pin which route a dry run takes, and an unspecified node defaults to the
/// FIRST configured route (the same "pick an optimistic default" posture
/// `simulate_approval`'s `"approved"` default takes), taking the `matched`
/// port. This never validates the caller's chosen label against
/// `config.routes` — a dry run is not the place to reject an operator's own
/// "what if we routed here" question.
fn simulate_route(node: &GraphNode, decisions: &HashMap<String, String>) -> SimOutcome {
    let routes: Vec<String> = node
        .config
        .get("routes")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();

    let chosen = decisions
        .get(&node.id)
        .cloned()
        .or_else(|| routes.first().cloned());

    let would_have = Some(match &chosen {
        Some(r) => format!(
            "would classify against {} configured route(s) — auto-decided {r:?} for this simulation",
            routes.len()
        ),
        None => "would classify, but no config.routes are configured".to_string(),
    });

    match chosen {
        Some(route) => SimOutcome::Branch {
            taken_port: "matched",
            output: serde_json::json!({ "route": route, "applies": true, "auto_decided": true }),
            would_have,
        },
        None => SimOutcome::Branch {
            taken_port: "unmatched",
            output: serde_json::json!({ "route": Value::Null, "applies": false }),
            would_have,
        },
    }
}

/// M32 Phase 1 (D-450). Never starts a real session — `dry_run_simulate`'s
/// whole contract is that it writes nothing to the database, and
/// `attome_ai::agent::start_session` always writes a
/// `agent_session` row. Reports what a real run would do without
/// checking that `agent_definition_ref` resolves to an actual `ai_agent`
/// record — `execute_agent_step` does that at run time; a dry run only
/// checks the shape of the config, same "validated, never written" posture
/// `simulate_entity_write` already takes for `CreateRecord`/`UpdateRecord`.
fn simulate_agent_step(node: &GraphNode, input: &Value) -> Result<SimOutcome, AppError> {
    let agent_definition_ref = node
        .config
        .get("agent_definition_ref")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::Validation(format!(
                "agent_step node {:?} has a missing or invalid config.agent_definition_ref",
                node.id
            ))
        })?;
    let step_budget = node.config.get("step_budget").and_then(Value::as_u64);
    let task = input.get("task").cloned().unwrap_or(Value::Null);
    let would_have = Some(format!(
        "would start a session from agent definition {agent_definition_ref} — \
         validated, never started"
    ));
    let output = serde_json::json!({
        "would_start_session": true,
        "agent_definition_ref": agent_definition_ref,
        "step_budget": step_budget,
        "task": task,
    });
    Ok(SimOutcome::Succeeded { output, would_have })
}

/// Validates the target entity exists in this deployment's metadata registry
/// (an in-process `ArcSwap` read, not a database query) and renders what
/// would have been written — `entity_mutation::create_one`/`update_one` is
/// never called.
fn simulate_entity_write(
    state: &EngineState,
    node: &GraphNode,
    node_type: NodeType,
    input: &Value,
) -> Result<SimOutcome, AppError> {
    let entity_name = node
        .config
        .get("entity")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Validation(format!("node {:?} missing config.entity", node.id)))?;
    let registry = state.entities.load();
    let known = registry.get(entity_name).is_some();
    drop(registry);
    if !known {
        return Err(AppError::Validation(format!(
            "unknown entity {entity_name:?} in workflow node config"
        )));
    }
    let data = input
        .get("data")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let verb = if matches!(node_type, NodeType::CreateRecord) {
        "create"
    } else {
        "update"
    };
    let would_have = Some(format!(
        "would {verb} a {entity_name:?} record with {} field(s) — validated, never written",
        data.len()
    ));
    // M4-T1: the record and the computed values, so the reading wrapper can
    // put the current ones beside them.
    let record_id = scheduler::wired_record("update_record", input).ok();
    let output = serde_json::json!({
        "would_write": true,
        "entity": entity_name,
        "fields": data.keys().collect::<Vec<_>>(),
        "values": Value::Object(data.clone()),
        "record_id": record_id,
    });
    Ok(SimOutcome::Succeeded { output, would_have })
}

/// A18-T8: names what a `restore_record` node would bring back; nothing is
/// restored.
fn simulate_restore_record(
    state: &EngineState,
    node: &GraphNode,
    input: &Value,
) -> Result<SimOutcome, AppError> {
    let entity_name = node
        .config
        .get("entity")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Validation(format!("node {:?} missing config.entity", node.id)))?;
    if state.entities.load().get(entity_name).is_none() {
        return Err(AppError::Validation(format!(
            "unknown entity {entity_name:?} in workflow node config"
        )));
    }
    Ok(SimOutcome::Succeeded {
        output: serde_json::json!({
            "would_restore": true,
            "entity": entity_name,
            "id": scheduler::wired_record("restore_record", input).ok(),
        }),
        would_have: Some(format!(
            "would restore a deleted {entity_name:?} record — never restored in a dry run"
        )),
    })
}

fn simulate_send_notification(node: &GraphNode, input: &Value) -> SimOutcome {
    let template_key = node
        .config
        .get("template_key")
        .and_then(Value::as_str)
        .unwrap_or("workflow.generic");
    let recipient = node
        .config
        .get("recipient_user_ref")
        .and_then(Value::as_str);
    let is_global = node
        .config
        .get("is_global")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let variables = input.get("variables").cloned().unwrap_or(Value::Null);
    let would_have = Some(format!(
        "would dispatch notification template {template_key:?}{} — rendered, never queued",
        if is_global {
            " (global)".to_string()
        } else {
            recipient.map(|r| format!(" to {r}")).unwrap_or_default()
        }
    ));
    let output = serde_json::json!({
        "would_dispatch": true,
        "template_key": template_key,
        "recipient_user_ref": recipient,
        "is_global": is_global,
        "variables": variables,
    });
    SimOutcome::Succeeded { output, would_have }
}

/// Renders the method/URL/body a live pass would have sent — parses the
/// configured URL for shape only. Deliberately does **not** call
/// `attome_server::ssrf_guard::validate_url` (unlike the live
/// `scheduler::execute_webhook`): that guard resolves DNS, and D-431 bars
/// this module from any network activity at all, screening included — real
/// reachability/SSRF validation only ever runs on a live pass.
fn simulate_webhook(node: &GraphNode, input: &Value) -> Result<SimOutcome, AppError> {
    let url = node
        .config
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::Validation(format!("webhook node {:?} missing config.url", node.id))
        })?;
    let parsed = reqwest::Url::parse(url).map_err(|e| {
        AppError::Validation(format!(
            "webhook node {:?} has an invalid url: {e}",
            node.id
        ))
    })?;
    let method = node
        .config
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("POST")
        .to_uppercase();
    let body = input.get("body").cloned().unwrap_or(Value::Null);
    let would_have = Some(format!(
        "would send {method} {parsed} — request rendered, never sent"
    ));
    let output = serde_json::json!({
        "would_send": true,
        "method": method,
        "url": parsed.to_string(),
        "body": body,
    });
    Ok(SimOutcome::Succeeded { output, would_have })
}

/// Auto-decides per `decisions[node.id]` (default `"approved"`, so a
/// simulate run doesn't dead-end at the first gate a caller didn't
/// pre-decide) instead of calling `attome_approval::submit`/
/// `submit_with_plan` — no real approval request is ever filed.
fn simulate_approval(
    node: &GraphNode,
    input: &Value,
    decisions: &HashMap<String, String>,
) -> SimOutcome {
    let decision = decisions
        .get(&node.id)
        .map(String::as_str)
        .unwrap_or("approved");
    let taken_port = if decision == "approved" {
        "approved"
    } else {
        "rejected"
    };
    let would_have = Some(format!(
        "would file a real approval request and wait for a decision — auto-decided {decision:?} for this simulation"
    ));
    let output = serde_json::json!({
        "decision": decision,
        "auto_decided": true,
        "input": input,
    });
    SimOutcome::Branch {
        taken_port,
        output,
        would_have,
    }
}

/// A `Wait` is a timer, not an external dependency — dry run treats it as an
/// instant passthrough so the simulated run can keep going, rather than a
/// suspension point the way `WaitForEvent`/`SubWorkflow` are below.
fn simulate_wait(node: &GraphNode) -> SimOutcome {
    let would_have = if let Some(iso) = node.config.get("resume_at").and_then(Value::as_str) {
        format!("would pause until {iso}")
    } else {
        let secs = node
            .config
            .get("delay_seconds")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        format!("would pause for {secs}s")
    };
    SimOutcome::Succeeded {
        output: Value::Null,
        would_have: Some(would_have),
    }
}

fn simulate_wait_for_event(node: &GraphNode) -> SimOutcome {
    let entity = node
        .config
        .get("entity_logicalname")
        .and_then(Value::as_str);
    let reason = match entity {
        Some(e) => format!(
            "would wait for an entity event on {e:?} — this simulation has no external event to supply"
        ),
        None => "would wait for an entity event — this simulation has no external event to supply"
            .to_string(),
    };
    SimOutcome::WouldWait {
        reason,
        eventual_output: Value::Null,
    }
}

fn simulate_sub_workflow(node: &GraphNode) -> Result<SimOutcome, AppError> {
    let logicalname = node
        .config
        .get("definition_logicalname")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::Validation(format!("sub_workflow node {:?} missing config", node.id))
        })?;
    Ok(SimOutcome::WouldWait {
        reason: format!(
            "would start child workflow {logicalname:?} — a simulate run never starts a real sub-workflow instance"
        ),
        eventual_output: Value::Null,
    })
}

/// M1-T4: a dry run starts no batch run; it says how many it would start.
fn simulate_for_each(node: &GraphNode, input: &Value) -> Result<SimOutcome, AppError> {
    let logicalname = node
        .config
        .get("definition_logicalname")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::Validation(format!("for_each node {:?} names no flow", node.id))
        })?;
    let items = scheduler::for_each_items(input).len();
    let batches = items.div_ceil(scheduler::for_each_batch_size(&node.config));
    Ok(SimOutcome::WouldWait {
        reason: format!(
            "would run {logicalname:?} {batches} times for {items} items — a simulate run starts no batch run"
        ),
        eventual_output: Value::Null,
    })
}

/// M4-T3: how many recent runs a draft is replayed over at most.
pub const MAX_REPLAY_RUNS: i64 = 50;

/// M4-T3: the request: how many of the flow's latest finished runs.
#[derive(Debug, serde::Deserialize, utoipa::ToSchema)]
pub struct ReplayRequest {
    /// 1 to 50; default 10.
    pub last: Option<i64>,
}

/// One node whose outcome differs between a real run and the draft.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, utoipa::ToSchema)]
pub struct NodeDifference {
    pub node_id: String,
    /// The node's status in the real run; `None` when it never ran there
    /// (or the draft added it).
    pub real: Option<String>,
    /// The node's status in the draft's simulation; `None` when the draft
    /// never reached it (or removed it).
    pub draft: Option<String>,
}

/// One real run replayed through the draft.
#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct ReplayedRun {
    pub instance_id: Uuid,
    pub started_at: chrono::DateTime<chrono::Utc>,
    pub real_status: String,
    /// The simulation's status: `completed`, `would_wait` or `failed`.
    pub draft_status: String,
    pub differences: Vec<NodeDifference>,
}

/// M4-T3: the replay report.
#[derive(Debug, serde::Serialize, utoipa::ToSchema)]
pub struct ReplayReport {
    pub runs: Vec<ReplayedRun>,
    /// Runs with at least one difference.
    pub differing: i64,
}

/// The nodes whose outcome differs: every node either side settled, with
/// the real run's `pending`/`running` read as not settled. Sorted by node id.
pub fn compare_runs(
    real: &HashMap<String, String>,
    draft: &[SimulateNodeTrace],
) -> Vec<NodeDifference> {
    let settled = |status: &str| !matches!(status, "pending" | "running");
    let draft_status: HashMap<&str, &str> = draft
        .iter()
        .filter(|t| !t.node_id.is_empty())
        .map(|t| (t.node_id.as_str(), t.status.as_str()))
        .collect();
    let mut ids: Vec<&str> = real
        .iter()
        .filter(|(_, s)| settled(s))
        .map(|(id, _)| id.as_str())
        .chain(draft_status.keys().copied())
        .collect();
    ids.sort_unstable();
    ids.dedup();
    ids.into_iter()
        .filter_map(|id| {
            let r = real.get(id).map(String::as_str).filter(|s| settled(s));
            let d = draft_status.get(id).copied();
            (r != d).then(|| NodeDifference {
                node_id: id.to_owned(),
                real: r.map(str::to_owned),
                draft: d.map(str::to_owned),
            })
        })
        .collect()
}

/// The approval decisions a real run took, as the simulation reads them.
fn approval_decisions_of(node_data: &Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(map) = node_data.as_object() {
        for (node_id, output) in map {
            if let Some(decision) = output.get("decision").and_then(Value::as_str) {
                let taken = if decision == "approved" {
                    "approved"
                } else {
                    "rejected"
                };
                out.insert(node_id.clone(), taken.to_owned());
            }
        }
    }
    out
}

#[derive(sqlx::FromRow)]
struct RecentRun {
    id: Uuid,
    started_at: chrono::DateTime<chrono::Utc>,
    status: String,
    context: Value,
    node_data: Value,
}

/// Replay a version over recent runs
#[utoipa::path(
    post,
    path = "/api/v1/workflow/definitions/{id}/versions/{version_id}/replay",
    tag = "workflow",
    operation_id = "workflow_replay_draft",
    description = "Replays a version over the flow's latest finished runs (M4-T3): each run's trigger input and approval decisions go through the simulation of this version, and every node whose outcome differs from what the run really did is reported. Nothing is written.",
    params(
        ("id" = Uuid, Path, description = "The definition"),
        ("version_id" = Uuid, Path, description = "The version"),
    ),
    request_body = ReplayRequest,
    extensions(("x-audit-exempt" = json!(attome_audit::security::x_audit_exempt(
        attome_audit::security::ExemptReason::DryRun,
        None,
        "M4-T3: replays a draft through the D-431 simulation only; it reads past runs and writes nothing.",
    )))),
    responses(
        (status = 200, description = "Success", body = ReplayReport),
        (status = 401, description = "Missing or invalid credentials", body = ErrorResponse),
        (status = 403, description = "Caller lacks the required privilege", body = ErrorResponse),
        (status = 404, description = "Not found", body = ErrorResponse),
        (status = 422, description = "Request failed validation", body = ErrorResponse),
    ),
    security(("session_cookie" = []), ("api_key" = [])),
)]
async fn replay_version(
    State(state): State<EngineState>,
    _ctx: Authorized<Privilege<area::Automation>>,
    Path((definition_id, version_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<ReplayRequest>,
) -> Result<Json<ReplayReport>, AppError> {
    Ok(Json(
        replay(&state, definition_id, version_id, body.last).await?,
    ))
}

/// M4-T3: replays `version_id` of the flow over its `last` (default 10)
/// latest finished runs and reports every node whose outcome differs.
/// Nothing is written. O9-T1 stores the report as a flow-change scenario.
pub async fn replay(
    state: &EngineState,
    definition_id: Uuid,
    version_id: Uuid,
    last: Option<i64>,
) -> Result<ReplayReport, AppError> {
    let last = last.unwrap_or(10);
    if !(1..=MAX_REPLAY_RUNS).contains(&last) {
        return Err(AppError::Validation(format!(
            "last must be between 1 and {MAX_REPLAY_RUNS}"
        )));
    }
    let graph_json: Value = sqlx::query_scalar(
        "SELECT graph FROM workflow_definition_version WHERE id = $1 AND definition_id = $2",
    )
    .bind(version_id)
    .bind(definition_id)
    .fetch_optional(&state.base.db)
    .await
    .map_err(AppError::internal)?
    .ok_or(AppError::NotFound)?;
    let graph = Graph::parse(&graph_json)
        .map_err(|e| AppError::Validation(format!("graph did not parse: {e}")))?;
    let trigger_id = graph
        .nodes
        .iter()
        .find(|n| NodeType::parse(&n.node_type) == Some(NodeType::Trigger))
        .map(|n| n.id.clone());

    let recent: Vec<RecentRun> = sqlx::query_as(
        "SELECT i.id, i.started_at, i.status, i.context, i.node_data \
           FROM workflow_instance i \
           JOIN workflow_definition_version v ON v.id = i.definition_version_id \
          WHERE v.definition_id = $1 AND i.status IN ('completed', 'failed', 'cancelled') \
          ORDER BY i.started_at DESC LIMIT $2",
    )
    .bind(definition_id)
    .bind(last)
    .fetch_all(&state.base.db)
    .await
    .map_err(AppError::internal)?;

    let mut runs = Vec::with_capacity(recent.len());
    for run in recent {
        let real: HashMap<String, String> = sqlx::query_as::<_, (String, String)>(
            "SELECT DISTINCT ON (node_id) node_id, status FROM workflow_node_run \
              WHERE instance_id = $1 ORDER BY node_id, round DESC",
        )
        .bind(run.id)
        .fetch_all(&state.base.db)
        .await
        .map_err(AppError::internal)?
        .into_iter()
        .collect();
        // The trigger's real output is the run's input; an older run kept
        // only its start context.
        let payload = trigger_id
            .as_deref()
            .and_then(|id| run.node_data.get(id))
            .cloned()
            .unwrap_or(run.context);
        let module_steps = dry_run_module_steps(state, &graph, &payload).await;
        let decisions = approval_decisions_of(&run.node_data);
        let (draft_status, trace) =
            run_simulation_with(state, &graph, payload, &decisions, &module_steps);
        let differences = compare_runs(&real, &trace);
        runs.push(ReplayedRun {
            instance_id: run.id,
            started_at: run.started_at,
            real_status: run.status,
            draft_status,
            differences,
        });
    }
    let differing = runs.iter().filter(|r| !r.differences.is_empty()).count() as i64;
    Ok(ReplayReport { runs, differing })
}

pub fn routes() -> Router<EngineState> {
    Router::new()
        .route(
            "/api/v1/workflow/definitions/{id}/versions/{version_id}/simulate",
            post(simulate_version),
        )
        .route(
            "/api/v1/workflow/definitions/{id}/versions/{version_id}/replay",
            post(replay_version),
        )
}

/// P-api-contract Phase 1 — this file's slice of the workspace OpenAPI
/// document; merged upward by `attome_workflow::openapi()`.
#[derive(utoipa::OpenApi)]
#[openapi(paths(simulate_version, replay_version))]
struct ApiDocFragment;

pub(crate) fn openapi_fragment() -> utoipa::openapi::OpenApi {
    <ApiDocFragment as utoipa::OpenApi>::openapi()
}

#[cfg(test)]
mod reading_tests {
    use super::*;

    #[test]
    fn simulation_reads_merge_the_record_over_the_payload() {
        let id = Uuid::now_v7();
        let merged = merge_record(
            serde_json::json!({ "source": "manual", "record": "overwritten" }),
            "account",
            id,
            serde_json::json!({ "name": "Acme" }),
        );
        assert_eq!(merged["source"], "manual");
        assert_eq!(merged["entity"], "account");
        assert_eq!(merged["record_id"], id.to_string());
        assert_eq!(merged["record"]["name"], "Acme");
        let wrapped = merge_record(serde_json::json!(7), "account", id, Value::Null);
        assert_eq!(wrapped["payload"], 7);
    }

    #[test]
    fn simulation_reads_pick_only_the_fields_a_step_would_change() {
        let data = serde_json::json!({ "stage": "open", "amount": 10, "owner": "x" });
        let picked = pick_fields(Some(&data), &["stage".into(), "missing".into()]);
        assert_eq!(
            picked,
            serde_json::json!({ "stage": "open", "missing": null })
        );
        assert_eq!(
            pick_fields(None, &["stage".into()]),
            serde_json::json!({ "stage": null })
        );
    }
}

#[cfg(test)]
mod replay_tests {
    use super::*;

    fn trace(node_id: &str, status: &str) -> SimulateNodeTrace {
        SimulateNodeTrace {
            node_id: node_id.into(),
            node_type: "wait".into(),
            status: status.into(),
            taken_port: None,
            output: Value::Null,
            would_have: None,
            error: None,
        }
    }

    #[test]
    fn replay_reports_only_the_nodes_whose_outcome_changed() {
        let real: HashMap<String, String> = [
            ("t", "succeeded"),
            ("approve", "succeeded"),
            ("notify", "skipped"),
            ("late", "pending"),
        ]
        .into_iter()
        .map(|(a, b)| (a.to_owned(), b.to_owned()))
        .collect();
        let draft = vec![
            trace("t", "succeeded"),
            trace("approve", "succeeded"),
            trace("notify", "succeeded"),
            trace("new_step", "succeeded"),
        ];
        let diff = compare_runs(&real, &draft);
        assert_eq!(
            diff,
            vec![
                NodeDifference {
                    node_id: "new_step".into(),
                    real: None,
                    draft: Some("succeeded".into()),
                },
                NodeDifference {
                    node_id: "notify".into(),
                    real: Some("skipped".into()),
                    draft: Some("succeeded".into()),
                },
            ],
            "a real run's pending node is not a difference"
        );
        assert!(
            compare_runs(&real, &draft[..2])
                .iter()
                .any(|d| d.node_id == "notify" && d.draft.is_none())
        );
    }

    #[test]
    fn replay_takes_the_real_runs_approval_decisions() {
        let node_data = serde_json::json!({
            "a": { "decision": "approved" },
            "b": { "decision": "expired" },
            "t": { "record_id": "x" },
        });
        let decisions = approval_decisions_of(&node_data);
        assert_eq!(decisions.get("a").map(String::as_str), Some("approved"));
        assert_eq!(decisions.get("b").map(String::as_str), Some("rejected"));
        assert!(!decisions.contains_key("t"));
    }
}
