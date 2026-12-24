import { isTechnical } from '@attome/xrm/core/entity/list';
import type { QueryColumnDef } from '@attome/xrm/core/query/data';
import type { ColumnField } from '../../../editor/add-column.component';

/** A column on the page; `key` stays its own when columns move. */
export interface ColumnDraft extends QueryColumnDef { key: number }

/** A field of a linked record: the server reads it itself, so no SQL names it and nothing sorts by it. */
export function isLinked({ name }: Pick<QueryColumnDef, 'name'>): boolean {
  return name.includes('.');
}

/** A new column for a field. A list shows the field's own label over it, so only a linked one is given its words. */
export function columnFor({ name, label, shape }: ColumnField): QueryColumnDef {
  const linked = isLinked({ name });
  return {
    name, display_name: linked ? label : name.replaceAll('_', ' '), data_type: shape.type ?? 'text',
    is_visible: true, is_sortable: !linked, is_searchable: false, is_clickable: false, route_template: '',
  };
}

/** The columns once the SQL has changed: known ones stay as they are, new ones come last, and what it no longer returns goes. */
export function matchColumns(columns: readonly QueryColumnDef[], returned: readonly { name: string; data_type: string }[]): QueryColumnDef[] {
  const names = new Set(returned.map(one => one.name));
  const known = new Set(columns.map(column => column.name));
  return [
    ...columns.filter(column => names.has(column.name) || isLinked(column)),
    ...returned.filter(({ name }) => !known.has(name) && !isTechnical(name)).map(({ name, data_type }) => ({
      name, display_name: name.replaceAll('_', ' '), data_type,
      is_visible: true, is_sortable: false, is_searchable: false, is_clickable: false, route_template: '',
    })),
  ];
}

/** `all` with the one at `from` moved to `to`. */
export function moved<T>(all: readonly T[], from: number, to: number): T[] {
  const next = [...all];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** What a view reads with when its record type has no list yet. */
export function plainSelect(table: string, name?: string | null): string {
  return `SELECT id, created_at${name ? `, "${name}"` : ''} FROM "${table}" WHERE is_active IS NOT FALSE`;
}
