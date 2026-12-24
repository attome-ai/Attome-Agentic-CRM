import { convertToParamMap } from '@angular/router';
import { describe, expect, it } from 'vitest';
import type { EntityRecord } from '@attome/xrm';
import type { DashboardParameter } from '@attome/xrm/dashboard/data';
import { addressOf, daysText, isHalf, narrowedField, parametersOf, startingValue, valuesAt } from './filter-values';

const filter = (name: string, parameter_type = 'text', default_value: string | null = null): DashboardParameter =>
  ({ id: name, name, name_ar: null, page_id: null, parameter_type, default_value, lookup_entity: null }) as DashboardParameter;
const march = filter('closed', 'date_range', '{"start":"2026-03-01","end":"2026-03-31"}');
const stage = filter('stage', 'choice', 'open');
const owner = filter('owner');

describe('what the filters of a dashboard hold', () => {
  // regression: a filter's default was not shown, although the numbers followed it.
  it('begins with the defaults, and follows the address', () => {
    expect(valuesAt([march, stage, owner], null)).toEqual({ closed: '2026-03-01..2026-03-31', stage: 'open', owner: '' });
    expect(valuesAt([march, stage, owner], convertToParamMap({ stage: 'won', closed: '' }))).toEqual({ closed: '', stage: 'won', owner: '' });
    expect(startingValue(filter('closed', 'date_range', 'not json'))).toBe('');
  });

  it('puts into the address only what differs from the defaults', () => {
    expect(addressOf([march, stage, owner], { closed: '2026-04-01..2026-04-30', stage: 'open', owner: '' })).toEqual({ closed: '2026-04-01..2026-04-30', stage: null, owner: null });
  });

  // negative: a filter named like a part of the page's own address never changes which dashboard is open.
  it('keeps the names of the page itself out of the address', () => {
    const id = filter('id');
    expect(addressOf([id], { id: 'x' })).toEqual({});
    expect(valuesAt([id], convertToParamMap({ id: 'd1' }))).toEqual({ id: '' });
  });

  it('keeps two days in order: the one that was not touched moves', () => {
    expect(daysText({ from: '2026-04-10', to: '2026-04-01' }, 'from')).toBe('2026-04-10..2026-04-10');
    expect(daysText({ from: '2026-04-10', to: '2026-04-01' }, 'to')).toBe('2026-04-01..2026-04-01');
    expect(daysText({ from: '', to: '' })).toBe('');
  });

  it('asks nothing yet while only one of two days is known', () => {
    expect([isHalf(march, '2026-04-01..'), isHalf(march, '2026-04-01..2026-04-30'), isHalf(march, ''), isHalf(owner, 'x..')]).toEqual([true, false, false, false]);
    expect(parametersOf([march], { closed: '2026-04-01..' })).toEqual({});
  });

  // regression: a filter with a default could not be emptied, for the server took the default again.
  it('tells the server that a default was taken away, and says nothing of other empty ones', () => {
    expect(parametersOf([march, stage, owner], { closed: '2026-04-01..2026-04-30', stage: '', owner: '' }))
      .toEqual({ closed: { start: '2026-04-01', end: '2026-04-30' }, stage: '' });
  });

  it('finds the field a filter narrows in the widgets that are tied to it', () => {
    const widget = (config: object) => ({ data: { config: JSON.stringify(config) } }) as unknown as EntityRecord;
    const widgets = [
      widget({ content: 'Hello' }),
      widget({ data: { source: 'deal', bindings: [{ source: 'variable', name: 'stage', field: 'other' }, { source: 'parameter', name: 'stage', field: 'status', op: 'eq' }] } }),
    ];

    expect(narrowedField('stage', widgets)).toEqual({ entity: 'deal', field: 'status' });
    expect(narrowedField('owner', widgets)).toBeNull();
  });
});
