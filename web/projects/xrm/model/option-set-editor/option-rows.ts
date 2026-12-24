import { apiName } from '@attome/xrm/core/admin/data';

/** One value of an option list (`attome_model::kinds::option_set`). */
export interface OptionValue {
  code: string;
  label_en: string;
  label_ar?: string;
  colour?: string;
  order?: number;
  retired?: boolean;
}

/** A choice as the page edits it. */
export interface OptionRow {
  key: number;
  code: string;
  english: string;
  arabic: string;
  /** `#rrggbb`, or empty for none. */
  colour: string;
  offered: boolean;
  /** Records may hold it: its code stays as it is, and so does the choice. */
  kept: boolean;
  /** Its code still follows the English name. */
  follows: boolean;
}

/** What is wrong with the list: a text key, and what it is about. */
export interface OptionProblem { key: string; about: Record<string, string> }

/** Colours for new choices, one after the other. */
const COLOURS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#64748b'];

const CODE = /^[\p{L}\p{N}_.-]{1,100}$/u;

/** The choices in the order people see them. Pure. */
export function rowsOf(values: readonly OptionValue[], kept: boolean): OptionRow[] {
  const at = (value: OptionValue): number => value.order ?? Number.MAX_SAFE_INTEGER;
  return [...values].sort((a, b) => at(a) - at(b)).map((value, key) => ({
    key, kept, code: value.code, english: value.label_en, arabic: value.label_ar ?? '', colour: value.colour ?? '', offered: !value.retired, follows: false,
  }));
}

/** The rows as the server keeps them: the place in the list is the order, and what is empty is left out. Pure. */
export function valuesOf(rows: readonly OptionRow[]): OptionValue[] {
  return rows.map((row, index) => ({
    code: row.code.trim(),
    label_en: row.english.trim(),
    ...(row.arabic.trim() ? { label_ar: row.arabic.trim() } : {}),
    ...(row.colour ? { colour: row.colour } : {}),
    order: index + 1,
    ...(row.offered ? {} : { retired: true }),
  }));
}

/** The first thing that keeps the rows from being saved, `null` when nothing does. Pure. */
export function problemOf(rows: readonly OptionRow[]): OptionProblem | null {
  const codes = new Set<string>();
  for (const row of rows) {
    if (!row.english.trim()) return { key: 'optionSets.needName', about: {} };
    const code = row.code.trim();
    if (!CODE.test(code)) return { key: 'optionSets.needCode', about: { name: row.english.trim() } };
    if (codes.has(code)) return { key: 'optionSets.sameCode', about: { code } };
    codes.add(code);
  }
  return rows.some(row => row.offered) ? null : { key: 'optionSets.needOne', about: {} };
}

/** A code for a choice called `english` that no other row has. Pure. */
export function codeFor(english: string, others: readonly OptionRow[]): string {
  const base = apiName(english);
  if (!base) return '';
  const taken = new Set(others.map(row => row.code));
  for (let n = 1; ; n++) {
    const code = n === 1 ? base : `${base}_${n}`;
    if (!taken.has(code)) return code;
  }
}

/** The first colour no row has yet; the first of all once each is taken. Pure. */
export function nextColour(rows: readonly OptionRow[]): string {
  const taken = new Set(rows.map(row => row.colour));
  return COLOURS.find(colour => !taken.has(colour)) ?? COLOURS[0];
}

/** `rows` with one of them moved to another place. Pure. */
export function moved(rows: readonly OptionRow[], from: number, to: number): OptionRow[] {
  const next = [...rows];
  const [row] = next.splice(from, 1);
  next.splice(to, 0, row);
  return next;
}
