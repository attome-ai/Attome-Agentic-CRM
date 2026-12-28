import type { LangService } from '@attome/base';
import { EntityRecord, EntitySchema, LookupMeta, choiceText } from '@attome/xrm';
import { FieldShape, fieldShape, holdsAmount, holdsState, targetOf } from '@attome/xrm/core/entity/data';
import type { ChoicePillStyle } from '@attome/xrm/core/generic/components';
import type { QueryColumnDef } from '@attome/xrm/core/query/data';
import { PERSON } from '@attome/xrm/core/shipped-names';

/** How a cell is drawn. */
export type CellFace = 'state' | 'choice' | 'person' | 'record' | 'picture' | 'icon' | 'colour' | 'words';

/** One column of a list. */
export interface ListColumn {
  name: string;
  label: string;
  face: CellFace;
  shape: FieldShape;
  sortable: boolean;
  /** Numbers and amounts stand under one another at the end of the cell. */
  figure: boolean;
  /** Whether the view shows it; the others can be picked. */
  shown: boolean;
  /** The address the view gives its cells; most have none. */
  route: string | null;
  styles: Readonly<Record<string, ChoicePillStyle>>;
}

/** The columns every record has, which no record type describes. */
const EVERY_RECORD: ReadonlySet<string> = new Set([
  'created_at', 'updated_at', 'modified_at', 'created_by', 'modified_by', 'owner_ref', 'row_version', 'is_active',
]);
/** Nobody reads these; a list leaves them out unless a view shows them. */
const TECHNICAL = /^(?:id|row_version|entity_id|__\w+)$/;
const ARABIC = /[\u0600-\u06ff]/;
/** The query names a type only when somebody declared it; until then a column is `text`. */
const UNDECLARED: ReadonlySet<string> = new Set(['', 'text', 'formula', 'rollup']);

/**
 * The columns a query returned, as a list draws them. A column that only says
 * which currency the amounts beside it are in steps back: they say it
 * themselves. Pure.
 */
export function listColumns(returned: readonly QueryColumnDef[], schema: EntitySchema | null, lang: LangService): ListColumn[] {
  const fields = new Map((schema?.fields ?? []).map(field => [field.name, field]));
  const columns = returned.map(column => {
    const { name, data_type } = column;
    const field = fields.get(name);
    const known = field ? fieldShape(field) : { name };
    const target = column.lookup_target_entity ?? targetOf(field ?? { name, field_type: 'lookup', options: null });
    const type = UNDECLARED.has(data_type) ? known.type ?? (target ? 'lookup' : data_type) : data_type;
    const shape: FieldShape = { ...known, type, target };
    return {
      name,
      label: heading(column, field?.display_name, lang),
      face: face(shape),
      shape,
      sortable: column.is_sortable,
      figure: type === 'currency' || type === 'number',
      shown: column.is_visible,
      route: column.is_clickable && column.route_template ? column.route_template : null,
      styles: (column.choice_styles ?? {}) as Record<string, ChoicePillStyle>,
    };
  });
  const amounts = columns.filter(({ shape }) => shape.type === 'currency' || (shape.type === 'number' && holdsAmount(shape))).map(({ name }) => name);
  const said = new Set(amounts.length ? ['currency', ...amounts.map(name => `${name}_currency`)] : []);
  return columns.map(column => (said.has(column.name) ? { ...column, shown: false } : column));
}

/** Whether a column's heading is only its name in words, so a list shows the field's own label. */
export function isMadeHeading({ name, display_name }: Pick<QueryColumnDef, 'name' | 'display_name'>): boolean {
  return !display_name || display_name === name || display_name === name.replaceAll('_', ' ');
}

/** Whether a column is worth offering in the list of columns. */
export function isTechnical(name: string): boolean {
  return TECHNICAL.test(name);
}

function face({ name, type, target }: FieldShape): CellFace {
  switch (type) {
    case 'icon': return 'icon';
    case 'color': return 'colour';
    case 'image': return 'picture';
    case 'choice': return holdsState({ name }) ? 'state' : 'choice';
    case 'text': return holdsState({ name }) ? 'state' : 'words';
    default: return target === PERSON ? 'person' : target ? 'record' : 'words';
  }
}

/**
 * A heading somebody wrote stays. One made from the column's own name gives
 * way to the field's label, in the reader's language; so does an English one
 * when the reader's language is Arabic and the field has an Arabic label.
 */
function heading({ name, display_name }: QueryColumnDef, label: string | undefined, lang: LangService): string {
  const made = isMadeHeading({ name, display_name });
  const foreign = lang.current() === 'ar' && !ARABIC.test(display_name) && ARABIC.test(label ?? '');
  if (!made && !foreign) return display_name;
  if (label) return label;
  return EVERY_RECORD.has(name) ? lang.translate(`recordList.columns.${name}`) : choiceText(name, null, 'en');
}

/** One returned row as a record: what the server says about its links stands beside its values. */
export function listRecord(row: Readonly<Record<string, unknown>>): EntityRecord {
  const { __lookups, ...data } = row as Record<string, unknown> & { __lookups?: Record<string, LookupMeta> };
  return {
    id: String(data['id'] ?? ''),
    entity_id: '',
    data,
    lookups: __lookups,
    created_at: String(data['created_at'] ?? ''),
    updated_at: String(data['updated_at'] ?? data['created_at'] ?? ''),
    row_version: Number(data['row_version']) || 0,
  };
}

/** Fields that hold a day by which something should have happened. */
const DEADLINE = /^(?:due|close|closing|deadline|expires?|expiry|valid_until|follow_up|next_step|required|expected_(?:close|delivery|completion))(?:_(?:date|on|at|by))?$/;
/** States after which nothing is expected any more. */
const OVER = /^(?:closed|done|complete|finish|paid|cancel|won|lost|resolved|void|convert|reject|expire|accept|declin|archiv|fulfil|deliver|terminat|inactive|written_off)/;

/** Whether a record is late by what this column says. Only a record that shows its state can be. Pure. */
export function isLate({ data }: Pick<EntityRecord, 'data'>, { name, shape }: Pick<ListColumn, 'name' | 'shape'>, today: string): boolean {
  if (shape.type !== 'date' && shape.type !== 'date_time') return false;
  if (!DEADLINE.test(name) || !data[name] || String(data[name]).slice(0, 10) >= today) return false;
  const state = ['status', 'stage', 'state', 'lifecycle_status'].map(each => data[each]).find(value => !!value);
  return !!state && !OVER.test(String(state).toLowerCase());
}

/** Whether a record is out of use: it can be brought back, or deleted for good. */
export function isInactive({ data }: Pick<EntityRecord, 'data'>): boolean {
  const value = data['is_active'];
  return value === false || ['false', 'f', '0'].includes(String(value ?? '').toLowerCase());
}
