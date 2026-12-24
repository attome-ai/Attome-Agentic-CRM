import { compareText } from '@attome/base';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { type FieldShape, fieldShape, targetOf } from '@attome/xrm/core/entity/data';
import { isTechnical } from '@attome/xrm/core/entity/list';
import { PERSON } from '@attome/xrm/core/shipped-names';
import type { DashboardParameter, MeasureFn } from '@attome/xrm/dashboard/data';

import type { Binding, BindingOp, Numbers } from './dashboard-doc';

/** A field as a widget uses it; a formula and a sum over related records by what they work out. */
export interface WidgetField {
  name: string;
  label: string;
  is: 'number' | 'date' | 'choice' | 'yes-no' | 'record' | 'text' | 'other';
  /** The record type it leads to. */
  of: string | null;
  /** It holds several choices at once, so it has no one value to group by. */
  several: boolean;
}

const IS: Partial<Record<NonNullable<FieldShape['type']>, WidgetField['is']>> = {
  number: 'number', currency: 'number', rollup: 'number', date: 'date', date_time: 'date', choice: 'choice', bool: 'yes-no', lookup: 'record', text: 'text',
};
/** What every record has beside its own fields. */
const EVERY_RECORD: readonly (readonly [string, WidgetField['is'], string | null])[] = [
  ['created_at', 'date', null], ['modified_at', 'date', null], ['created_by', 'record', PERSON], ['modified_by', 'record', PERSON], ['owner_ref', 'record', PERSON],
];

function widgetField(field: FieldSchema): WidgetField {
  const { type } = fieldShape(field);
  return {
    name: field.name, label: field.display_name || field.name, is: IS[type ?? 'text'] ?? 'other', of: targetOf(field),
    several: (field.options as { multi?: boolean } | null)?.multi === true,
  };
}

/** The fields of a record type by name in the reader's language, and what every record has (`words` says it); none until they are known. */
export function fieldsOf(schema: EntitySchema | null | undefined, words: (name: string) => string, locale: string): WidgetField[] {
  if (!schema) return [];
  const own = new Set(schema.fields.map(({ name }) => name));
  const every = EVERY_RECORD.filter(([name]) => !own.has(name)).map(([name, is, of]): WidgetField => ({ name, label: words(name), is, of, several: false }));
  return [...schema.fields.filter(({ name }) => !isTechnical(name)).map(widgetField), ...every].sort((a, b) => compareText(a.label, b.label, locale));
}

/** Whether amounts can be worked out from it. */
export const isAmount = ({ is, several }: WidgetField): boolean => is === 'number' && !several;
/** Whether records can be put together by it. */
export const isGroup = ({ is, several }: WidgetField): boolean => is !== 'other' && !several;
export const isDay = ({ is }: WidgetField): boolean => is === 'date';

/** The fields a number can be worked out from. */
export function countable(how: MeasureFn, fields: readonly WidgetField[]): WidgetField[] {
  return how === 'count' ? [] : fields.filter(how === 'count_distinct' ? isGroup : isAmount);
}

// ── What narrows a widget ────────────────────────────────────────

/** Something outside a widget that can narrow it: a filter, a click on another widget, or who is looking. */
export interface Narrower {
  source: Binding['source'];
  name: string;
  label: string;
  /** What it holds: what a filter asks for, a value somebody clicked, or a person. */
  holds: DashboardParameter['parameter_type'] | 'click' | 'person';
  /** The record type of what it holds. */
  of: string | null;
  /** The chart that is clicked. */
  teller?: Numbers;
}

/** Whoever looks at the dashboard. */
export const WHOEVER_LOOKS = '@current_user';

/** The record's own id, when what narrows is one of these records itself. */
const ITSELF = 'id';

/**
 * The fields of a record type through which something can narrow it.
 * `clicked` is the field of the chart whose groups are clicked.
 */
export function throughFields({ holds, of }: Pick<Narrower, 'holds' | 'of'>, entity: string | null, fields: readonly WidgetField[], clicked: WidgetField | null = null): WidgetField[] {
  const record = (target: string | null): WidgetField[] => [
    ...(target && target === entity ? [{ name: ITSELF, label: '', is: 'record', of: target, several: false } satisfies WidgetField] : []),
    ...fields.filter(field => field.is === 'record' && !!target && field.of === target),
  ];
  const one = fields.filter(({ several }) => !several);
  switch (holds) {
    case 'date_range': return one.filter(isDay);
    case 'number': return one.filter(isAmount);
    case 'choice': return one.filter(({ is }) => is === 'choice' || is === 'yes-no');
    case 'text': return one.filter(({ is }) => is === 'text');
    case 'person': return record(PERSON);
    case 'entity_lookup': return record(of);
    case 'click': return !clicked ? [] : clicked.is === 'record' ? record(clicked.of) : one.filter(({ is }) => is === clicked.is);
  }
}

/** How a value narrows a field while nobody chose otherwise. */
export function usualOp(holds: Narrower['holds']): BindingOp {
  return holds === 'date_range' ? 'range' : holds === 'text' ? 'contains' : 'eq';
}

/** Whether a click on one of its groups says one value: a stretch of time and a band of amounts do not. */
export function tellsOne(numbers: Numbers | undefined): boolean {
  return !!numbers?.group && !numbers.group.bucket && !numbers.group.bin_width;
}
