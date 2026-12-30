import type { StepHandlerInfo } from './services/workflow-admin.service';

/** Mirrors `attome_workflow::node_types::NodeType`: that registry decides, this copy lets a drawing show and check a step without asking. */
export interface NodeTypePort { name: string; portType: string; required?: boolean }
export interface NodeTypeSpec { type: string; inputs: NodeTypePort[]; outputs: NodeTypePort[]; isEntry?: boolean }

const RECORD: NodeTypePort = { name: 'record_id', portType: 'record_id', required: true };

export const NODE_TYPES: readonly NodeTypeSpec[] = [
  { type: 'trigger', isEntry: true, inputs: [], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'condition', inputs: [{ name: 'value', portType: 'any', required: true }], outputs: [{ name: 'true', portType: 'any' }, { name: 'false', portType: 'any' }] },
  { type: 'create_record', inputs: [{ name: 'data', portType: 'json', required: true }], outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'update_record', inputs: [RECORD, { name: 'data', portType: 'json', required: true }], outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'send_notification', inputs: [{ name: 'variables', portType: 'json' }], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'approval', inputs: [{ name: 'payload', portType: 'json' }], outputs: [{ name: 'approved', portType: 'any' }, { name: 'rejected', portType: 'any' }] },
  { type: 'wait', inputs: [{ name: 'in', portType: 'any' }], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'wait_for_event', inputs: [{ name: 'in', portType: 'any' }], outputs: [{ name: 'event', portType: 'json' }, { name: 'timeout', portType: 'json' }] },
  { type: 'sub_workflow', inputs: [{ name: 'input', portType: 'json' }], outputs: [{ name: 'output', portType: 'json' }] },
  { type: 'webhook', inputs: [{ name: 'body', portType: 'json' }], outputs: [{ name: 'response', portType: 'json' }] },
  { type: 'split', inputs: [{ name: 'in', portType: 'any', required: true }], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'join', inputs: [{ name: 'in', portType: 'any', required: true }], outputs: [{ name: 'out', portType: 'any' }] },
  { type: 'restore_record', inputs: [RECORD], outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'duplicate_check', inputs: [RECORD], outputs: [{ name: 'found', portType: 'json' }, { name: 'none', portType: 'json' }] },
  { type: 'assign', inputs: [RECORD], outputs: [{ name: 'record', portType: 'record_id' }] },
  { type: 'module_step', inputs: [{ name: 'input', portType: 'json' }], outputs: [{ name: 'output', portType: 'json' }] },
  { type: 'for_each', inputs: [{ name: 'items', portType: 'json', required: true }], outputs: [{ name: 'out', portType: 'json' }] },
  { type: 'connector', inputs: [{ name: 'params', portType: 'json' }, { name: 'body', portType: 'json' }], outputs: [{ name: 'result', portType: 'json' }] },
  { type: 'map', inputs: [{ name: 'in', portType: 'any', required: true }], outputs: [{ name: 'out', portType: 'json' }] },
  { type: 'custom_action', inputs: [{ name: 'args', portType: 'json' }], outputs: [{ name: 'result', portType: 'json' }] },
  { type: 'route', inputs: [{ name: 'context', portType: 'json', required: true }], outputs: [{ name: 'matched', portType: 'json' }, { name: 'unmatched', portType: 'json' }] },
  { type: 'agent_step', inputs: [{ name: 'task', portType: 'text', required: true }, { name: 'handoff', portType: 'json' }], outputs: [{ name: 'outcome', portType: 'json' }] },
];

export const STEP_ICONS: Readonly<Record<string, string>> = {
  trigger: 'las la-play-circle', condition: 'las la-question-circle', create_record: 'las la-plus-circle', update_record: 'las la-pen', send_notification: 'las la-bell',
  approval: 'las la-user-check', wait: 'las la-hourglass-half', wait_for_event: 'las la-satellite-dish', sub_workflow: 'las la-project-diagram', webhook: 'las la-globe',
  split: 'las la-code-branch', join: 'las la-compress-arrows-alt', restore_record: 'las la-trash-restore', duplicate_check: 'las la-clone', assign: 'las la-user-tag',
  module_step: 'las la-puzzle-piece', for_each: 'las la-redo-alt', connector: 'las la-plug', map: 'las la-exchange-alt', custom_action: 'las la-bolt', route: 'las la-directions',
  agent_step: 'las la-robot',
};

/** What can be added, sorted by what it is for. Steps of apps follow; an agent's step is only named, as it starts a session and does nothing more yet. */
export const STEP_GROUPS: readonly { key: string; types: readonly string[] }[] = [
  { key: 'start', types: ['trigger'] },
  { key: 'decide', types: ['condition', 'route', 'split', 'join', 'for_each'] },
  { key: 'records', types: ['create_record', 'update_record', 'assign', 'duplicate_check', 'restore_record'] },
  { key: 'people', types: ['send_notification', 'approval'] },
  { key: 'wait', types: ['wait', 'wait_for_event'] },
  { key: 'systems', types: ['map', 'sub_workflow', 'custom_action', 'connector', 'webhook'] },
];

/** The input a setting is given with. */
export type GivenAs =
  | 'text' | 'long' | 'code' | 'number' | 'yes' | 'choice' | 'words' | 'time' | 'moment' | 'span' | 'month' | 'json'
  | 'type' | 'flow' | 'field' | 'fields' | 'record' | 'calendar' | 'purpose' | 'template' | 'system' | 'action' | 'event' | 'list' | 'step'
  | 'path' | 'rule' | 'schedule' | 'match' | 'value' | 'values' | 'mapping' | 'owners' | 'shares' | 'robot';

/**
 * One setting of a step: a key its executor reads (`attome_workflow::scheduler`,
 * `trigger_index`), and how to ask for it. Its words are under
 * `flowSteps.ask`, `.hint` and `.is` by step and key. It is no check: what a
 * step holds besides stays as it is and can be read under "Technical".
 */
export interface StepSetting {
  readonly key: string;
  readonly as: GivenAs;
  /** What counts while nothing is given; shown, never written down by itself. */
  readonly default?: string | number | boolean;
  /** Without it the step fails. */
  readonly required?: boolean;
  /** Another setting that does instead of a needed one. */
  readonly or?: string;
  readonly choices?: readonly string[];
  /** Asked for while another setting has one of these values, or any value at all. */
  readonly when?: { readonly key: string; readonly is?: readonly string[]; readonly isNot?: readonly string[] };
  readonly min?: number;
  readonly max?: number;
  /** A record's type, or the unit a span of time is kept in. */
  readonly of?: string;
}

const OF_TYPE: StepSetting = { key: 'entity', as: 'type', required: true };
/** Read by `wait_until` and `wait_base` for both waits. */
const COUNTED: readonly StepSetting[] = [
  { key: 'relative_to', as: 'path' },
  { key: 'business_time', as: 'yes', default: false },
  { key: 'calendar_id', as: 'calendar', when: { key: 'business_time', is: ['true'] } },
];
const CHANGES = ['create', 'update', 'delete', 'restore', 'merge'] as const;
const AMONG_PEOPLE = { key: 'strategy', is: ['round_robin', 'least_loaded', 'skills'] } as const;

export const STEP_SETTINGS: Readonly<Record<string, readonly StepSetting[]>> = {
  trigger: [
    { key: 'trigger_type', as: 'choice', default: 'manual', choices: ['manual', ...CHANGES, 'schedule'] },
    { key: 'entity_logicalname', as: 'type', required: true, when: { key: 'trigger_type', is: CHANGES } },
    { key: 'attributes', as: 'fields', when: { key: 'trigger_type', is: ['update'] } },
    { key: 'expression', as: 'rule', when: { key: 'trigger_type', is: ['create', 'update'] } },
    { key: 'condition', as: 'match', when: { key: 'trigger_type', is: ['create', 'update'] } },
    { key: 'schedule', as: 'schedule', required: true, when: { key: 'trigger_type', is: ['schedule'] } },
    { key: 'for_each_record_of', as: 'list', when: { key: 'trigger_type', is: ['schedule'] } },
    { key: 'overlap', as: 'choice', default: 'skip', choices: ['skip', 'queue'], when: { key: 'for_each_record_of' } },
  ],
  condition: [
    { key: 'expression', as: 'rule', required: true },
    { key: 'field', as: 'path' },
    { key: 'op', as: 'choice', default: 'eq', choices: ['eq', 'neq', 'gt', 'lt', 'contains', 'truthy'] },
    { key: 'value', as: 'value', when: { key: 'op', isNot: ['truthy'] } },
  ],
  create_record: [OF_TYPE],
  update_record: [OF_TYPE, { key: 'on_conflict', as: 'choice', default: 'retry_fresh', choices: ['retry_fresh', 'merge', 'stop', 'ask_person'] }],
  restore_record: [OF_TYPE],
  duplicate_check: [OF_TYPE],
  assign: [
    OF_TYPE,
    { key: 'strategy', as: 'choice', default: 'round_robin', choices: ['round_robin', 'least_loaded', 'skills', 'territory', 'rule'] },
    { key: 'skills', as: 'words', when: { key: 'strategy', is: ['skills'] } },
    { key: 'territory_field', as: 'field', default: 'territory_ref', when: { key: 'strategy', is: ['territory'] } },
    { key: 'rules', as: 'owners', required: true, when: { key: 'strategy', is: ['rule'] } },
    { key: 'team_ref', as: 'record', of: 'team', when: AMONG_PEOPLE },
    { key: 'queue_ref', as: 'record', of: 'service_work_queue', when: AMONG_PEOPLE },
    { key: 'role_ref', as: 'record', of: 'role', when: AMONG_PEOPLE },
    { key: 'fallback_queue_ref', as: 'record', of: 'service_work_queue' },
  ],
  send_notification: [
    { key: 'is_global', as: 'yes', default: false },
    { key: 'recipient_user_ref', as: 'record', of: 'user_account', required: true, when: { key: 'is_global', isNot: ['true'] } },
    { key: 'subject', as: 'text' },
    // The template that counts when none is chosen is not there unless somebody made it.
    { key: 'body_text', as: 'long', required: true, or: 'template_key' },
    { key: 'template_key', as: 'template' },
    { key: 'locale', as: 'choice', default: 'en', choices: ['en', 'ar'] },
  ],
  approval: [
    { key: 'ttl_hours', as: 'span', of: 'hour', default: 72 },
    { key: 'action_type', as: 'code', default: 'workflow.approval' },
  ],
  wait: [{ key: 'delay_seconds', as: 'span', of: 'second', default: 0 }, ...COUNTED, { key: 'resume_at', as: 'moment' }],
  wait_for_event: [
    { key: 'entity_logicalname', as: 'type' },
    { key: 'condition', as: 'match' },
    { key: 'timeout_seconds', as: 'span', of: 'second' },
    ...COUNTED,
  ],
  sub_workflow: [{ key: 'definition_logicalname', as: 'flow', required: true }],
  for_each: [{ key: 'definition_logicalname', as: 'flow', required: true }, { key: 'batch_size', as: 'number', default: 100, min: 1, max: 100 }],
  webhook: [{ key: 'url', as: 'code', required: true }, { key: 'method', as: 'choice', default: 'POST', choices: ['POST', 'GET', 'PUT', 'PATCH', 'DELETE'] }],
  // The step of an app itself is chosen when it is added, and `config` holds the settings that app asks for (`appSettings`).
  module_step: [
    { key: 'handler', as: 'code', required: true },
    { key: 'config', as: 'json' },
    { key: 'retry_after_seconds', as: 'span', of: 'second', default: 3600 },
  ],
  connector: [{ key: 'system', as: 'system', required: true }, { key: 'operation', as: 'code', required: true }],
  custom_action: [{ key: 'action', as: 'action', required: true }, { key: 'args', as: 'values' }],
  map: [{ key: 'mapping', as: 'mapping', required: true }, { key: 'each', as: 'path' }],
  join: [
    { key: 'mode', as: 'choice', default: 'all', choices: ['all', 'any', 'n_of_m'] },
    { key: 'n', as: 'number', default: 1, min: 1, when: { key: 'mode', is: ['n_of_m'] } },
  ],
  route: [{ key: 'routes', as: 'words', required: true }, { key: 'purpose', as: 'text' }],
  agent_step: [
    { key: 'agent_definition_ref', as: 'code', required: true },
    { key: 'risk_ceiling', as: 'choice', default: 'consequential', choices: ['read', 'reversible', 'consequential'] },
    { key: 'allowed_action_ids', as: 'words' },
    { key: 'step_budget', as: 'number', min: 1 },
    { key: 'tainted_input', as: 'yes', default: false },
  ],
};

const HIJRI = { key: 'mode', is: ['hijri_time'] } as const;

/** What the settings of the platform's own app steps are, beyond what their schema says. */
const OF_APPS: Readonly<Record<string, Readonly<Record<string, Partial<StepSetting>>>>> = {
  'events.raise': { event: { as: 'event', required: true }, payload: { as: 'values' } },
  'integration.rpa': { system: { as: 'system' }, allowed_hosts: { as: 'words' }, steps: { as: 'robot' }, timeout_ms: { as: 'span', of: 'millisecond' } },
  'marketing.send_email': { design_id: { as: 'record', of: 'marketing_email_design' }, purpose: { as: 'purpose' } },
  'marketing.nurture_run': { program_id: { as: 'record', of: 'marketing_nurture_program' }, purpose: { as: 'purpose' } },
  'marketing.list_add': { list_id: { as: 'record', of: 'marketing_list' } },
  'marketing.list_remove': { list_id: { as: 'record', of: 'marketing_list' } },
  'marketing.campaign_add': { campaign_id: { as: 'record', of: 'campaign' } },
  'marketing.wait_calendar': {
    calendar_id: { as: 'calendar', required: true, or: 'hijri_month' }, hijri_month: { as: 'month', required: true, when: HIJRI }, after_iftar: { when: HIJRI },
    iftar_time: { as: 'time', when: { key: 'after_iftar', is: ['true'] } },
  },
  'marketing.engagement': { node_id: { as: 'step' } },
  'marketing.split': { variants: { as: 'shares' } },
};

interface SchemaProperty { type?: string; enum?: unknown[]; default?: unknown; minimum?: number; maximum?: number }

/** The settings of a step that an app brings (`GET /api/v1/workflow/step-handlers`), from its JSON Schema and what is known about it. Pure. */
export function appSettings({ key: step, config_schema }: Pick<StepHandlerInfo, 'key' | 'config_schema'>): StepSetting[] {
  const known = OF_APPS[step] ?? {};
  const schema = (config_schema && typeof config_schema === 'object' ? config_schema : {}) as { properties?: Record<string, SchemaProperty>; required?: string[] };
  const given: [string, SchemaProperty][] = Object.entries(schema.properties ?? {});
  const all = given.length ? given : Object.keys(known).map((key): [string, SchemaProperty] => [key, {}]);
  return all.map(([key, one]) => {
    const as: GivenAs = Array.isArray(one.enum) ? 'choice' : one.type === 'boolean' ? 'yes'
      : one.type === 'integer' || one.type === 'number' ? 'number' : one.type === 'string' ? 'text' : 'json';
    const usual = ['string', 'number', 'boolean'].includes(typeof one.default) ? one.default as string | number | boolean : undefined;
    return {
      key, as, choices: one.enum?.map(String), default: usual, min: one.minimum, max: one.maximum, required: !!schema.required?.includes(key), ...known[key],
    };
  });
}

type Config = Readonly<Record<string, unknown>>;
const configOf = (value: unknown): Config | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Config : null);

/** Whether a setting is asked for beside these others. Pure. */
export function isAsked(setting: StepSetting, all: readonly StepSetting[], config: Config): boolean {
  const { when } = setting;
  if (!when) return true;
  const gate = all.find(one => one.key === when.key);
  if (gate && !isAsked(gate, all, config)) return false;
  const value = config[when.key] ?? gate?.default;
  if (when.is) return when.is.includes(String(value));
  return when.isNot ? !when.isNot.includes(String(value)) : value !== undefined && value !== null && value !== '';
}

/** The settings to ask for now. A condition holds either a rule or a comparison. Pure. */
export function askedNow(type: string, all: readonly StepSetting[], config: Config): StepSetting[] {
  const asked = all.filter(one => isAsked(one, all, config));
  if (type !== 'condition') return asked;
  return asked.filter(one => (one.key === 'expression') === (config['expression'] !== undefined));
}

/** The step as it is after a setting changed: what is no longer asked for goes with it. Pure. */
export function withSetting(all: readonly StepSetting[], config: Config, key: string, value: unknown): Record<string, unknown> {
  const { [key]: _, ...others } = config;
  const next: Record<string, unknown> = value === undefined ? others : { ...config, [key]: value };
  const before = all.filter(one => isAsked(one, all, config));
  for (const one of before) if (one.key !== key && !isAsked(one, all, next)) delete next[one.key];
  return next;
}

const isGiven = (value: unknown): boolean => (
  typeof value === 'string' ? !!value.trim() : typeof value === 'object' && value !== null ? !!Object.keys(value).length : value !== undefined && value !== null
);

/** Whether a step fails without a setting, beside its others. Pure. */
export function isNeeded({ required, or }: StepSetting, config: Config): boolean { return !!required && !(or && isGiven(config[or])); }

/** Whether a setting that is needed was not given. Pure. */
export function isMissing(setting: StepSetting, config: Config): boolean {
  const value = config[setting.key];
  if (!isNeeded(setting, config) || isGiven(value)) return false;
  return setting.default === undefined || (value !== undefined && value !== null);
}

/** A step of an app that can be added: its key, or null for any other step. Pure. */
export function appOf(node: { type: string; config?: Config }): string | null {
  const handler = node.type === 'module_step' ? node.config?.['handler'] : null;
  return typeof handler === 'string' && handler ? handler : null;
}

/** Settings that lie together in a step: under which name their words stand, where they are in it, and what they are now. */
export interface StepBlock { readonly step: string; readonly at: '' | '/config'; readonly all: readonly StepSetting[]; readonly config: Config | null }

/** The settings of a step; for a step of an app first what the app asks for. `apps` is null while it is not known what these bring. Pure. */
export function blocksOf(node: { type: string; config?: Config }, apps: readonly StepHandlerInfo[] | null): StepBlock[] {
  const own = STEP_SETTINGS[node.type] ?? [];
  const config = configOf(node.config);
  if (node.type !== 'module_step') return [{ step: node.type, at: '', all: own, config }];
  const app = appOf(node);
  const info = apps?.find(one => one.key === app);
  const rest = own.filter(({ key }) => (key === 'handler' ? !app : key !== 'config' || (!!apps && !info)));
  return [...(info ? [{ step: info.key, at: '/config' as const, all: appSettings(info), config: configOf(config?.['config']) }] : []), { step: node.type, at: '', all: rest, config }];
}
