import { Exact } from '@attome/base';
import { MOST_STEPS } from '@attome/xrm/core/entity/data';
import type { LineAnswer, RecordValues, SaveStep } from '@attome/xrm/core/entity/data';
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

/** The line without what the server said about it before: it has changed since, and nobody could say what holds now. */
export function unknownNow(row: LineRow, fills: readonly string[]): LineRow {
  const said = fills.filter(name => !row.typed.has(name));
  return { ...row, now: without(row.now, said), missing: without(row.missing, said) };
}

/**
 * A line that went as `sent`, came back as `stored` and is `now` on the
 * screen: what somebody typed in it meanwhile stays, as a change of what is
 * stored.
 */
export function keptSince(sent: LineRow, now: LineRow, stored: LineRow): LineRow {
  const since = Object.entries(now.now).filter(([name, value]) => !same(value, sent.now[name]));
  return { ...stored, now: { ...stored.now, ...Object.fromEntries(since) }, typed: new Set(since.map(([name]) => name)) };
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

/**
 * The fields that are not as they are stored. One that was taken out, like the
 * price of the product before, is sent empty: what is stored no longer holds.
 */
export function changesOf(row: LineRow): Record<string, unknown> {
  const names = new Set([...Object.keys(row.stored), ...Object.keys(row.now)]);
  return Object.fromEntries([...names]
    .filter(name => !same(row.now[name], row.stored[name]))
    .map(name => [name, isEmptyFieldValue(row.now[name]) ? null : row.now[name]]));
}

export function isChanged(row: LineRow): boolean {
  return row.id ? Object.keys(changesOf(row)).length > 0 : !isBlank(row);
}

/**
 * What stores the table: lines taken away, lines changed, new lines in their
 * order. `finish` adds what belongs to a value, such as an amount's currency.
 * A step is called after its row (`r12`), so its answer finds the row again.
 */
export function stepsOf(
  list: Pick<LineList, 'entity' | 'via'>, document: string, rows: readonly LineRow[], gone: readonly LineRow[],
  finish: (values: Record<string, unknown>) => Record<string, unknown>,
): SaveStep[][] {
  const { entity, via } = list;
  const steps: SaveStep[] = [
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

/**
 * The steps once more, for the versions the lines have `now`, or null when
 * somebody else changed one of them since `before`. That the server rounded
 * its `amounts` to `places`, because the document has another currency, is no
 * such change.
 */
export function stepsAgain(
  steps: readonly SaveStep[], before: readonly LineRow[], now: readonly LineRow[], amounts: ReadonlySet<string>, places: number,
): SaveStep[] | null {
  const rounded = (value: unknown) => Exact.of(value).round(places);
  const again = steps.flatMap(step => {
    if (!step.id) return [step];
    const [was, is] = [before, now].map(rows => rows.find(row => row.id === step.id));
    if (!was || !is) return [];
    const untouched = Object.keys(is.now).every(name =>
      same(was.now[name], is.now[name]) || (amounts.has(name) && rounded(was.now[name]).is(rounded(is.now[name]))));
    return untouched ? [{ ...step, if_match: is.version! }] : [];
  });
  return again.length === steps.length ? again : null;
}

export function refOf(row: LineRow): string { return `r${row.key}`; }
