import type { LocalFormat } from '@attome/base';

/**
 * B6-T1: the editable grid's pure parts: which columns a cell editor can
 * edit, how a typed value becomes the value saved, and where the keyboard
 * moves the active cell (spreadsheet keys, with left and right swapped in a
 * right-to-left layout).
 */

/** The column types a grid cell edits in place. Lookups, files, images and rich text open the record instead. */
export const EDITABLE_TYPES = ['text', 'number', 'currency', 'date', 'date_time', 'bool', 'choice'] as const;
export type EditableType = (typeof EDITABLE_TYPES)[number];

export function editable(type: string): type is EditableType {
  return (EDITABLE_TYPES as readonly string[]).includes(type);
}

/** What the grid needs to know of a column. */
export interface GridColumn {
  name: string;
  label: string;
  type: string;
  /** Nobody edits it here: the record type does not have it, the person may not change it, or a cell is too small for it. */
  locked?: boolean;
  /** What a choice can be. */
  choices?: readonly { value: string; label: string }[];
}

export function takesEdits(column: GridColumn | undefined): column is GridColumn & { type: EditableType } {
  return !!column && !column.locked && editable(column.type);
}

/** A cell position. */
export interface CellPos {
  row: number;
  col: number;
}

/** What a key does to the active cell; `null` when the grid does not handle it. */
export type GridMove =
  | { kind: 'move'; to: CellPos }
  | { kind: 'edit' }
  | { kind: 'commit'; to: CellPos }
  | { kind: 'cancel' };

function clamp(pos: CellPos, rows: number, cols: number): CellPos {
  return { row: Math.max(0, Math.min(rows - 1, pos.row)), col: Math.max(0, Math.min(cols - 1, pos.col)) };
}

/**
 * The spreadsheet keyboard model. While not editing: arrows move (left and
 * right swapped when `rtl`), Tab and Shift+Tab move along the row and wrap
 * to the next or previous row (and leave the grid at its end or start, so
 * nobody is caught in it), Enter and F2 start editing. While editing:
 * Enter commits and moves down, Tab commits and moves along, Escape cancels;
 * other keys belong to the editor. Pure.
 */
export function keyMove(
  key: string,
  shift: boolean,
  editing: boolean,
  at: CellPos,
  rows: number,
  cols: number,
  rtl: boolean,
): GridMove | null {
  if (rows === 0 || cols === 0) return null;
  const along = (step: number): CellPos | null => {
    const next = at.row * cols + at.col + step;
    return next < 0 || next >= rows * cols ? null : { row: Math.floor(next / cols), col: next % cols };
  };
  if (editing) {
    if (key === 'Escape') return { kind: 'cancel' };
    if (key === 'Enter') return { kind: 'commit', to: clamp({ row: at.row + (shift ? -1 : 1), col: at.col }, rows, cols) };
    if (key === 'Tab') return { kind: 'commit', to: along(shift ? -1 : 1) ?? at };
    return null;
  }
  const forward = rtl ? -1 : 1;
  switch (key) {
    case 'ArrowDown': return { kind: 'move', to: clamp({ row: at.row + 1, col: at.col }, rows, cols) };
    case 'ArrowUp': return { kind: 'move', to: clamp({ row: at.row - 1, col: at.col }, rows, cols) };
    case 'ArrowRight': return { kind: 'move', to: clamp({ row: at.row, col: at.col + forward }, rows, cols) };
    case 'ArrowLeft': return { kind: 'move', to: clamp({ row: at.row, col: at.col - forward }, rows, cols) };
    case 'Home': return { kind: 'move', to: { row: at.row, col: 0 } };
    case 'End': return { kind: 'move', to: { row: at.row, col: cols - 1 } };
    case 'Tab': {
      const to = along(shift ? -1 : 1);
      return to && { kind: 'move', to };
    }
    case 'Enter':
    case 'F2': return { kind: 'edit' };
    default: return null;
  }
}

const YES: ReadonlySet<string> = new Set(['true', 'yes', '1', 'نعم']);
const NO: ReadonlySet<string> = new Set(['false', 'no', '0', 'لا']);

/** Reads and writes a date and time on the viewer's clock (`LocalFormat`). */
export type Clock = Pick<LocalFormat, 'toInput' | 'fromInput'>;

/** What was pasted into a column: as if typed, and a choice also by its label. Pure. */
export function pastedValue(column: GridColumn & { type: EditableType }, raw: string, clock: Clock): unknown {
  const text = raw.trim().toLowerCase();
  if (column.type !== 'choice' || !text) return parseCell(column.type, raw, clock);
  return column.choices?.find(({ value, label }) => value.toLowerCase() === text || label.toLowerCase() === text)?.value;
}

/**
 * The value saved for what was typed into a `type` cell: a number for a
 * number or currency (empty is `null`), `true` or `false` for yes/no, an ISO
 * moment for a date and time, the text otherwise; `undefined` when the text
 * is not a value of the type. Pure.
 */
export function parseCell(type: EditableType, raw: string, clock: Clock): unknown {
  const text = raw.trim();
  switch (type) {
    case 'number':
    case 'currency': {
      if (!text) return null;
      const n = Number(text.replace(/,/g, ''));
      return Number.isFinite(n) ? n : undefined;
    }
    case 'bool':
      return !text ? null : YES.has(text.toLowerCase()) ? true : NO.has(text.toLowerCase()) ? false : undefined;
    case 'date':
      return text ? (/^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined) : null;
    case 'date_time': {
      if (!text) return null;
      const typed = clock.fromInput(text);
      if (typed) return typed;
      const pasted = Date.parse(text);
      return Number.isNaN(pasted) ? undefined : new Date(pasted).toISOString();
    }
    default:
      return raw === '' ? null : raw;
  }
}

/** A value as its editor shows it. Pure. */
export function editorText(type: EditableType, value: unknown, clock: Clock): string {
  if (value === null || value === undefined) return '';
  if (type === 'date_time' && typeof value === 'string') return clock.toInput(value);
  if (type === 'date' && typeof value === 'string') return value.slice(0, 10);
  return String(value);
}

/** Whether `next` differs from `current`, as saved values. Pure. */
export function changed(current: unknown, next: unknown): boolean {
  const norm = (v: unknown) => (v === undefined ? null : v);
  return JSON.stringify(norm(current)) !== JSON.stringify(norm(next));
}
