import { describe, expect, it } from 'vitest';
import type { ChartViewMetadata } from '@attome/xrm/core/query/data';
import {
  ChartViewLabels, OTHER_KEY, aggregate, buildChartViewData, chartKindFor, isChartConfigured, stretchStart,
} from './chart-view-data';

const LABELS: ChartViewLabels = {
  other: 'Other', empty: '(empty)', arabic: false,
  day: value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null,
  time: (day, stretch) => ({ label: `${stretch} from ${day}`, short: day }),
  value: (_, value) => String(value),
  order: () => [],
};

const ROWS = [
  { id: '1', stage: 'won', amount: 100, owner: 'a' },
  { id: '2', stage: 'won', amount: '50', owner: 'b' },
  { id: '3', stage: 'lost', amount: 30, owner: 'a' },
  { id: '4', stage: 'open', amount: null, owner: 'a' },
  { id: '5', stage: null, amount: 5, owner: 'b' },
];

function meta(overrides: Partial<ChartViewMetadata>): Partial<ChartViewMetadata> {
  return {
    chart_type: 'bar', x_field: 'stage',
    y_fields: [{ field: 'amount', aggregation: 'sum', label: 'Amount' }],
    ...overrides,
  };
}

function valuesOf(data: ReturnType<typeof buildChartViewData>, series = 0): (number | null)[] {
  return data!.series[series].points.map(p => p?.value ?? null);
}

describe('chart view data', () => {
  it('needs an x field and a series before it draws', () => {
    expect(isChartConfigured({})).toBe(false);
    expect(isChartConfigured({ x_field: 'stage', y_fields: [] })).toBe(false);
    expect(buildChartViewData(ROWS, { x_field: '', y_fields: [] }, LABELS)).toBeNull();
    expect(isChartConfigured(meta({}))).toBe(true);
  });

  it('maps every chart type onto the dashboard chart kinds', () => {
    expect(chartKindFor('column')).toBe('bar');
    expect(chartKindFor('pie')).toBe('donut');
    expect(chartKindFor('funnel')).toBe('funnel');
    expect(chartKindFor(undefined)).toBe('line');
    expect(chartKindFor('sankey')).toBe('sankey');
  });

  it('draws a stacked bar or column view as a stacked bar, and nothing else', () => {
    expect(chartKindFor('bar', true)).toBe('stacked_bar');
    expect(chartKindFor('column', true)).toBe('stacked_bar');
    expect(chartKindFor('area', true)).toBe('area');
  });

  it('aggregates like SQL: counts skip nulls, numeric functions skip non-numbers', () => {
    expect(aggregate([1, null, 'x', 3], 'count')).toBe(3);
    expect(aggregate(['a', 'a', 'b', null], 'count_distinct')).toBe(2);
    expect(aggregate([1, '2', 'x'], 'sum')).toBe(3);
    expect(aggregate([1, 2, 6], 'avg')).toBe(3);
    expect(aggregate([4, 1, 9], 'median')).toBe(4);
    expect(aggregate([4, 1, 9, 10], 'median')).toBe(6.5);
    expect(aggregate([null], 'max')).toBeNull();
    expect(aggregate([], 'count')).toBe(0);
  });

  it('groups rows by the x field and sorts categories ascending by default', () => {
    const data = buildChartViewData(ROWS, meta({}), LABELS)!;

    expect(data.kind).toBe('bar');
    expect(data.categories.map(c => c.label)).toEqual(['(empty)', 'lost', 'open', 'won']);
    expect(valuesOf(data)).toEqual([5, 30, null, 150]);
  });

  it('sorts by value and applies the limit, folding the rest into Other', () => {
    const data = buildChartViewData(ROWS, meta({ sort: 'value_desc', limit: 2, other_bucket: true }), LABELS)!;

    expect(data.categories.map(c => c.label)).toEqual(['won', 'lost', 'Other']);
    expect(valuesOf(data)).toEqual([150, 30, 5]);
    expect(data.categories[2]).toMatchObject({ trackKey: 'other', rest: true });
  });

  it('drops the rest without other_bucket', () => {
    const data = buildChartViewData(ROWS, meta({ sort: 'value_desc', limit: 1 }), LABELS)!;

    expect(data.categories.map(c => c.label)).toEqual(['won']);
  });

  it('draws one series per group value', () => {
    const data = buildChartViewData(ROWS, meta({
      group_by_field: 'owner', y_fields: [{ field: 'id', aggregation: 'count', label: 'Deals' }],
    }), LABELS)!;

    expect(data.series.map(s => s.name)).toEqual(['a', 'b']);
    expect(valuesOf(data, 0)).toEqual([0, 1, 1, 1]);
    expect(valuesOf(data, 1)).toEqual([1, 0, 0, 1]);
  });

  it('applies percent of total, then cumulative', () => {
    const rows = [{ m: 'a', v: 1 }, { m: 'b', v: 1 }, { m: 'c', v: 2 }];
    const data = buildChartViewData(rows, {
      x_field: 'm', y_fields: [{ field: 'v', aggregation: 'sum', label: 'V' }],
      percent_of_total: true, cumulative: true,
    }, LABELS)!;

    expect(valuesOf(data)).toEqual([25, 50, 100]);
  });

  it('applies a trailing moving average', () => {
    const rows = [{ m: 'a', v: 2 }, { m: 'b', v: 4 }, { m: 'c', v: 6 }];
    const data = buildChartViewData(rows, {
      x_field: 'm', y_fields: [{ field: 'v', aggregation: 'sum', label: 'V' }], moving_average_window: 2,
    }, LABELS)!;

    expect(valuesOf(data)).toEqual([2, 3, 5]);
  });

  it('groups dates by the stretch they fall in, and carries the threshold and series labels', () => {
    const rows = [
      { created: '2026-01-15', v: 1 }, { created: '2026-01-31T10:00:00', v: 2 }, { created: '2026-03-02', v: 4 },
    ];
    const data = buildChartViewData(rows, {
      chart_type: 'line', x_field: 'created', x_bucket: 'month',
      y_fields: [{ field: 'v', aggregation: 'sum', label: 'Value', label_ar: 'القيمة', color: '#112233' }],
      threshold: { value: 3 },
    }, { ...LABELS, arabic: true })!;

    expect(data.categories.map(c => c.label)).toEqual(['month from 2026-01-01', 'month from 2026-03-01']);
    expect(data.categories.map(c => [c.short, c.scale])).toEqual([['2026-01-01', true], ['2026-03-01', true]]);
    expect(valuesOf(data)).toEqual([3, 4]);
    expect(data.threshold).toBe(3);
    expect(data.series[0].name).toBe('القيمة');
    expect(data.series[0].color).toBe('#112233');
  });

  it('counts a moment on the day it is for the viewer', () => {
    const data = buildChartViewData([{ at: '2026-01-31T22:30:00Z', v: 1 }], {
      x_field: 'at', x_bucket: 'day', y_fields: [{ field: 'v', aggregation: 'sum', label: 'V' }],
    }, { ...LABELS, day: () => '2026-02-01' })!;

    expect(data.categories[0]).toMatchObject({ label: 'day from 2026-02-01', date: '2026-02-01' });
  });

  it('leaves a value that is no date as it is', () => {
    const data = buildChartViewData([{ at: 'soon', v: 1 }], {
      x_field: 'at', x_bucket: 'day', y_fields: [{ field: 'v', aggregation: 'sum', label: 'V' }],
    }, LABELS)!;

    expect(data.categories[0].label).toBe('soon');
  });

  it('knows the first day of every stretch', () => {
    expect(stretchStart('2026-09-23', 'day')).toBe('2026-09-23');
    expect(stretchStart('2026-09-23', 'week')).toBe('2026-09-21');
    expect(stretchStart('2026-09-21', 'week')).toBe('2026-09-21');
    expect(stretchStart('2026-09-20', 'week')).toBe('2026-09-14');
    expect(stretchStart('2026-09-23', 'month')).toBe('2026-09-01');
    expect(stretchStart('2026-09-23', 'quarter')).toBe('2026-07-01');
    expect(stretchStart('2026-12-31', 'quarter')).toBe('2026-10-01');
    expect(stretchStart('2026-09-23', 'year')).toBe('2026-01-01');
  });

  // regression: the server takes these two, and the chart broke on them.
  it('knows the first day of a Hijri month and year', () => {
    expect(stretchStart('2026-09-23', 'hijri_month')).toBe('2026-09-12');
    expect(stretchStart('2026-09-12', 'hijri_month')).toBe('2026-09-12');
    expect(stretchStart('2026-09-23', 'hijri_year')).toBe('2026-06-16');
    expect(stretchStart('2026-06-16', 'hijri_year')).toBe('2026-06-16');
    expect(stretchStart('2026-06-15', 'hijri_year')).toBe('2025-06-26');
  });

  it('writes a stored value in words, and puts stages in the order their builder gave them', () => {
    const words: Record<string, string> = { won: 'Won', lost: 'Lost', open: 'Open' };
    const data = buildChartViewData(ROWS, meta({}), {
      ...LABELS, value: (_, value) => words[String(value)] ?? '', order: () => ['open', 'won', 'lost'],
    })!;

    expect(data.categories.map(c => c.label)).toEqual(['(empty)', 'Open', 'Won', 'Lost']);
  });

  it('gives an amount its currency only while every row is in the same one', () => {
    const chart = (second: string) => buildChartViewData(
      [{ m: 'a', v: 1, v_currency: 'SAR' }, { m: 'a', v: 2, v_currency: second }],
      { x_field: 'm', y_fields: [{ field: 'v', aggregation: 'sum', label: 'V' }] }, LABELS)!.series[0].points[0]!.currency;

    expect(chart('SAR')).toBe('SAR');
    expect(chart('USD')).toBeNull();
  });

  it('uses a lookup column\'s display name when the row carries one', () => {
    const rows = [{ owner: 'u1', v: 1, __lookups: { owner: { exists: true, is_active: true, name: 'Ada' } } }];
    const data = buildChartViewData(rows, {
      x_field: 'owner', y_fields: [{ field: 'v', aggregation: 'sum', label: 'V' }],
    }, LABELS)!;

    expect(data.categories[0].label).toBe('Ada');
  });

  it('never uses the Other key for a real category', () => {
    expect(OTHER_KEY.startsWith('\u0000')).toBe(true);
  });
});
