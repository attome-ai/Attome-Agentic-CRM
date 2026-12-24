import type { ApiComponents } from '@attome/base';

type Schemas = ApiComponents['schemas'];

/** `attome_records::customer_tests::CustomerTest`. */
export type CustomerTest = Schemas['CustomerTest'];
/** `attome_api::customer_test_admin::CustomerTestRunResult`. */
export type CustomerTestRunResult = Schemas['CustomerTestRunResult'];
/** `attome_api::customer_test_admin::CustomerTestRunAll`. */
export type CustomerTestRunAll = Schemas['CustomerTestRunAll'];

export const STEP_OPS = ['create', 'update', 'delete'] as const;
export type StepOp = (typeof STEP_OPS)[number];
export const ERROR_KINDS = ['validation', 'forbidden', 'conflict', 'not_found', 'other'] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];
export const ACTIONS = ['read', 'create', 'update', 'delete'] as const;
export type Action = (typeof ACTIONS)[number];
/** How a tried flow may end; empty for any end. */
export const FLOW_ENDS = ['', 'completed', 'would_wait', 'failed'] as const;
export const CHECK_KINDS = ['value', 'error', 'access', 'flow'] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

/** A field and what it holds. */
export interface Held { readonly field: string; readonly value: unknown }
/** A record of the test, by the name the test gives it. */
export interface TestRecord { readonly entity: string; readonly name: string }
/** A record the test starts from. */
export interface StartRecord extends TestRecord { readonly values: readonly Held[] }
/** One change that is tried. */
export interface TestStep extends StartRecord { readonly op: StepOp }

/** What must hold afterwards; each kind reads its own parts. */
export interface TestCheck extends TestRecord, Held {
  readonly kind: CheckKind;
  readonly error: ErrorKind;
  readonly action: Action;
  readonly allowed: boolean;
  readonly flow: string;
  readonly ends: string;
  readonly reaches: readonly string[];
}

/** A test as its page edits it. */
export interface TestDraft {
  readonly name: string;
  readonly description: string;
  readonly blocking: boolean;
  readonly nightly: boolean;
  /** A person tries it, step by step, instead of Attome. */
  readonly byHand: boolean;
  /** What the person does, one step a line. */
  readonly todo: string;
  readonly role: string;
  readonly start: readonly StartRecord[];
  readonly steps: readonly TestStep[];
  readonly checks: readonly TestCheck[];
}

export const NEW_CHECK: TestCheck = { kind: 'value', entity: '', name: '', field: '', value: null, error: 'forbidden', action: 'read', allowed: true, flow: '', ends: '', reaches: [] };

type Doc = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): Doc[] => (Array.isArray(value) ? value.filter((one): one is Doc => typeof one === 'object' && one !== null) : []);
const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);
const among = <T extends string>(all: readonly T[], value: unknown, usual: T): T => all.find(one => one === value) ?? usual;
const held = (value: unknown): Held[] => (typeof value === 'object' && value !== null ? Object.entries(value).map(([field, of]) => ({ field, value: of })) : []);
const record = (values: readonly Held[]): Doc => Object.fromEntries(values.filter(({ field }) => field).map(({ field, value }) => [field, value]));

/** The steps a person follows, without the empty lines. Pure. */
export function todoOf(draft: Pick<TestDraft, 'todo'>): string[] {
  return draft.todo.split('\n').map(line => line.trim()).filter(Boolean);
}

/** Whether a person tries this test. Pure. */
export function isByHand(test: Pick<CustomerTest, 'definition'>): boolean {
  return words((test.definition as Doc)['checklist']).length > 0;
}

function checkOf(doc: Doc): TestCheck {
  const at = { ...NEW_CHECK, entity: text(doc['entity']), name: text(doc['ref']) };
  if ('error' in doc) return { ...at, kind: 'error', error: among(ERROR_KINDS, doc['error'], 'other') };
  if ('flow' in doc) return { ...at, kind: 'flow', flow: text(doc['flow']), ends: text(doc['status']), reaches: words(doc['reaches']) };
  if ('action' in doc) return { ...at, kind: 'access', action: among(ACTIONS, doc['action'], 'read'), allowed: doc['allowed'] === true };
  return { ...at, field: text(doc['attribute']), value: doc['equals'] ?? null };
}

/** A stored test, or none for a new one, as its page edits it. Pure. */
export function draftOf(test: CustomerTest | null): TestDraft {
  const doc = (test?.definition ?? {}) as Doc;
  const todo = words(doc['checklist']);
  return {
    name: test?.name ?? '', description: test?.description ?? '', blocking: test?.blocking ?? false, nightly: test?.live_safe ?? false,
    byHand: todo.length > 0, todo: todo.join('\n'), role: text(doc['as_role']),
    start: list(doc['given']).map(one => ({ entity: text(one['entity']), name: text(one['ref']), values: held(one['record']) })),
    steps: list(doc['when']).map(one => ({ op: among(STEP_OPS, one['op'], 'create'), entity: text(one['entity']), name: text(one['ref']), values: held(one['values']) })),
    checks: list(doc['expect']).map(checkOf),
  };
}

function checkDoc(check: TestCheck): Doc {
  switch (check.kind) {
    case 'error': return { error: check.error };
    case 'access': return { entity: check.entity, action: check.action, allowed: check.allowed };
    case 'flow': return {
      flow: check.flow, entity: check.entity, ref: check.name,
      ...(check.ends ? { status: check.ends } : {}), ...(check.reaches.length ? { reaches: check.reaches } : {}),
    };
    case 'value': return { entity: check.entity, ref: check.name, attribute: check.field, equals: check.value };
  }
}

/** What the API keeps of a draft (`attome_records::customer_tests::TestDefinition`). Pure. */
export function definitionOf(draft: TestDraft): Doc {
  if (draft.byHand) return { checklist: todoOf(draft) };
  const named = ({ entity, name }: TestRecord) => ({ entity, ...(name ? { ref: name } : {}) });
  return {
    ...(draft.role.trim() ? { as_role: draft.role.trim() } : {}),
    given: draft.start.map(one => ({ ...named(one), record: record(one.values) })),
    when: draft.steps.map(one => ({ op: one.op, ...named(one), values: one.op === 'delete' ? {} : record(one.values) })),
    expect: draft.checks.map(checkDoc),
  };
}

/** The records there are before step `before`, or after all of them. Pure. */
export function recordsOf(draft: Pick<TestDraft, 'start' | 'steps'>, before = draft.steps.length): TestRecord[] {
  return [...draft.start, ...draft.steps.slice(0, before).filter(({ op }) => op === 'create')].filter(({ name }) => name);
}

/** A name no record of the test has yet: "Account 2". Pure. */
export function freshName(label: string, draft: Pick<TestDraft, 'start' | 'steps'>): string {
  const taken = new Set(recordsOf(draft).map(({ name }) => name));
  for (let n = 1; ; n += 1) if (!taken.has(`${label} ${n}`)) return `${label} ${n}`;
}

/** The first thing that is missing before the test can be kept, by its key; null when nothing is. Pure. */
export function missingIn(draft: TestDraft): string | null {
  if (!draft.name.trim()) return 'name';
  if (draft.byHand) return todoOf(draft).length ? null : 'todo';
  if (draft.start.some(({ entity }) => !entity)) return 'startType';
  if (draft.steps.some(({ op, entity, name }) => !entity || (op !== 'create' && !name))) return 'step';
  const whole = (check: TestCheck) => check.kind === 'error'
    || (check.kind === 'access' && check.entity)
    || (check.kind === 'value' && check.name && check.field)
    || (check.kind === 'flow' && check.name && check.flow);
  if (!draft.checks.every(whole)) return 'check';
  return draft.checks.length ? null : 'checks';
}
