import { inject, Injectable } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiComponents, type Page, SdkService } from '@attome/base';

// ── Response types (mirror attome-workflow/src/model.rs exactly) ─────────────────

export interface DefinitionListItem {
  id:                 string;
  logicalname:        string;
  name:               string;
  is_active:          boolean;
  published_version:  number | null;
  created_at:         string;
  /** Solution 7 (D-785): the owning layer, typed from the generated `DefinitionListItem`. */
  owner_layer?: ApiComponents['schemas']['DefinitionListItem']['owner_layer'];
}

export interface VersionSummary {
  id:             string;
  version_number: number;
  status:         string;
  published_at:   string | null;
  row_version:    number;
}

export interface DefinitionDetail {
  id:          string;
  logicalname: string;
  name:        string;
  is_active:   boolean;
  row_version: number;
  created_at:  string;
  updated_at:  string;
  versions:    VersionSummary[];
  /** Solution 7 (D-785): the owning layer, typed from the generated `DefinitionDetail`. */
  owner_layer?: ApiComponents['schemas']['DefinitionDetail']['owner_layer'];
  /** D17-T1/E8: `flow`, `journey`, `nurture` or `sequence`. */
  kind?: string;
}

export interface VersionDetail {
  id:             string;
  definition_id:  string;
  version_number: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  graph:          any;
  status:         string;
  published_at:   string | null;
  row_version:    number;
  created_at:     string;
}

// ── Request bodies ─────────────────────────────────────────────────────────────

export interface CreateDefinitionBody {
  logicalname: string;
  name:        string;
}

export interface UpdateDefinitionBody {
  name?:       string;
  is_active?:  boolean;
  row_version: number;
}

export interface CreateVersionBody {
  graph?: unknown;
}

export interface UpdateVersionGraphBody {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  graph:       any;
  row_version: number;
}

// ── Graph shape (mirrors attome-workflow/src/graph.rs) ────────────────────────────

export interface GraphNode {
  id:   string;
  type: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  config: Record<string, any>;
  /** Editor-owned metadata only — position on canvas. Opaque to the engine. */
  ports: { x: number; y: number };
}

export interface GraphEdge {
  from_node: string;
  from_port: string;
  to_node:   string;
  to_port:   string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Mirrors `attome_workflow::node_types::NodeType` exactly — see that module's
 *  registry for the authoritative port list; this is the editor's own copy
 *  so the canvas can render/validate ports without a round trip. */
export interface NodeTypePort { name: string; portType: string; required?: boolean }
export interface NodeTypeSpec {
  type:    string;
  label:   string;
  inputs:  NodeTypePort[];
  outputs: NodeTypePort[];
  isEntry?: boolean;
}

export const NODE_TYPES: NodeTypeSpec[] = [
  { type: 'trigger', label: 'Trigger', isEntry: true, inputs: [], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'condition', label: 'Condition', inputs: [{ name: 'value', portType: 'any', required: true }],
    outputs: [{ name: 'true', portType: 'any' }, { name: 'false', portType: 'any' }] },
  { type: 'create_record', label: 'Create Record', inputs: [{ name: 'data', portType: 'json', required: true }],
    outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'update_record', label: 'Update Record',
    inputs: [{ name: 'record_id', portType: 'record_id', required: true }, { name: 'data', portType: 'json', required: true }],
    outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'send_notification', label: 'Send Notification', inputs: [{ name: 'variables', portType: 'json' }],
    outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'approval', label: 'Approval', inputs: [{ name: 'payload', portType: 'json' }],
    outputs: [{ name: 'approved', portType: 'any' }, { name: 'rejected', portType: 'any' }] },
  { type: 'wait', label: 'Wait / Delay', inputs: [{ name: 'in', portType: 'any' }], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'wait_for_event', label: 'Wait for Event', inputs: [{ name: 'in', portType: 'any' }],
    outputs: [{ name: 'event', portType: 'json' }, { name: 'timeout', portType: 'json' }] },
  { type: 'sub_workflow', label: 'Sub-Workflow', inputs: [{ name: 'input', portType: 'json' }],
    outputs: [{ name: 'output', portType: 'json' }] },
  { type: 'webhook', label: 'Webhook / HTTP Call', inputs: [{ name: 'body', portType: 'json' }],
    outputs: [{ name: 'response', portType: 'json' }] },
  { type: 'split', label: 'Split (parallel)', inputs: [{ name: 'in', portType: 'any', required: true }],
    outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'join', label: 'Join', inputs: [{ name: 'in', portType: 'any', required: true }],
    outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'restore_record', label: 'Restore Record',
    inputs: [{ name: 'record_id', portType: 'record_id', required: true }],
    outputs: [{ name: 'record', portType: 'record_id' }] },
  // A15-T9: "if a duplicate exists".
  { type: 'duplicate_check', label: 'If a Duplicate Exists',
    inputs: [{ name: 'record_id', portType: 'record_id', required: true }],
    outputs: [{ name: 'found', portType: 'json' }, { name: 'none', portType: 'json' }] },
  // M11-T1: set the record's owner by a strategy.
  { type: 'assign', label: 'Assign Owner',
    inputs: [{ name: 'record_id', portType: 'record_id', required: true }],
    outputs: [{ name: 'record', portType: 'record_id' }] },
  // E8-T2: a step another module contributes (a journey's send email).
  { type: 'module_step', label: 'Module Step', inputs: [{ name: 'input', portType: 'json' }],
    outputs: [{ name: 'output', portType: 'json' }] },
  // M1-T4: run a flow once per batch of up to 100 items, then go on.
  { type: 'for_each', label: 'For Each', inputs: [{ name: 'items', portType: 'json', required: true }],
    outputs: [{ name: 'out', portType: 'json' }] },
  // S14-T1: call an operation of a connector, and reshape JSON between two.
  { type: 'connector', label: 'Connector Call',
    inputs: [{ name: 'params', portType: 'json' }, { name: 'body', portType: 'json' }],
    outputs: [{ name: 'result', portType: 'json' }] },
  { type: 'map', label: 'Map Fields', inputs: [{ name: 'in', portType: 'any', required: true }],
    outputs: [{ name: 'out', portType: 'json' }] },
  // AE1-T3: run a published custom action.
  { type: 'custom_action', label: 'Custom Action', inputs: [{ name: 'args', portType: 'json' }],
    outputs: [{ name: 'result', portType: 'json' }] },
];

// M10-T3: read by `scheduler::wait_until` and `scheduler::wait_base` for
// both waits.
const BUSINESS_TIME_FIELDS: NodeConfigField[] = [
  { key: 'business_time', label: 'Count business time only', kind: 'bool', default: false,
    hint: 'Counts only the working hours of the calendar below.' },
  { key: 'calendar_id', label: 'Calendar', kind: 'text',
    hint: 'Calendar id. Blank uses the deployment default calendar.' },
  { key: 'relative_to', label: 'Count from field', kind: 'text',
    hint: 'A date field of the wired record. Blank counts from now.' },
];

export function nodeTypeSpec(type: string): NodeTypeSpec | undefined {
  return NODE_TYPES.find(t => t.type === type);
}

// ── Per-node-type config schema ───────────────────────────────────────────────
//
// Mirrors what each executor in `attome_workflow::scheduler` (plus
// `trigger_index::rebuild_entry_rows` for `trigger`) actually reads out of
// `node.config` — same "editor keeps its own copy of the registry" contract
// as NODE_TYPES above. This drives the inspector's generated form so a graph
// author does not have to know the key names; it is *not* a validator, and it
// never narrows what the node may carry: the editor preserves any config key
// outside this schema untouched and exposes it through the raw-JSON escape
// hatch. When an executor learns a new config key, add it here.

export type NodeConfigKind =
  | 'text'      // free string
  | 'textarea'  // multi-line string
  | 'number'    // JSON number (integer in every current case)
  | 'bool'      // JSON boolean
  | 'select'    // closed string enum
  | 'json'      // arbitrary JSON subtree, edited as text
  | 'entity'    // string logicalname, with an entity-name datalist
  | 'workflow'; // string logicalname, with a workflow-definition datalist

export interface NodeConfigField {
  key:   string;
  label: string;
  kind:  NodeConfigKind;
  /** The value the executor falls back to when the key is absent. Shown as a
   *  placeholder / preselected option; never written into config on its own. */
  default?: string | number | boolean;
  /** The executor fails the node at run time when this key is missing. */
  required?: boolean;
  options?: { value: string; label: string }[];
  hint?:    string;
  /** Render only while another field's effective value is one of these. */
  showIf?: { key: string; in: string[] };
}

export const NODE_CONFIG_SCHEMA: Record<string, NodeConfigField[]> = {
  // trigger_index::rebuild_entry_rows
  trigger: [
    { key: 'trigger_type', label: 'Trigger type', kind: 'select', default: 'manual',
      options: [
        { value: 'manual',   label: 'Manual / API start' },
        { value: 'create',   label: 'Entity created' },
        { value: 'update',   label: 'Entity updated' },
        { value: 'delete',   label: 'Entity deleted' },
        { value: 'restore',  label: 'Entity restored' },
        { value: 'merge',    label: 'Records merged' },
        { value: 'schedule', label: 'Schedule' },
      ] },
    { key: 'entity_logicalname', label: 'Entity', kind: 'entity',
      showIf: { key: 'trigger_type', in: ['create', 'update', 'delete', 'restore', 'merge'] },
      hint: 'Logical name of the entity whose writes start this workflow.' },
    // Both keys are folded into workflow_trigger_index.condition by
    // `trigger_index::entry_condition` and enforced at dispatch
    // (`entity_trigger`, M06 G3): `condition` narrows by record_id/operation,
    // `expression` is a attome-rules boolean evaluated against the record. Gated
    // to create/update, the only trigger types they apply to.
    { key: 'condition', label: 'Match condition', kind: 'json',
      showIf: { key: 'trigger_type', in: ['create', 'update'] },
      hint: 'Optional. Only {"record_id": "<uuid>"} and {"operation": "create"|"update"} '
          + 'are understood; other keys are ignored.' },
    { key: 'expression', label: 'Start only when', kind: 'text',
      showIf: { key: 'trigger_type', in: ['create', 'update'] },
      hint: 'Optional rules expression evaluated against the record (e.g. amount > 1000). '
          + 'Only a true result starts the workflow; publishing rejects an expression '
          + 'that does not compile or is not true/false.' },
    // M1-T1: an update trigger starts only when one of these attributes changed.
    { key: 'attributes', label: 'Only when these change', kind: 'json',
      showIf: { key: 'trigger_type', in: ['update'] },
      hint: 'Optional JSON array of attribute names, e.g. ["stage", "amount"].' },
    // M1-T2: `schedule_trigger` starts the flow once per slot.
    { key: 'schedule', label: 'Schedule', kind: 'json',
      showIf: { key: 'trigger_type', in: ['schedule'] },
      hint: '{"every_minutes": 15}, {"daily_at": "09:00", "weekdays": [1,2,3,4,5]} or '
          + '{"cron": "0 9 * * 1-5"}, in the deployment time zone.' },
  ],
  // scheduler::eval_condition
  condition: [
    { key: 'field', label: 'Field path', kind: 'text',
      hint: 'Dot path into the input value (e.g. data.status). Blank compares the whole value.' },
    { key: 'op', label: 'Operator', kind: 'select', default: 'eq',
      options: [
        { value: 'eq',       label: 'equals' },
        { value: 'neq',      label: 'not equals' },
        { value: 'gt',       label: 'greater than (numeric)' },
        { value: 'lt',       label: 'less than (numeric)' },
        { value: 'contains', label: 'contains (string / array)' },
        { value: 'truthy',   label: 'is truthy' },
      ] },
    { key: 'value', label: 'Compare to', kind: 'json',
      showIf: { key: 'op', in: ['eq', 'neq', 'gt', 'lt', 'contains'] },
      hint: 'JSON literal — "draft" for a string, 10 for a number, true for a boolean.' },
  ],
  // scheduler::execute_entity_write
  create_record: [
    { key: 'entity', label: 'Entity', kind: 'entity', required: true,
      hint: 'Column values come from the wired "data" input, not from config.' },
  ],
  update_record: [
    { key: 'entity', label: 'Entity', kind: 'entity', required: true,
      hint: 'Target row comes from the wired "record_id" input, values from "data".' },
    // A16-T5: scheduler::update_by_rule
    { key: 'on_conflict', label: 'On conflict', kind: 'select', default: 'retry_fresh',
      options: [
        { value: 'retry_fresh', label: 'Retry on the latest version' },
        { value: 'merge', label: 'Merge when other changes do not overlap' },
        { value: 'stop', label: 'Stop' },
        { value: 'ask_person', label: 'Ask a person' },
      ],
      hint: 'What happens when the record changed after the run read it.' },
  ],
  // scheduler::execute_duplicate_check
  duplicate_check: [
    { key: 'entity', label: 'Entity', kind: 'entity', required: true,
      hint: 'The record comes from the wired "record_id" input; "found" lists the matches under the entity\'s duplicate rules.' },
  ],
  // scheduler::execute_assign
  assign: [
    { key: 'entity', label: 'Entity', kind: 'entity', required: true,
      hint: 'The record comes from the wired "record_id" input; its owner is set.' },
    { key: 'strategy', label: 'Strategy', kind: 'select', default: 'round_robin',
      options: [
        { value: 'round_robin',  label: 'Round robin' },
        { value: 'least_loaded', label: 'Fewest records' },
        { value: 'skills',       label: 'Skills match' },
        { value: 'territory',    label: 'Territory owner' },
        { value: 'rule',         label: 'Rules' },
      ] },
    { key: 'team_ref', label: 'Team ID', kind: 'text', hint: 'Candidates: members of this team.' },
    { key: 'queue_ref', label: 'Queue ID', kind: 'text', hint: 'Candidates: members of this work queue.' },
    { key: 'role_ref', label: 'Role ID', kind: 'text', hint: 'Candidates: holders of this role.' },
    { key: 'skills', label: 'Required skills', kind: 'json',
      showIf: { key: 'strategy', in: ['skills'] }, hint: 'A list of skill names, e.g. ["Arabic", "Billing"].' },
    { key: 'territory_field', label: 'Territory attribute', kind: 'text', default: 'territory_ref',
      showIf: { key: 'strategy', in: ['territory'] } },
    { key: 'rules', label: 'Rules', kind: 'json', showIf: { key: 'strategy', in: ['rule'] },
      hint: 'A list of {"field", "equals", "user"}; the first match wins.' },
    { key: 'fallback_queue_ref', label: 'Fallback queue ID', kind: 'text',
      hint: 'When nobody fits, the next member of this queue gets the record.' },
  ],
  // scheduler::execute_restore_record
  restore_record: [
    { key: 'entity', label: 'Entity', kind: 'entity', required: true,
      hint: 'The deleted record comes from the wired "record_id" input; one already live is left as it is.' },
  ],
  // scheduler::execute_send_notification
  send_notification: [
    { key: 'template_key', label: 'Template key', kind: 'text', default: 'workflow.generic' },
    { key: 'subject',   label: 'Subject',   kind: 'text' },
    { key: 'body_text', label: 'Body text', kind: 'textarea',
      hint: 'Template variables come from the wired "variables" input.' },
    { key: 'locale', label: 'Locale', kind: 'text', default: 'en' },
    { key: 'recipient_user_ref', label: 'Recipient user ID', kind: 'text',
      hint: 'User UUID. Leave blank and tick Global to broadcast instead.' },
    { key: 'is_global', label: 'Global (all users)', kind: 'bool', default: false },
  ],
  // scheduler::execute_approval
  approval: [
    { key: 'action_type', label: 'Action type', kind: 'text', default: 'workflow.approval',
      hint: 'attome_approval action key the request is filed under.' },
    { key: 'ttl_hours', label: 'Expires after (hours)', kind: 'number', default: 72,
      hint: 'On expiry the node takes the "rejected" port.' },
  ],
  // scheduler::execute_wait
  wait: [
    { key: 'delay_seconds', label: 'Delay (seconds)', kind: 'number', default: 0 },
    { key: 'resume_at', label: 'Resume at', kind: 'text',
      hint: 'RFC-3339 UTC timestamp. When set it overrides the delay entirely.' },
    ...BUSINESS_TIME_FIELDS,
  ],
  // scheduler::execute_wait_for_event
  wait_for_event: [
    { key: 'timeout_seconds', label: 'Time out after (seconds)', kind: 'number',
      hint: 'Optional. When it passes first, the node takes its "timeout" port.' },
    ...BUSINESS_TIME_FIELDS,
    { key: 'entity_logicalname', label: 'Entity', kind: 'entity',
      hint: 'Blank waits on any entity event.' },
    // Unlike the trigger's, this condition IS evaluated —
    // `entity_trigger::wait_condition_matches`, which understands exactly two
    // keys and ignores everything else. Spelled out here because "condition"
    // reads like a general field matcher and is not one.
    { key: 'condition', label: 'Match condition', kind: 'json',
      hint: 'Optional. Only {"record_id": "<uuid>"} and {"operation": "create"|"update"} '
          + 'are understood; either or both may be omitted. Other keys are ignored — '
          + 'filter on field values with a Condition node instead.' },
  ],
  // scheduler::execute_sub_workflow
  sub_workflow: [
    { key: 'definition_logicalname', label: 'Workflow', kind: 'workflow', required: true,
      hint: 'Must have a published version. Nesting is capped at 20 levels deep.' },
  ],
  // scheduler::execute_for_each + for_each_batch_size (M1-T4)
  for_each: [
    { key: 'definition_logicalname', label: 'Workflow', kind: 'workflow', required: true,
      hint: 'Runs once per batch, with {items, batch_index, batch_count} as its input.' },
    { key: 'batch_size', label: 'Batch size', kind: 'number', default: 100,
      hint: '1 to 100 items per run.' },
  ],
  // scheduler::execute_webhook
  webhook: [
    { key: 'url', label: 'URL', kind: 'text', required: true },
    { key: 'method', label: 'Method', kind: 'select', default: 'POST',
      options: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'].map(m => ({ value: m, label: m })) },
  ],
  // scheduler::execute_module_step (E8-T2)
  module_step: [
    { key: 'handler', label: 'Step', kind: 'text', required: true,
      hint: 'The registered step key, such as marketing.send_email.' },
    { key: 'config', label: 'Step settings', kind: 'json' },
    { key: 'retry_after_seconds', label: 'Retry a blocked step after (seconds)', kind: 'number', default: 3600 },
  ],
  // scheduler::connector_target (S14-T1)
  connector: [
    { key: 'system', label: 'Integration system', kind: 'text', required: true,
      hint: 'The name of an active integration system with a connector definition (config.sdk).' },
    { key: 'operation', label: 'Operation', kind: 'text', required: true,
      hint: 'An endpoint of its definition. A GET reads every record; any other method sends the body.' },
  ],
  // scheduler::custom_action_id and execute_custom_action (AE1-T3)
  custom_action: [
    { key: 'action', label: 'Custom action', kind: 'text', required: true,
      hint: 'A published custom action, such as custom.site_survey.' },
    { key: 'args', label: 'Arguments', kind: 'json',
      hint: 'Used when nothing is wired to the args input.' },
  ],
  // scheduler::map_output (S14-T1)
  map: [
    { key: 'mapping', label: 'Mapping', kind: 'json', required: true,
      hint: 'Target field to source: "/pointer", {"from": "/pointer", "default": v} or {"value": v}. '
          + 'A dotted target (address.city) builds nested objects.' },
    { key: 'each', label: 'Map each element of', kind: 'text',
      hint: 'Optional JSON pointer to a list in the input (/records); maps every element.' },
  ],
  // scheduler::join_mode_and_threshold
  join: [
    { key: 'mode', label: 'Mode', kind: 'select', default: 'all',
      options: [
        { value: 'all',    label: 'All branches' },
        { value: 'any',    label: 'Any one branch' },
        { value: 'n_of_m', label: 'N of M branches' },
      ] },
    { key: 'n', label: 'N (threshold)', kind: 'number', default: 1,
      showIf: { key: 'mode', in: ['n_of_m'] },
      hint: 'How many inbound branches must settle before this join fires. Clamped to the number of wired branches.' },
  ],
};

export function nodeConfigFields(type: string): NodeConfigField[] {
  return NODE_CONFIG_SCHEMA[type] ?? [];
}

/**
 * E8-T13: a step an engine registered for `module_step` nodes
 * (`GET /api/v1/workflow/step-handlers`): its key, module, whether this
 * deployment may run it, and its settings as a JSON Schema object.
 */
export interface StepHandlerInfo {
  key: string;
  module?: string | null;
  licensed: boolean;
  available: boolean;
  config_schema: unknown;
}

interface SchemaProperty {
  type?: string;
  enum?: unknown[];
  title?: string;
  default?: unknown;
}

/**
 * The form fields for a step's settings, from its JSON Schema: a closed
 * `enum` is a select, `boolean` a checkbox, `integer`/`number` a number, a
 * plain string a text box, and anything else (an array, an object) JSON.
 * The step's `validate_config` stays the check. Pure.
 */
export function schemaFields(schema: unknown): NodeConfigField[] {
  if (!schema || typeof schema !== 'object') return [];
  const s = schema as { properties?: Record<string, SchemaProperty>; required?: string[] };
  const required = new Set(s.required ?? []);
  return Object.entries(s.properties ?? {}).map(([key, p]) => {
    const kind: NodeConfigKind = Array.isArray(p.enum) ? 'select'
      : p.type === 'boolean' ? 'bool'
      : p.type === 'integer' || p.type === 'number' ? 'number'
      : p.type === 'string' ? 'text'
      : 'json';
    const field: NodeConfigField = { key, label: p.title ?? key, kind };
    if (required.has(key)) field.required = true;
    if (typeof p.default === 'string' || typeof p.default === 'number' || typeof p.default === 'boolean') {
      field.default = p.default;
    }
    if (Array.isArray(p.enum)) field.options = p.enum.map(v => ({ value: String(v), label: String(v) }));
    return field;
  });
}

// ── Runs (mirrors instance_admin.rs) ─────────────────────────────────────────

/** One time a flow ran, in the list of them. */
export interface FlowRun {
  id:            string;
  definition_id: string;
  /** The flow's name. */
  flow:           string;
  version_number: number;
  status:         string;
  started_at:     string;
  completed_at:   string | null;
  /** The record the run started on. */
  entity:    string | null;
  record_id: string | null;
  /** Why it stopped, when it failed. */
  error:     string | null;
}

/** What came of one step. */
export interface FlowStepRun {
  node_id:       string;
  /** M3-T1: the loop round, 0 outside a loop. */
  round?:        number;
  status:        string;
  attempt_count: number;
  last_error:    string | null;
  started_at:    string | null;
  completed_at:  string | null;
  /** What it was given and gave back, credentials masked by the server; absent for a large pair (`payload_ref`). */
  input?:        unknown;
  output?:       unknown;
  payload_ref?:  string | null;
}

export interface FlowRunDetail extends Omit<FlowRun, 'error'> {
  definition_version_id: string;
  started_by:            string | null;
  /** What it started with. */
  context:               unknown;
  row_version:           number;
  node_runs:             FlowStepRun[];
}

export interface StartInstanceBody {
  definition_logicalname: string;
  context?: unknown;
  correlation_entity_id?: string;
}

// ── Simulate / dry-run (mirrors attome-workflow/src/model.rs's Simulate* types) ────

export interface SimulateRequestBody {
  trigger_payload?: unknown;
  /** node id -> "approved" | "rejected", for any `approval` node the run reaches. */
  approval_decisions?: Record<string, string>;
  /** M4-T1: a real record to run against, read with the caller's access. */
  read_record?: { entity: string; id: string };
}

export interface SimulateNodeTrace {
  node_id:      string;
  node_type:    string;
  /** `succeeded` | `skipped` | `waiting` | `failed`. */
  status:       string;
  taken_port:   string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  output:       any;
  would_have:   string | null;
  error:        string | null;
}

export interface SimulateResponse {
  /** `completed` | `would_wait` | `failed`. */
  status: string;
  trace:  SimulateNodeTrace[];
}

/** M4-T2: a flow's test cases on one version and the nodes they reached. */
export interface FlowCoverage {
  tests: { id: string; name: string; blocking: boolean; passed: boolean; failures: string[] }[];
  covered: string[];
  uncovered: string[];
}

@Injectable({ providedIn: 'root' })
export class WorkflowAdminService {
  private readonly sdk = inject(SdkService);

  /** One-based, like every offset list (D-347, D-793) — `getAllPages`' default. */
  listDefinitions(isActive?: boolean): Observable<DefinitionListItem[]> {
    return this.sdk.getAllPages<DefinitionListItem>(
      '/api/v1/workflow/definitions',
      isActive === undefined ? {} : { is_active: String(isActive) },
    );
  }

  createDefinition(body: CreateDefinitionBody): Observable<DefinitionDetail> {
    return this.sdk.post<DefinitionDetail>('/api/v1/workflow/definitions', { body: body });
  }

  getDefinition(id: string): Observable<DefinitionDetail> {
    return this.sdk.get<DefinitionDetail>(`/api/v1/workflow/definitions/${id}`);
  }

  updateDefinition(id: string, body: UpdateDefinitionBody): Observable<DefinitionDetail> {
    return this.sdk.patch<DefinitionDetail>(`/api/v1/workflow/definitions/${id}`, { body: body });
  }

  deleteDefinition(id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/workflow/definitions/${id}`);
  }

  createVersion(definitionId: string, body: CreateVersionBody = {}): Observable<VersionDetail> {
    return this.sdk.post<VersionDetail>(`/api/v1/workflow/definitions/${definitionId}/versions`, { body: body });
  }

  /** E8-T13: the module steps engines registered, by key. */
  stepHandlers(): Observable<StepHandlerInfo[]> {
    return this.sdk.get<{ items: StepHandlerInfo[] }>('/api/v1/workflow/step-handlers')
      .pipe(map(page => page.items ?? []));
  }

  getVersion(definitionId: string, versionId: string): Observable<VersionDetail> {
    return this.sdk.get<VersionDetail>(`/api/v1/workflow/definitions/${definitionId}/versions/${versionId}`);
  }

  updateVersionGraph(definitionId: string, versionId: string, body: UpdateVersionGraphBody): Observable<VersionDetail> {
    return this.sdk.patch<VersionDetail>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}`,
      { body: body },
    );
  }

  publishVersion(definitionId: string, versionId: string): Observable<VersionDetail> {
    return this.sdk.post<VersionDetail>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}/publish`,
      { body: {} },
    );
  }

  simulateVersion(definitionId: string, versionId: string, body: SimulateRequestBody = {}): Observable<SimulateResponse> {
    return this.sdk.post<SimulateResponse>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}/simulate`,
      { body: body },
    );
  }

  /** M4-T2: the flow's saved test cases run on this version, and the nodes none reached. */
  versionCoverage(definitionId: string, versionId: string): Observable<FlowCoverage> {
    return this.sdk.get<FlowCoverage>(
      `/api/v1/workflow/definitions/${definitionId}/versions/${versionId}/coverage`,
    );
  }

  runs({ flow, state, page, pageSize }: { flow: string | null; state: string | null; page: number; pageSize: number }): Observable<Page<FlowRun>> {
    return this.sdk.get<Page<FlowRun>>('/api/v1/workflow/instances', {
      query: { page: String(page), page_size: String(pageSize), ...(flow ? { definition_id: flow } : {}), ...(state ? { status: state } : {}) },
    });
  }

  run(id: string): Observable<FlowRunDetail> {
    return this.sdk.get<FlowRunDetail>(`/api/v1/workflow/instances/${id}`);
  }

  /** Runs a failed one again from where it stopped, holds it, lets it go on or ends it. */
  control(id: string, what: 'retry' | 'pause' | 'resume' | 'cancel', rowVersion: number): Observable<unknown> {
    return this.sdk.post(`/api/v1/workflow/instances/${id}/${what}`, { body: { row_version: rowVersion } });
  }

  /** M4-T2: a customer test from a failed run on a record (it expects the flow to complete). */
  testFromRun(id: string): Observable<{ id: string; name: string }> {
    return this.sdk.post<{ id: string; name: string }>(`/api/v1/workflow/instances/${id}/test`, { body: {} });
  }

  startInstance(body: StartInstanceBody): Observable<{ id: string }> {
    return this.sdk.post<{ id: string }>('/api/v1/workflow/instances', { body: body });
  }
}
