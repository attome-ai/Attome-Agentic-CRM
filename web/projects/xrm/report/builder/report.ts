import type { ApiComponents } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import { targetOf } from '@attome/xrm/core/entity/data';
import { type ConditionKind, type DayClock, type ListCondition, conditionKind } from '@attome/xrm/core/entity/shared';
import { type BuilderAggregate, type BuilderGroup, buildSpec, emptyState, stateFromSpec } from '@attome/xrm/core/query/parts';

/**
 * P1-T1: a report as the page holds it, and the QuerySpec it is saved and run
 * as (`attome_records::query_spec`). Pure.
 */

/** How a report shows its records: one by one, added up for each group, or for two groups at once. */
export const LAYOUTS = ['list', 'totals', 'cross'] as const;
export type Layout = (typeof LAYOUTS)[number];

export type Spec = Record<string, unknown>;
/** What a saved report asks for when it is run. */
export interface Parameter { name: string; type: ApiComponents['schemas']['ParamType']; required?: boolean; default?: unknown }
/** A report somebody saved. */
export type SavedReport = Omit<ApiComponents['schemas']['SharedQuery'], 'query_spec' | 'parameters'> & { query_spec: Spec; parameters: Parameter[] };

/** Something the report asks when it is opened; the answer narrows its records. */
export interface Question { field: string; way: Way; name: string }
/** An answer the way its box holds it: a day, a number, a choice or a record's id as text. */
export type Answers = Readonly<Record<string, string | null>>;

export interface ReportState {
  entity: string;
  layout: Layout;
  /** The columns of a list: fields of the record type, or of a linked record by its path. */
  columns: readonly string[];
  conditions: readonly ListCondition[];
  /** Conditions the page has no words for: they hold as they came. */
  extraWhere: Spec | null;
  questions: readonly Question[];
  /** What each row stands for, and in a cross table each column. */
  down: BuilderGroup;
  across: BuilderGroup;
  figure: BuilderAggregate;
}

const NOTHING: BuilderGroup = { field: '', bucket: '' };

export function emptyReport(entity: string): ReportState {
  return { entity, layout: 'list', columns: [], conditions: [], extraWhere: null, questions: [], down: NOTHING, across: NOTHING, figure: { func: 'count', field: '' } };
}

/** The ways a question can compare, with the server's word for each. A moment before midnight still belongs to its day. */
const WAYS = {
  text: { contains: 'contains', is: 'eq' },
  number: { least: 'gte', most: 'lte', is: 'eq' },
  day: { from: 'gte', until: 'lte', on: 'eq' },
  moment: { from: 'gte', until: 'lt' },
  'yes-no': { is: 'eq' },
  choice: { is: 'eq' },
  record: { is: 'eq' },
  choices: {},
} as const satisfies Record<ConditionKind, Partial<Record<string, string>>>;
export type Way = 'contains' | 'is' | 'least' | 'most' | 'from' | 'until' | 'on';

const TYPES: Readonly<Record<ConditionKind, Parameter['type']>> = {
  text: 'text', number: 'number', day: 'date', moment: 'date', 'yes-no': 'bool', choice: 'text', choices: 'text', record: 'uuid',
};

/** How a field can be asked for; none for one that holds several choices, or leads to records of no known type. */
export function waysOf(field: FieldSchema): readonly Way[] {
  const kind = conditionKind(field);
  return kind === 'record' && !targetOf(field) ? [] : Object.keys(WAYS[kind]) as Way[];
}

const op = (field: FieldSchema, way: Way): string => (WAYS[conditionKind(field)] as Partial<Record<Way, string>>)[way] ?? 'eq';

/** A new question about a field, under a name no other question has. */
export function newQuestion(field: FieldSchema, taken: readonly Question[]): Question {
  const base = field.name.toLowerCase().replaceAll(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '') || 'value';
  let name = base;
  for (let n = 2; taken.some(one => one.name === name); n++) name = `${base}_${n}`;
  const used = taken.filter(one => one.field === field.name).map(one => one.way);
  const ways = waysOf(field);
  return { field: field.name, way: ways.find(way => !used.includes(way)) ?? ways[0], name };
}

/** Whether there is enough to run. */
export function isReady({ layout, columns, down, across, figure }: ReportState): boolean {
  if (layout === 'list') return columns.length > 0;
  return !!down.field && (figure.func === 'count' || !!figure.field) && (layout === 'totals' || (!!across.field && across.field !== down.field));
}

type Describe = (name: string) => FieldSchema | undefined;
interface Node extends Spec { kind?: string; all?: Node[] }

/** The conditions that all have to hold, however they were put together. */
function flat(where: unknown): Node[] {
  const node = where as Node | null | undefined;
  if (!node) return [];
  return node.kind === 'and' && Array.isArray(node.all) ? node.all.flatMap(flat) : [node];
}
const together = (nodes: Node[]): Node | null => (nodes.length > 1 ? { kind: 'and', all: nodes } : nodes[0] ?? null);

/** The QuerySpec of a report. */
export function reportSpec(state: ReportState, fieldOf: Describe, clock: DayClock): Spec {
  const { entity, layout, columns, conditions, extraWhere, questions, down, across, figure } = state;
  const spec = buildSpec({
    ...emptyState(entity), conditions, extraWhere,
    ...(layout === 'list' ? { select: columns } : { groups: layout === 'cross' ? [down, across] : [down], aggregates: [figure] }),
  }, fieldOf, clock);
  const asked = questions.flatMap(({ field, way, name }) => { const shape = fieldOf(field); return shape ? [{ kind: 'param', field, op: op(shape, way), param: name }] : []; });
  const where = together([...flat(spec['where']), ...asked]);
  const { where: _, ...rest } = spec;
  // The totals are the server's, so an average has a true total and not one of its rows.
  return { ...rest, ...(where ? { where } : {}), ...(layout === 'list' ? {} : { totals: layout === 'cross' ? 'cube' : 'rollup' }) };
}

/** A saved QuerySpec as the page shows it; null for one the page can run and not change. */
export function reportFromSpec(spec: Spec, fieldOf: Describe): ReportState | null {
  const { totals: _, where, ...rest } = spec;
  const nodes = flat(where);
  const questions = nodes.filter(({ kind }) => kind === 'param').map(({ field, op: compared, param }) => {
    const shape = fieldOf(String(field));
    return { field: String(field), way: shape && waysOf(shape).find(way => op(shape, way) === compared), name: String(param) };
  });
  const state = stateFromSpec({ ...rest, where: together(nodes.filter(({ kind }) => kind !== 'param')) });
  if (!state || state.sortField || questions.some(({ way }) => !way)) return null;
  const [down, across, ...more] = state.groups;
  const [figure, ...others] = state.aggregates;
  if (more.length || others.length || !!down !== !!figure) return null;
  return {
    ...emptyReport(state.entity), columns: state.select, conditions: state.conditions, extraWhere: state.extraWhere, questions: questions as Question[],
    layout: across ? 'cross' : down ? 'totals' : 'list', down: down ?? NOTHING, across: across ?? NOTHING, figure: figure ?? { func: 'count', field: '' },
  };
}

/** The viewer's days: which one a moment falls on, and the ones beside it. */
export interface ReportClock extends DayClock {
  dayOf(moment: string): string;
  after(day: string): string;
  before(day: string): string;
}

/** What an answer is sent as; null while there is none. */
function valueOf(field: FieldSchema, way: Way, answer: string | null | undefined, clock: ReportClock): unknown {
  const text = answer?.trim();
  if (!text) return null;
  switch (conditionKind(field)) {
    case 'number': return Number.isFinite(Number(text)) ? Number(text) : null;
    case 'yes-no': return text === 'true';
    case 'moment': return clock.startOf(way === 'until' ? clock.after(text) : text);
    default: return text;
  }
}

/** The values a run is sent, and whether every question has one. */
export function answersFor(questions: readonly Question[], answers: Answers, fieldOf: Describe, clock: ReportClock): { values: Spec; missing: boolean } {
  const values: Spec = {};
  for (const { field, way, name } of questions) {
    const shape = fieldOf(field);
    const value = shape ? valueOf(shape, way, answers[name], clock) : null;
    if (value !== null) values[name] = value;
  }
  return { values, missing: Object.keys(values).length < questions.length };
}

/** What a saved report asks for; the answers given now are what it opens with. */
export function parametersOf(questions: readonly Question[], values: Spec, fieldOf: Describe): Parameter[] {
  return questions.flatMap(({ field, name }) => {
    const shape = fieldOf(field);
    return shape ? [{ name, type: TYPES[conditionKind(shape)], required: true, ...(name in values ? { default: values[name] } : {}) }] : [];
  });
}

/** The answers a saved report opens with, the way their boxes hold them. */
export function usualAnswers(questions: readonly Question[], parameters: readonly Parameter[], fieldOf: Describe, clock: ReportClock): Answers {
  return Object.fromEntries(questions.map(({ field, way, name }) => {
    const usual: unknown = parameters.find(one => one.name === name)?.default;
    if (usual === undefined || usual === null) return [name, null];
    const shape = fieldOf(field);
    if (!shape || conditionKind(shape) !== 'moment') return [name, String(usual)];
    const day = clock.dayOf(String(usual));
    return [name, way === 'until' ? clock.before(day) : day];
  }));
}

/** One group of an answer; `rolled_up` names what it adds up. */
export interface AnswerGroup { keys: Spec; values: Spec; rolled_up?: string[] }
/** A row or a column: its value as the server sent it, which orders it, and as text, which tells it apart. */
export interface Line { key: string; raw: unknown }
export interface CrossTable {
  rows: readonly Line[];
  columns: readonly Line[];
  /** What a row and a column come to, as the server sent it; `null` for the total of either. */
  at(row: string | null, column: string | null): unknown;
}

const keyOf = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
/** A figure as a number: the server sends amounts as text, to the last digit. A day is none. */
export const numberOf = (value: unknown): number | null => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/** An answer in groups as a table: a row for each value of `down`, and a column for each of `across`. */
export function crossTable(groups: readonly AnswerGroup[], figure: string, down: string, across?: string): CrossTable {
  const rows = new Map<string, unknown>();
  const columns = new Map<string, unknown>();
  const cells = new Map<string, unknown>();
  const place = (row: string | null, column: string | null): string => JSON.stringify([row, column]);
  for (const { keys, values, rolled_up = [] } of groups) {
    const row = rolled_up.includes(down) ? null : keyOf(keys[down]);
    const column = !across || rolled_up.includes(across) ? null : keyOf(keys[across]);
    if (row !== null) rows.set(row, keys[down]);
    if (column !== null && across) columns.set(column, keys[across]);
    cells.set(place(row, column), values[figure]);
  }
  const lines = (found: Map<string, unknown>): Line[] => [...found].map(([key, raw]) => ({ key, raw }));
  return { rows: lines(rows), columns: lines(columns), at: (row, column) => cells.get(place(row, column)) ?? null };
}
