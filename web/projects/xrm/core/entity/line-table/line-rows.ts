import { Exact, apiErrorOf } from '@attome/base';
import type { ApiError } from '@attome/base';
import type { LineAnswer, RecordValues } from '@attome/xrm/core/entity/data';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';

/** Which lines a table shows, and how. */
export interface LineList {
  /** The lines' record type, by its API name. */
  entity: string;
  /** Their field that holds the document. */
  via: string;
  /** Their fields that are columns, in this order. */
  fields: readonly string[];
  /** This person may type in them. */
  editable?: boolean;
  /** The document's fields that stand under the table: what the lines come to. */
  totals?: readonly string[];
}

/** What is wrong, by field; under `''` what is wrong with the line as a whole. */
export type LineFaults = Readonly<Record<string, string>>;

/** One line of the table, stored or new. */
export interface LineRow {
  /** Tells the rows on the screen apart. */
  readonly key: number;
  /** None for a line that is not stored yet. */
  readonly id: string | null;
  readonly version: number | null;
  readonly stored: RecordValues;
  /** The line as it stands on the screen. */
  readonly now: RecordValues;
  /** The fields a person filled in. What the server filled in gives way to its next answer. */
  readonly typed: ReadonlySet<string>;
  /** What the server could not fill in, by field, with the code of its refusal. */
  readonly missing: Readonly<Record<string, string>>;
  readonly faults: LineFaults;
}

let nextKey = 0;

export function newRow(): LineRow {
  return { key: ++nextKey, id: null, version: null, stored: {}, now: {}, typed: new Set(), missing: {}, faults: {} };
}

/** A line as the server has it; `key` when it is on the screen already. */
export function storedRow(id: string, version: number, values: RecordValues, key = ++nextKey): LineRow {
  return { key, id, version, stored: values, now: values, typed: new Set(), missing: {}, faults: {} };
}

function without<T>(record: Readonly<Record<string, T>>, names: readonly string[]): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => !names.includes(name)));
}

/**
 * The line after a person filled in `values`. A new line begins with
 * `begins`; `again` are the fields the server is asked for once more. What
 * stood in those was about something else: the price of another product.
 */
export function typedIn(row: LineRow, values: RecordValues, begins: RecordValues = {}, again: readonly string[] = []): LineRow {
  const names = Object.keys(values);
  const asked = again.filter(name => !names.includes(name));
  return {
    ...row,
    now: { ...without({ ...(row.id ? {} : begins), ...row.now }, asked), ...values },
    typed: new Set([...row.typed, ...names].filter(name => !asked.includes(name))),
    missing: without(row.missing, [...names, ...asked]),
    faults: without(row.faults, ['', ...names, ...asked]),
  };
}

/** The line with what the server knows about it, where nobody typed something else. */
export function knownNow(row: LineRow, answer: LineAnswer): LineRow {
  const typed = [...row.typed];
  return { ...row, now: { ...row.now, ...without(answer.values, typed) }, missing: without(answer.missing ?? {}, typed) };
}

/** A new line nobody has put anything in; what it began with does not count. */
export function isBlank(row: LineRow): boolean {
  return !row.id && ![...row.typed].some(name => !isEmptyFieldValue(row.now[name]));
}

function same(a: unknown, b: unknown): boolean {
  if (isEmptyFieldValue(a) || isEmptyFieldValue(b)) return isEmptyFieldValue(a) && isEmptyFieldValue(b);
  if (typeof a === 'number' || typeof b === 'number') return Exact.of(a).is(Exact.of(b));
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The fields that are not as they are stored. */
export function changesOf(row: LineRow): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row.now)
    .filter(([name, value]) => !same(value, row.stored[name]))
    .map(([name, value]) => [name, isEmptyFieldValue(value) ? null : value]));
}

export function isChanged(row: LineRow): boolean {
  return row.id ? Object.keys(changesOf(row)).length > 0 : !isBlank(row);
}

/** One step of a combined save (`POST /api/v1/composite`). */
export interface LineStep {
  ref: string;
  method: 'create' | 'update' | 'delete';
  entity: string;
  id?: string;
  if_match?: number;
  body?: Record<string, unknown>;
}

/** The most steps the server takes at once. */
export const MOST_STEPS = 25;

/**
 * What stores the table: lines taken away, lines changed, new lines in their
 * order. `finish` adds what belongs to a value, such as an amount's currency.
 * A step is called after its row (`r12`), so its answer finds the row again.
 */
export function stepsOf(
  list: Pick<LineList, 'entity' | 'via'>, document: string, rows: readonly LineRow[], gone: readonly LineRow[],
  finish: (values: Record<string, unknown>) => Record<string, unknown>,
): LineStep[][] {
  const { entity, via } = list;
  const steps: LineStep[] = [
    ...gone.map(row => ({ ref: refOf(row), method: 'delete' as const, entity, id: row.id!, if_match: row.version! })),
    ...rows.filter(row => row.id && isChanged(row)).map(row => ({
      ref: refOf(row), method: 'update' as const, entity, id: row.id!, if_match: row.version!, body: finish(changesOf(row)),
    })),
    ...rows.filter(row => !row.id && !isBlank(row)).map(row => ({
      ref: refOf(row), method: 'create' as const, entity, body: { ...finish(changesOf(row)), [via]: document },
    })),
  ];
  return Array.from({ length: Math.ceil(steps.length / MOST_STEPS) }, (_, at) => steps.slice(at * MOST_STEPS, (at + 1) * MOST_STEPS));
}

export function refOf(row: LineRow): string { return `r${row.key}`; }

/** What a combined save answers: one result per step. */
export interface StepsAnswer {
  results: {
    ref: string;
    status: number;
    body?: { id?: string; row_version?: number; data?: Record<string, unknown> } | null;
    error?: Record<string, unknown> | null;
  }[];
}

/** The status of a step that did not run because another was refused. */
const NOT_RUN = 424;

/** The step that was refused, and why. The steps after it did not run, and those before it were undone. */
export function refusalIn(answer: StepsAnswer): { ref: string; error: ApiError } | null {
  const refused = answer.results.filter(result => result.status >= 400);
  const first = refused.find(result => result.status !== NOT_RUN) ?? refused.at(0);
  return first ? { ref: first.ref, error: apiErrorOf(first.status, first.error, null) } : null;
}
