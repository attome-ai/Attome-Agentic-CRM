/** One row of what an action handed back. */
export type AnswerRow = Readonly<Record<string, unknown>>;

/** A column of it. */
export interface AnswerColumn {
  name: string;
  label: string;
  /** The field's type; empty when the answer does not say. */
  type: string;
  /** The record type its values point at. */
  target: string | null;
}

/** A record that was found. */
export interface FoundRecord { entity: string; id: string; title: string; note: string }

/** What an action handed back, as far as it can be drawn. */
export type Answer =
  /** Rows; with `entity`, each of them is a record of that type. */
  | { kind: 'rows'; entity: string | null; columns: AnswerColumn[]; rows: AnswerRow[] }
  /** One record and its values. */
  | { kind: 'record'; id: string; row: AnswerRow }
  | { kind: 'found'; records: FoundRecord[] };

/** Nobody reads these. */
const TECHNICAL = /^(?:id|row_version|entity_id|__\w+)$/;

/**
 * An action's result, read so that a person can look at it: rows, a record, or
 * records that were found. `null` when it is none of these; then only its text
 * can be shown. It comes out of the model's loop and is not trusted: it is
 * parsed, never drawn as markup. Pure.
 */
export function answerOf(content: string): Answer | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  const root = asRow(parsed);
  if (!root) return null;

  const data = asRow(root['data']);
  if (data && Array.isArray(data['columns']) && Array.isArray(data['records'])) {
    const columns = rowsOf(data['columns'])
      .filter(({ name, is_visible }) => typeof name === 'string' && !TECHNICAL.test(name) && is_visible !== false)
      .map(one => ({
        name: String(one['name']), label: textOf(one['display_name']), type: textOf(one['data_type']),
        target: textOf(one['lookup_target_entity']) || null,
      }));
    const entity = textOf(asRow(root['metadata'])?.['entity_logical_name']) || null;
    return columns.length ? { kind: 'rows', entity, columns, rows: rowsOf(data['records']) } : null;
  }
  if (data && typeof root['id'] === 'string') return { kind: 'record', id: root['id'], row: { ...data, __lookups: root['lookups'] } };

  const records = rowsOf(root['items'])
    .filter(one => typeof one['entity_logicalname'] === 'string' && typeof one['record_id'] === 'string')
    .map(one => ({
      entity: String(one['entity_logicalname']), id: String(one['record_id']), title: textOf(one['title']), note: textOf(one['subtitle']),
    }));
  if (records.length) return { kind: 'found', records };

  const rows = rowsOf(root['rows']);
  const names = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(name => !TECHNICAL.test(name));
  return names.length
    ? { kind: 'rows', entity: null, columns: names.map(name => ({ name, label: '', type: '', target: null })), rows }
    : null;
}

/** The fields of a record that hold something, in the order they came. Pure. */
export function filledFields(row: AnswerRow): string[] {
  return Object.keys(row).filter(name => !TECHNICAL.test(name) && row[name] !== null && row[name] !== undefined && row[name] !== '');
}

/** The name the server gave a linked record along with the row. */
export function linkedName(row: AnswerRow, column: string): string {
  return textOf(asRow(asRow(row['__lookups'])?.[column])?.['name']);
}

/** Rows a chart still shows well. */
const MOST_BARS = 12;

/** The length of each bar, up to 100, when `rows` are one name and one amount each; else null. Pure. */
export function barsOf(columns: readonly AnswerColumn[], rows: readonly AnswerRow[]): number[] | null {
  if (columns.length !== 2 || rows.length < 2 || rows.length > MOST_BARS) return null;
  const amounts = rows.map(row => row[columns[1].name]);
  if (!amounts.every((one): one is number => typeof one === 'number' && one >= 0)) return null;
  const most = Math.max(...amounts);
  return amounts.map(one => (most > 0 ? Math.round((100 * one) / most) : 0));
}

function asRow(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function rowsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRow).filter(one => one !== null) : [];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
