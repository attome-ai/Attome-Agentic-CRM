import { describe, expect, it } from 'vitest';
import type { FieldSchema } from '@attome/xrm';
import {
  DayClock, ListCondition, MAX_CONDITIONS, asSet, choicesOf, conditionFields, conditionKind, filtersOf, isComplete, newCondition, operatorsOf,
  readConditions, savedFiltersOf, viewConditions, writeConditions,
} from './conditions';

const field = (name: string, field_type: FieldSchema['field_type'], options: unknown = null): FieldSchema => ({
  id: `f-${name}`, entity_id: 'e', name, display_name: name.toUpperCase(), field_type, options: options as FieldSchema['options'],
  sort_order: 0, is_required: false,
});
const TITLE = field('title', 'text');
const AMOUNT = field('amount', 'currency');
const DUE = field('due_date', 'date');
const SEEN = field('last_seen_at', 'date_time');
const DONE = field('done', 'bool');
const STAGE = field('stage', 'choice', { choices: ['open', 'closed_won'], multi: false, option_labels: { open: { en: 'Open' } } });
const TAGS = field('tags', 'choice', { choices: ['a', 'b'], multi: true });
const OWNER = field('owner_ref', 'lookup', { target_entity_name: 'user_account' });
const ACCOUNT = field('account_ref', 'lookup', { target_entity_name: 'account' });
/** A viewer three hours ahead of UTC. */
const CLOCK: DayClock = { today: '2026-12-23', startOf: day => new Date(`${day}T00:00:00+03:00`).toISOString() };

describe('the conditions of a list', () => {
  it('takes as many as the server does', () => expect(MAX_CONDITIONS).toBe(50));

  it('offers every field but a file and an id to type, by name, and only the returned columns of a mixed list', () => {
    const fields = [TITLE, field('contract', 'file'), AMOUNT, field('entity_name', 'text'), field('record_id', 'text', { polymorphic: { pair: 'entity_name', any: true } })];
    expect(conditionFields(fields, null).map(each => each.name)).toEqual(['amount', 'title']);
    expect(conditionFields(fields, ['title']).map(each => each.name)).toEqual(['title']);
  });

  it('compares each kind of field in its own way', () => {
    expect([TITLE, AMOUNT, DUE, SEEN, DONE, STAGE, TAGS, OWNER].map(conditionKind))
      .toEqual(['text', 'number', 'day', 'moment', 'yes-no', 'choice', 'choices', 'record']);
    expect(conditionKind(field('total', 'formula', { result_type: 'number' }))).toBe('number');
    expect(operatorsOf(TITLE)[0]).toBe('contains');
    expect(operatorsOf(OWNER)).toContain('me');
    expect(operatorsOf(ACCOUNT)).not.toContain('me');
    expect(newCondition(DUE)).toEqual({ field: 'due_date', operator: 'today' });
    expect(choicesOf(STAGE).map(choice => choice.value)).toEqual(['open', 'closed_won']);
  });

  it('counts only what is filled in', () => {
    expect(isComplete({ field: 'title', operator: 'contains', value: ' ' })).toBe(false);
    expect(isComplete({ field: 'title', operator: 'is_null' })).toBe(true);
    expect(isComplete({ field: 'amount', operator: 'between', value: '1' })).toBe(false);
    expect(isComplete({ field: 'stage', operator: 'eq', value: [] })).toBe(false);
    expect(isComplete({ field: 'done', operator: 'eq', value: false })).toBe(true);
    expect(filtersOf({ field: 'title', operator: 'contains', value: '' }, TITLE, CLOCK)).toEqual([]);
  });

  it('says a condition the way the server takes it', () => {
    const says = (condition: Omit<ListCondition, 'field'>, of: FieldSchema) => filtersOf({ field: of.name, ...condition }, of, CLOCK);
    expect(says({ operator: 'equals', value: ' Acme ' }, TITLE)).toEqual([{ field: 'title', op: 'eq', value: 'Acme' }]);
    expect(says({ operator: 'between', value: '10', valueTo: '20' }, AMOUNT))
      .toEqual([{ field: 'amount', op: 'gte', value: '10' }, { field: 'amount', op: 'lte', value: '20' }]);
    expect(says({ operator: 'gt', value: 'ten' }, AMOUNT)).toEqual([]);
    expect(says({ operator: 'eq', value: ['open', 'closed_won'] }, STAGE)).toEqual([{ field: 'stage', op: 'in', value: ['open', 'closed_won'] }]);
    expect(says({ operator: 'eq', value: ['open'] }, STAGE)).toEqual([{ field: 'stage', op: 'eq', value: 'open' }]);
    expect(says({ operator: 'neq', value: ['open', 'closed_won'] }, STAGE))
      .toEqual([{ field: 'stage', op: 'neq', value: 'open' }, { field: 'stage', op: 'neq', value: 'closed_won' }]);
    expect(says({ operator: 'eq', value: ['a', 'b'] }, TAGS)).toEqual([{ field: 'tags', op: 'contains_any', value: ['a', 'b'] }]);
    expect(says({ operator: 'me' }, OWNER)).toEqual([{ field: 'owner_ref', op: 'eq', value: '@me' }]);
    expect(says({ operator: 'is_null' }, OWNER)).toEqual([{ field: 'owner_ref', op: 'is_null' }]);
    expect(says({ value: false }, DONE)).toEqual([{ field: 'done', op: 'eq', value: 'false' }]);
  });

  // regression: a moment was compared with UTC days, so "today" missed the first hours of a viewer's day.
  it('counts days on the viewer\'s own calendar', () => {
    expect(filtersOf({ field: 'due_date', operator: 'past_7_days' }, DUE, CLOCK))
      .toEqual([{ field: 'due_date', op: 'gte', value: '2026-12-17' }, { field: 'due_date', op: 'lte', value: '2026-12-23' }]);
    expect(filtersOf({ field: 'due_date', operator: 'today' }, DUE, CLOCK)).toEqual([{ field: 'due_date', op: 'eq', value: '2026-12-23' }]);
    expect(filtersOf({ field: 'due_date', operator: 'this_month' }, DUE, CLOCK))
      .toEqual([{ field: 'due_date', op: 'gte', value: '2026-12-01' }, { field: 'due_date', op: 'lte', value: '2026-12-31' }]);
    expect(filtersOf({ field: 'due_date', operator: 'before_today' }, DUE, CLOCK)).toEqual([{ field: 'due_date', op: 'lte', value: '2026-12-22' }]);
    expect(filtersOf({ field: 'last_seen_at', operator: 'on', value: '2026-12-23' }, SEEN, CLOCK)).toEqual([
      { field: 'last_seen_at', op: 'gte', value: '2026-12-22T21:00:00.000Z' },
      { field: 'last_seen_at', op: 'lt', value: '2026-12-23T21:00:00.000Z' },
    ]);
  });

  it('keeps a view moving with the calendar, and reads what it kept in the same words', () => {
    const saved = savedFiltersOf({ field: 'due_date', operator: 'next_7_days' }, DUE, CLOCK);
    expect(saved).toEqual([{ field: 'due_date', op: 'eq', value: '@next_n_days(6)' }]);
    expect(asSet({ field: 'due_date', saved: saved[0] }, DUE)).toEqual({ field: 'due_date', operator: 'next_7_days' });
    expect(savedFiltersOf({ field: 'due_date', operator: 'on', value: '2026-12-01' }, DUE, CLOCK)).toEqual([{ field: 'due_date', op: 'eq', value: '2026-12-01' }]);
    const back = (op: string, value: string | string[] | undefined, of: FieldSchema) => asSet({ field: of.name, saved: { field: of.name, op, value } }, of);
    expect(back('eq', '@me', OWNER)).toEqual({ field: 'owner_ref', operator: 'me' });
    expect(back('gt', '2026-12-01', DUE)).toEqual({ field: 'due_date', operator: 'after', value: '2026-12-02' });
    expect(back('in', ['open'], STAGE)).toEqual({ field: 'stage', operator: 'eq', value: ['open'] });
    expect(back('eq', 'true', DONE)).toEqual({ field: 'done', operator: 'eq', value: true });
    // Nothing on this page says "under": it stays as it was written.
    expect(back('under', 'a1', ACCOUNT).saved).toEqual({ field: 'account_ref', op: 'under', value: 'a1' });
  });

  it('travels in an address, and forgives a broken one', () => {
    const conditions: ListCondition[] = [
      { field: 'title', operator: 'contains', value: 'acme' },
      { field: 'owner_ref', saved: { field: 'owner_ref', op: 'eq', value: '@me' } },
    ];
    expect(readConditions(writeConditions(conditions))).toEqual(conditions);
    expect(readConditions(null)).toBeNull();
    expect(readConditions('{"field"')).toBeNull();
    expect(readConditions('[{"operator":"eq"},{"field":"title","operator":"contains","value":{"a":1}},7]')).toEqual([]);
    expect(viewConditions({ filters: [{ field: 'amount', op: 'gt', value: 5 }, { op: 'eq' }, null] }))
      .toEqual([{ field: 'amount', saved: { field: 'amount', op: 'gt', value: '5' } }]);
    expect(viewConditions(null)).toEqual([]);
  });
});
