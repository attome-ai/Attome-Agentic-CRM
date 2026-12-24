import type { FieldSchema } from '@attome/xrm';

/** What an exported file starts with: which record a row is, and the version it had then. */
export const RECORD_ID = 'id';
export const RECORD_VERSION = 'row_version';

const NO_CELL: readonly string[] = ['file', 'image', 'formula', 'rollup'];
const TELLS: readonly string[] = ['text', 'number', 'date', 'choice', 'lookup'];

type Field = Pick<FieldSchema, 'field_type' | 'is_read_only'>;

/** Whether a cell of a file can fill the field. */
export function takesCells(field: Field): boolean { return !field.is_read_only && !NO_CELL.includes(field.field_type); }

/** Whether its value can say which record a row is. */
export function tellsRecords(field: Field): boolean { return TELLS.includes(field.field_type); }

/** One line of a CSV file. */
export function csvLine(cells: readonly string[]): string {
  return cells.map(cell => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(',');
}
