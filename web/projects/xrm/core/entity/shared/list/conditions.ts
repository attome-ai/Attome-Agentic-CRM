/**
 * What a list is narrowed by. A condition is a field, a comparison and a
 * value, the way a person sets it; it travels in the page's address, and it
 * becomes the filters `query/execute` is sent. Nothing here decides what a
 * person may see: the server checks every filter against whoever asks.
 */
import { addDays, compareText } from '@attome/base';
import { choiceText, isDayField, pairedFields, type ChoiceOptions, type FieldSchema, type FormulaOptions } from '@attome/xrm';
import type { QueryFilter } from '@attome/xrm/core/query/data';

export type ConditionValue = string | number | boolean | readonly string[] | null;

/** One condition: as a person set it, or (`saved`) a filter kept as it was written elsewhere. */
export interface ListCondition {
  field: string;
  operator?: string;
  value?: ConditionValue;
  /** The upper end of a range. */
  valueTo?: string | number | null;
  saved?: QueryFilter;
}

/** How a field is compared. A `day` has no clock; a `moment` falls on a day of the viewer's. */
export type ConditionKind = 'text' | 'number' | 'day' | 'moment' | 'yes-no' | 'choice' | 'choices' | 'record';

/** The viewer's day, and the instant one of their days starts. */
export interface DayClock {
  today: string;
  startOf(day: string): string;
}

type Described = Pick<FieldSchema, 'name' | 'field_type' | 'options'>;

/** The most conditions one list takes (`view_admin::MAX_VIEW_FILTERS`). */
export const MAX_CONDITIONS = 50;

const EMPTINESS = ['is_null', 'is_not_null'] as const;
/** Days counted from today, with what a saved view keeps so that they keep moving. */
const PERIODS: Readonly<Record<string, { from?: number; to?: number; token: string; op?: string }>> = {
  today: { from: 0, to: 0, token: '@today' },
  this_month: { token: '@this_month' },
  past_7_days: { from: -6, to: 0, token: '@last_n_days(6)' },
  past_month: { from: -29, to: 0, token: '@last_n_days(29)' },
  past_year: { from: -364, to: 0, token: '@last_n_days(364)' },
  next_7_days: { from: 0, to: 6, token: '@next_n_days(6)' },
  next_month: { from: 0, to: 29, token: '@next_n_days(29)' },
  before_today: { to: -1, token: '@today', op: 'lt' },
};
/** People and teams that stand for whoever looks at the list. */
const OWN: Readonly<Record<string, string>> = { me: '@me', my_team: '@my_team', my_unit: '@my_unit' };

const OPERATORS: Readonly<Record<ConditionKind, readonly string[]>> = {
  text: ['contains', 'equals', 'starts_with', 'ends_with', 'neq', ...EMPTINESS],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', ...EMPTINESS],
  day: [...Object.keys(PERIODS), 'on', 'after', 'before', 'between', ...EMPTINESS],
  moment: [...Object.keys(PERIODS), 'on', 'after', 'before', 'between', ...EMPTINESS],
  'yes-no': ['eq'],
  choice: ['eq', 'neq', ...EMPTINESS],
  choices: ['eq', ...EMPTINESS],
  record: ['eq', 'neq', ...EMPTINESS],
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: unknown): value is string => typeof value === 'string' && DAY.test(value);
const filled = (value: unknown): boolean => value !== null && value !== undefined && String(value).trim() !== '';

/** Whether a comparison says it all, without a value. */
export function needsNoValue(operator: string | undefined): boolean {
  return !!operator && (operator in PERIODS || operator in OWN || (EMPTINESS as readonly string[]).includes(operator));
}

export function conditionKind(field: Described): ConditionKind {
  const options = field.options as Partial<ChoiceOptions & FormulaOptions> | null;
  const type = field.field_type === 'formula' || field.field_type === 'rollup' ? options?.result_type ?? 'text' : field.field_type;
  switch (type) {
    case 'number':
    case 'currency': return 'number';
    case 'date': return 'day';
    case 'date_time': return isDayField(field.name) ? 'day' : 'moment';
    case 'bool': return 'yes-no';
    case 'choice': return options?.multi ? 'choices' : 'choice';
    case 'lookup': return 'record';
    default: return 'text';
  }
}

/** The comparisons a field offers, in menu order. */
export function operatorsOf(field: Described): readonly string[] {
  const kind = conditionKind(field);
  const target = (field.options as { target_entity_name?: string } | null)?.target_entity_name;
  return kind === 'record' && target === 'user_account' ? ['eq', 'me', ...OPERATORS.record.slice(1)] : OPERATORS[kind];
}

/**
 * The fields a list can be narrowed by, by name in the reader's language:
 * every one but a file, and an id somebody would have to type. `columns`
 * limits them to those, for a list over several record types, which the
 * server can only filter by its own columns.
 */
export function conditionFields(fields: readonly FieldSchema[], columns: readonly string[] | null, locale?: string): FieldSchema[] {
  const paired = pairedFields(fields);
  return fields
    .filter(field => field.field_type !== 'file' && !paired.has(field.name) && (!columns || columns.includes(field.name)))
    .sort((a, b) => compareText(a.display_name || a.name, b.display_name || b.name, locale));
}

/** A fresh condition on `field`, with nothing chosen yet. */
export function newCondition(field: Described): ListCondition {
  return { field: field.name, operator: operatorsOf(field)[0] };
}

/** The choices of a field, in the reader's words. */
export function choicesOf(field: Described, lang = 'en'): { value: string; label: string }[] {
  const options = field.options as ChoiceOptions | null;
  return (options?.choices ?? []).map(value => ({ value, label: choiceText(value, options?.option_labels, lang) }));
}

/** Whether a condition says enough to narrow the list. */
export function isComplete(condition: ListCondition): boolean {
  if (condition.saved || needsNoValue(condition.operator)) return true;
  if (condition.operator === 'between') return filled(condition.value) && filled(condition.valueTo);
  return Array.isArray(condition.value) ? condition.value.length > 0 : filled(condition.value);
}

/** What a condition is compared as while its field is not described: an address may name one before the fields arrive. */
function guessedKind({ operator = '', value }: ListCondition): ConditionKind {
  if (typeof value === 'boolean') return 'yes-no';
  if (Array.isArray(value)) return 'choice';
  if (operator in PERIODS || ['on', 'after', 'before'].includes(operator) || (operator === 'between' && isDay(value))) return 'day';
  if (operator in OWN || operator === 'eq') return 'record';
  return !operator || OPERATORS.text.includes(operator) ? 'text' : 'number';
}

/** The first and last day a condition on a day covers; an open end is absent. */
function daysOf({ operator = '', value, valueTo }: ListCondition, today: string): { from?: string; to?: string } | null {
  if (operator === 'this_month') {
    const next = addDays(`${today.slice(0, 7)}-28`, 4).slice(0, 7);
    return { from: `${today.slice(0, 7)}-01`, to: addDays(`${next}-01`, -1) };
  }
  if (operator in PERIODS) {
    const { from, to } = PERIODS[operator];
    return { ...(from === undefined ? {} : { from: addDays(today, from) }), ...(to === undefined ? {} : { to: addDays(today, to) }) };
  }
  if (!isDay(value)) return null;
  switch (operator) {
    case 'after': return { from: value };
    case 'before': return { to: value };
    case 'between': return isDay(valueTo) ? { from: value, to: valueTo } : null;
    default: return { from: value, to: value };
  }
}

function dayFilters(condition: ListCondition, kind: 'day' | 'moment', clock: DayClock): QueryFilter[] {
  const { field } = condition;
  const days = daysOf(condition, clock.today);
  if (!days) return [];
  const { from, to } = days;
  if (kind === 'day') {
    if (from && from === to) return [{ field, op: 'eq', value: from }];
    return [...(from ? [{ field, op: 'gte', value: from }] : []), ...(to ? [{ field, op: 'lte', value: to }] : [])];
  }
  // A moment belongs to the day it falls on for the viewer.
  return [
    ...(from ? [{ field, op: 'gte', value: clock.startOf(from) }] : []),
    ...(to ? [{ field, op: 'lt', value: clock.startOf(addDays(to, 1)) }] : []),
  ];
}

/** The filters that say what `condition` says; none for one that is not complete. */
export function filtersOf(condition: ListCondition, field: Described | null | undefined, clock: DayClock): QueryFilter[] {
  if (condition.saved) return [condition.saved];
  if (!isComplete(condition)) return [];
  const { field: name, operator = '', value } = condition;
  if ((EMPTINESS as readonly string[]).includes(operator)) return [{ field: name, op: operator }];
  if (operator in OWN) return [{ field: name, op: 'eq', value: OWN[operator] }];
  const kind = field ? conditionKind(field) : guessedKind(condition);
  const text = String(value ?? '').trim();
  switch (kind) {
    case 'text': return [{ field: name, op: operator === 'equals' ? 'eq' : OPERATORS.text.includes(operator) ? operator : 'contains', value: text }];
    case 'number': {
      const [low, high] = [Number(value), Number(condition.valueTo)];
      if (!Number.isFinite(low)) return [];
      if (operator !== 'between') return [{ field: name, op: operator || 'eq', value: String(low) }];
      return Number.isFinite(high) ? [{ field: name, op: 'gte', value: String(low) }, { field: name, op: 'lte', value: String(high) }] : [];
    }
    case 'day':
    case 'moment': return dayFilters(condition, kind, clock);
    case 'choice':
    case 'choices': {
      const several = Array.isArray(value) ? value.map(String) : [text];
      const one = several.length === 1;
      if (kind === 'choices') return [{ field: name, op: one ? 'contains' : 'contains_any', value: one ? several[0] : several }];
      return operator === 'neq'
        ? several.map(each => ({ field: name, op: 'neq', value: each }))
        : [{ field: name, op: one ? 'eq' : 'in', value: one ? several[0] : several }];
    }
    default: return [{ field: name, op: operator === 'neq' ? 'neq' : 'eq', value: text }];
  }
}

/**
 * The filters a view is saved with. "This month" is saved as such, so the
 * view keeps moving with the calendar; a fixed day is saved as that day.
 */
export function savedFiltersOf(condition: ListCondition, field: Described | null | undefined, clock: DayClock): QueryFilter[] {
  const period = condition.saved ? undefined : PERIODS[condition.operator ?? ''];
  if (period) return [{ field: condition.field, op: period.op ?? 'eq', value: period.token }];
  const kind = field ? conditionKind(field) : null;
  // A view belongs to people in several time zones: its days stay days.
  return filtersOf(condition, field, kind === 'moment' ? { ...clock, startOf: day => day } : clock);
}

/** A saved filter as a person would have set it, or the condition itself when no words of this page say the same. */
export function asSet(condition: ListCondition, field: Described | null | undefined): ListCondition {
  const { saved } = condition;
  if (!saved || !field) return condition;
  const set = (operator: string, value?: ConditionValue): ListCondition =>
    value === undefined ? { field: saved.field, operator } : { field: saved.field, operator, value };
  const { op, value } = saved;
  const kind = conditionKind(field);
  if ((EMPTINESS as readonly string[]).includes(op)) return kind === 'yes-no' ? condition : set(op);
  if (value === undefined || value === null) return condition;
  if (Array.isArray(value)) {
    return (kind === 'choice' && op === 'in') || (kind === 'choices' && op === 'contains_any') ? set('eq', value) : condition;
  }
  const own = Object.keys(OWN).find(key => OWN[key] === value);
  if (own) return op === 'eq' ? set(own) : condition;
  const text = String(value);
  switch (kind) {
    case 'text': {
      const operator = op === 'eq' ? 'equals' : op;
      return OPERATORS.text.includes(operator) ? set(operator, text) : condition;
    }
    case 'number': return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(op) ? set(op, text) : condition;
    case 'day':
    case 'moment': {
      const period = Object.keys(PERIODS).find(key => PERIODS[key].token === text && (PERIODS[key].op ?? 'eq') === op);
      if (period) return set(period);
      if (!isDay(text)) return condition;
      switch (op) {
        case 'eq': return set('on', text);
        case 'gte': return set('after', text);
        case 'gt': return set('after', addDays(text, 1));
        case 'lte': return set('before', text);
        case 'lt': return set('before', addDays(text, -1));
        default: return condition;
      }
    }
    case 'yes-no': return op === 'eq' && (text === 'true' || text === 'false') ? set('eq', text === 'true') : condition;
    case 'choice': return op === 'eq' || op === 'neq' ? set(op, [text]) : condition;
    case 'choices': return op === 'contains' ? set('eq', [text]) : condition;
    case 'record': return op === 'eq' || op === 'neq' ? set(op, text) : condition;
  }
}

/** The conditions a view was saved with (`view_metadata.filters`); anything malformed is left out. */
export function viewConditions(metadata: Record<string, unknown> | null | undefined): ListCondition[] {
  const saved = metadata?.['filters'];
  return Array.isArray(saved) ? saved.flatMap(savedCondition) : [];
}

function savedCondition(entry: unknown): ListCondition[] {
  const { field, op, value } = (entry ?? {}) as Record<string, unknown>;
  if (typeof field !== 'string' || !field.trim() || typeof op !== 'string') return [];
  if (value === undefined || value === null) return [{ field, saved: { field, op } }];
  if (typeof value === 'string' || (Array.isArray(value) && value.every(one => typeof one === 'string'))) return [{ field, saved: { field, op, value } }];
  return typeof value === 'number' || typeof value === 'boolean' ? [{ field, saved: { field, op, value: String(value) } }] : [];
}

/** The conditions of a page's address; `null` when it names none, so the view's own hold. */
export function readConditions(text: string | null): ListCondition[] | null {
  if (text === null) return null;
  try {
    const entries: unknown = JSON.parse(text);
    if (!Array.isArray(entries)) return null;
    return entries.flatMap(entry => {
      const { field, op, operator, value, valueTo } = (entry ?? {}) as Record<string, unknown>;
      if (typeof op === 'string') return savedCondition(entry);
      if (typeof field !== 'string' || !field.trim()) return [];
      if (operator !== undefined && typeof operator !== 'string') return [];
      if (!isValue(value) || !(valueTo === undefined || valueTo === null || typeof valueTo === 'string' || typeof valueTo === 'number')) return [];
      return [{
        field,
        ...(operator === undefined ? {} : { operator }),
        ...(value === undefined ? {} : { value }),
        ...(valueTo === undefined ? {} : { valueTo }),
      }];
    });
  } catch {
    return null;
  }
}

function isValue(value: unknown): value is ConditionValue | undefined {
  return value === undefined || value === null || ['string', 'number', 'boolean'].includes(typeof value)
    || (Array.isArray(value) && value.every(one => typeof one === 'string'));
}

/** Conditions as the `filters` of an address. */
export function writeConditions(conditions: readonly ListCondition[]): string {
  return JSON.stringify(conditions.map(({ saved, ...condition }) => saved ?? condition));
}
