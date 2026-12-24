import { describe, expect, it } from 'vitest';
import { testChoice, testField } from '../../../../testing/list';
import { aliasesOf, buildSpec, emptyState, stateFromFilter, stateFromSpec } from './query-builder.model';

const fields = [testField('name'), testChoice('stage', ['open', 'won']), testField('closed_on', 'date'), testField('score', 'number'), testField('amount', 'currency')];
const fieldOf = (name: string) => fields.find(field => field.name === name);
const clock = { today: '2026-12-23', startOf: (day: string) => `${day}T00:00:00Z` };

describe('query builder model (A14-T3)', () => {
  it('groups by month with a total, and leaves out what is not filled in', () => {
    const spec = buildSpec({
      ...emptyState('opportunity'),
      conditions: [{ field: 'stage', operator: 'in', value: ['won', 'open'] }, { field: 'closed_on', operator: 'is_null' }, { field: 'name', operator: 'contains', value: '' }],
      groups: [{ field: 'closed_on', bucket: 'month' }, { field: '', bucket: '' }],
      aggregates: [{ func: 'sum', field: 'amount' }, { func: 'avg', field: '' }],
      select: ['name'],
    }, fieldOf, clock);
    expect(spec).toEqual({
      entity: 'opportunity',
      where: { kind: 'and', all: [
        { kind: 'compare', field: 'stage', op: 'in', value: ['won', 'open'] },
        { kind: 'compare', field: 'closed_on', op: 'is_null' },
      ] },
      group_by: [{ field: 'closed_on', bucket: 'month' }],
      aggregates: [{ func: 'sum', field: 'amount', alias: 'sum_amount' }],
    });
  });

  it('lists columns, also those of a linked record, in an order', () => {
    expect(buildSpec({ ...emptyState('account'), select: ['name', 'owner_ref.name'], sortField: 'name' }, fieldOf, clock)).toEqual({
      entity: 'account', select: ['name', 'owner_ref.name'], page_size: 50, sort: [{ field: 'name', desc: false }],
    });
  });

  it('gives equal figures names of their own and keeps the ones they were saved with', () => {
    expect(aliasesOf([{ func: 'sum', field: 'amount' }, { func: 'sum', field: 'amount' }, { func: 'count', field: '' }, { func: 'max', field: 'amount', alias: 'top' }]))
      .toEqual(['sum_amount', 'sum_amount_2', 'count', 'top']);
  });

  it('turns a parsed sentence into conditions, and keeps the part it has no words for', () => {
    const rows = stateFromFilter({ entity: 'lead', where: { kind: 'compare', field: 'score', op: 'gte', value: 50 } });
    expect(rows.conditions).toMatchObject([{ field: 'score' }]);
    // The server reads a number from its digits.
    expect(buildSpec(rows, fieldOf, clock)['where']).toEqual({ kind: 'compare', field: 'score', op: 'gte', value: '50' });

    const either = { kind: 'or', any: [{ kind: 'compare', field: 'a', op: 'eq', value: 1 }] };
    const mixed = stateFromFilter({ entity: 'lead', where: { kind: 'and', all: [{ kind: 'compare', field: 'stage', op: 'eq', value: 'won' }, either] } });
    expect(mixed.conditions).toHaveLength(1);
    expect(mixed.extraWhere).toEqual(either);
    expect(buildSpec(mixed, fieldOf, clock)['where']).toEqual({ kind: 'and', all: [{ kind: 'compare', field: 'stage', op: 'eq', value: 'won' }, either] });
  });

  it('opens what it saved, and refuses a query that says more than the page shows', () => {
    const spec = {
      entity: 'opportunity', where: { kind: 'compare', field: 'stage', op: 'eq', value: 'won' },
      group_by: [{ field: 'closed_on', bucket: 'month' }], aggregates: [{ func: 'sum', field: 'amount', alias: 'total' }], sort: [{ field: 'total', desc: true }],
    };
    const state = stateFromSpec({ ...spec, params: {}, totals: null, having: null })!;
    expect(buildSpec(state, fieldOf, clock)).toEqual(spec);
    expect(stateFromSpec({ ...spec, having: { kind: 'compare', field: 'total', op: 'gt', value: 5 } })).toBeNull();
    expect(stateFromSpec({ ...spec, sort: [{ field: 'total' }, { field: 'closed_on' }] })).toBeNull();
  });
});
