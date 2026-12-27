import { dayOf, isDayField } from '@attome/xrm';
import type { ChoiceOptions, EntitySchema, FieldSchema } from '@attome/xrm';
import { fieldShape, targetOf } from '@attome/xrm/core/entity/data';
import type { FieldShape, LineColumn, LineRules } from '@attome/xrm/core/entity/data';

import type { LineList } from './line-rows';

/** What a column's values are typed in; `none` for one that only shows. */
export type LineBox = 'item' | 'record' | 'number' | 'choice' | 'day' | 'yes' | 'text' | 'none';

export interface LineTableColumn {
  /** The field; of a column that a record and words share, the record's. */
  readonly name: string;
  readonly field: FieldSchema;
  readonly shape: FieldShape;
  readonly label: string;
  readonly box: LineBox;
  /** The words' field, of a column they share with a record. */
  readonly words: string | null;
  /** The record type it links to. */
  readonly target: string | null;
  readonly numeric: boolean;
  readonly money: boolean;
  readonly required: boolean;
  readonly own: LineColumn;
}

const NUMBERS = ['number', 'currency', 'rollup', 'formula'];

function boxOf(field: FieldSchema, target: string | null): LineBox {
  switch (field.field_type) {
    case 'lookup': return target ? 'record' : 'none';
    case 'number': case 'currency': return 'number';
    case 'choice': return (field.options as ChoiceOptions | null)?.multi ? 'none' : 'choice';
    case 'date': return 'day';
    case 'bool': return 'yes';
    case 'text': return 'text';
    // Anything else is changed on the line's own page.
    default: return 'none';
  }
}

/**
 * The columns of a table of lines, in the order its list names them. A field
 * the reader's schema lacks (its pack is not here, or they may not read it)
 * is left out, and so is the link back to the document. `say` reads a catalog key.
 */
export function columnsOf(list: LineList, schema: EntitySchema, rules: LineRules | null, say: (key: string) => string): LineTableColumn[] {
  const field = (name: string) => list.fields.includes(name) ? schema.fields.find(one => one.name === name) : undefined;
  const shared = rules?.item && field(rules.item.record) && field(rules.item.words) ? rules.item : null;
  return list.fields.filter(name => name !== list.via && name !== shared?.words).flatMap(name => {
    const found = field(name);
    if (!found) return [];
    const own = rules?.columns?.[name] ?? {};
    const shape = fieldShape(found);
    const target = targetOf(found);
    const fixed = !!found.is_read_only || !!rules?.workedOut.includes(name);
    return [{
      name, field: found, shape, target, own,
      label: own.label ? say(own.label) : found.display_name,
      box: fixed ? 'none' as const : name === shared?.record ? 'item' as const : boxOf(found, target),
      words: name === shared?.record ? shared.words : null,
      // A choice shown as a number ("15%") lines up with the numbers beside it.
      numeric: NUMBERS.includes(found.field_type) && shape.type !== 'text' && shape.type !== 'date',
      money: own.money ?? shape.type === 'currency',
      required: found.is_required,
    }];
  });
}

/** What a stored value is in a day's box. */
export function dayIn(value: unknown): string {
  return typeof value === 'string' ? dayOf(value) ?? '' : '';
}

/** Whether the table can show a field as a day, though it holds a moment. */
export function holdsDay(field: FieldSchema): boolean {
  return field.field_type === 'date' || (field.field_type === 'date_time' && isDayField(field.name));
}
