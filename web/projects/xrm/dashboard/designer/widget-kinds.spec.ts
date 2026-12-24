import { describe, expect, it } from 'vitest';

import { type Numbers, newWidget } from './dashboard-doc';
import { GROUPS, KINDS, type WidgetKind, comparedFields, drawnAs, firstNumbers, kindOf, lacking, levelsFrom, pairs, sayable } from './widget-kinds';

const DEALS: Numbers = {
  source: 'deal', measures: [{ aggregation: 'sum', field: 'amount' }], group: { field: 'close_date', bucket: 'month' }, series: 'stage',
  filters: [{ field: 'stage', op: 'eq', value: 'won' }],
};
const kind = (type: string): WidgetKind => {
  const found = kindOf(type);
  if (!found) throw new Error(`no kind for ${type}`);
  return found;
};

describe('the kinds of widgets (T2-T3)', () => {
  it('offers each look once, with a picture', () => {
    const types = KINDS.flatMap(one => [one.type, ...(one.same ?? [])]);
    expect(new Set(types).size).toBe(types.length);
    expect(KINDS.filter(one => !one.picture)).toEqual([]);
    expect(KINDS.map(one => GROUPS.indexOf(one.group))).toEqual([...KINDS.map(one => GROUPS.indexOf(one.group))].sort((a, b) => a - b));
    expect(kindOf('column_chart')?.type).toBe('bar_chart');
    expect(kindOf('ticket_queue')?.type).toBe('table');
    // negative: a type nothing draws is not taken for another one.
    expect(kindOf('gauge')).toBeNull();
  });

  it('keeps what another kind of chart can say too', () => {
    expect(drawnAs(kind('area_chart'), DEALS)).toEqual(DEALS);
    expect(drawnAs(kind('bar_chart'), DEALS)).toEqual({ source: 'deal', measures: DEALS.measures, group: DEALS.group, filters: DEALS.filters });
    expect(drawnAs(kind('metric'), DEALS)).toEqual({ source: 'deal', measures: DEALS.measures, filters: DEALS.filters });
    expect(drawnAs(kind('calendar_heatmap'), DEALS).group).toEqual({ field: 'close_date', bucket: 'day' });
    expect(drawnAs(kind('calendar_heatmap'), { ...DEALS, group: { field: 'stage' } }).group).toBeUndefined();
    expect(drawnAs(kind('histogram'), DEALS).group).toBeUndefined();
  });

  it('gives each kind as many numbers as it draws', () => {
    expect(drawnAs(kind('scatter_plot'), DEALS).measures).toEqual([{ aggregation: 'sum', field: 'amount' }, { aggregation: 'count' }]);
    const box = drawnAs(kind('box_plot'), DEALS);
    expect(box.measures.map(({ aggregation, field }) => `${aggregation} ${field}`)).toEqual(['min amount', 'q1 amount', 'median amount', 'q3 amount', 'max amount']);
    // Back again: the five belong together, so one sum takes their place.
    expect(drawnAs(kind('line_chart'), box).measures).toEqual([{ aggregation: 'sum', field: 'amount' }]);
    expect(drawnAs(kind('box_plot'), { ...DEALS, measures: [{ aggregation: 'count' }] }).measures).toEqual([]);
  });

  it('begins with a count of the records and asks for what else a chart needs', () => {
    expect(firstNumbers(kind('metric'))).toEqual([{ aggregation: 'count' }]);
    expect(firstNumbers(kind('bubble_chart'))).toEqual([{ aggregation: 'count' }, { aggregation: 'sum' }, { aggregation: 'sum' }]);
    expect(firstNumbers(kind('box_plot'))).toEqual([]);
    expect(drawnAs(kind('scatter_plot'), { ...DEALS, measures: [{ aggregation: 'count' }] }).measures).toEqual([{ aggregation: 'count' }, { aggregation: 'sum' }]);
  });

  it('says what is still missing before a widget can show anything', () => {
    const data = (numbers: Partial<Numbers>, type = 'bar_chart') => lacking(newWidget(kind(type), { config: { data: { source: 'deal', measures: [{ aggregation: 'count' }], ...numbers } } }).props);
    expect(lacking(newWidget(kind('bar_chart')).props)).toBe('type');
    expect(data({ measures: [{ aggregation: 'sum' }] })).toBe('number');
    expect(data({})).toBe('group');
    expect(data({}, 'calendar_heatmap')).toBe('time');
    expect(data({ group: { field: 'stage' } }, 'heatmap')).toBe('split');
    expect(data({ group: { field: 'stage' } })).toBeNull();
    expect(data({}, 'metric')).toBeNull();
    expect(lacking(newWidget(kind('table')).props)).toBe('list');
    expect(lacking(newWidget(kind('timeline'), { view: 'v1' }).props)).toBe('dates');
    expect(lacking(newWidget(kind('rich_text')).props)).toBe('text');
    expect(lacking(newWidget(kind('divider')).props)).toBeNull();
    expect(lacking({ ...newWidget(kind('table')).props, kind: 'gauge' })).toBe('kind');
  });

  // regression: a setting that no longer suits a chart was kept, and the server refused the whole widget.
  it('drops what a chart can no longer say', () => {
    const look = { sort: 'value_desc', limit: 5, other_bucket: true, cumulative: true, threshold: 9 } as const;
    expect(sayable(kind('bar_chart'), { ...DEALS, series: undefined, group: { field: 'stage' }, presentation: look }).presentation).toEqual({ sort: 'value_desc', limit: 5, other_bucket: true, threshold: 9 });
    expect(sayable(kind('bar_chart'), { ...DEALS, presentation: look }).presentation).toEqual({ cumulative: true, threshold: 9 });
    expect(sayable(kind('metric'), { source: 'deal', measures: [], presentation: look }).presentation).toBeUndefined();
  });

  it('takes groups apart by the group itself first', () => {
    expect(levelsFrom({ field: 'stage' }, [{ attribute: 'region' }, { attribute: 'owner_ref' }])).toEqual([{ attribute: 'stage' }, { attribute: 'owner_ref' }]);
    expect(levelsFrom({ field: 'close_date', bucket: 'month' }, [{ attribute: 'close_date' }])).toBeUndefined();
    expect(levelsFrom(undefined, [{ attribute: 'stage' }, { attribute: 'region' }])).toBeUndefined();
  });

  it('compares each pair of fields once', () => {
    const three = pairs(['amount', 'margin', 'days']);
    expect(three.map(({ field, paired_field }) => `${field}-${paired_field}`)).toEqual(['amount-margin', 'amount-days', 'margin-days']);
    expect(comparedFields(three)).toEqual(['amount', 'margin', 'days']);
  });
});
