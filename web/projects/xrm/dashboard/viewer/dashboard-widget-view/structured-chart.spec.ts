import { describe, expect, it } from 'vitest';
import type { StructuredBucket, StructuredData } from '@attome/xrm/dashboard/data';
import { ChartWords, bucketsOf, categoriesOf, seriesOf } from './structured-chart';

const words: ChartWords = {
  group: bucket => ({ label: bucket.key.kind === 'value' ? bucket.key.value.toUpperCase() : bucket.key.kind }),
  series: bucket => bucket.series_label ?? '',
  measure: measure => measure.label ?? measure.aggregation,
};
const value = (group: string, values: (number | null)[], series?: string): StructuredBucket =>
  ({ key: { kind: 'value', value: group }, label: group, values, ...(series ? { series_key: { kind: 'value', value: series }, series_label: series } : {}) }) as StructuredBucket;
const answer = (part: object): StructuredData =>
  ({ measures: [{ aggregation: 'sum', field: 'amount', label: 'Revenue' }], buckets: [], truncated: false, currencies: ['SAR'], mixed_currencies: false, ...part }) as StructuredData;

describe('a chart of what the server counted', () => {
  it('has each group once, and no value where a series has none', () => {
    const split = answer({ series: 'team', buckets: [value('open', [2], 'North'), value('won', [3], 'North'), value('won', [4], 'South')] });

    expect(categoriesOf(split, words).map(one => one.label)).toEqual(['OPEN', 'WON']);
    const series = seriesOf(split, 'line', words);
    expect(series.map(one => one.name)).toEqual(['North', 'South']);
    expect(series.map(one => one.points.map(point => point?.value ?? null))).toEqual([[2, 3], [null, 4]]);
    expect(series.map(one => one.color)).toEqual(['var(--chart-1)', 'var(--chart-2)']);
  });

  it('puts what is left over at the end', () => {
    const rest = answer({ buckets: [value('open', [2])], other: { key: { kind: 'other' }, label: null, values: [9] } });

    expect(categoriesOf(rest, words).map(one => one.label)).toEqual(['OPEN', 'other']);
    expect(bucketsOf(rest, words).map(one => one.value)).toEqual([2, 9]);
  });

  it('has a series per measure where measures stand side by side, each with its own currency', () => {
    const both = answer({ measures: [{ aggregation: 'sum', field: 'amount', label: 'Revenue' }, { aggregation: 'count' }], currencies: ['SAR', null], buckets: [value('open', [100, 2]), value('won', [300, null])] });

    const series = seriesOf(both, 'scatter', words);
    expect(series.map(one => one.name)).toEqual(['Revenue', 'count']);
    expect(series.map(one => one.points.map(point => point?.value))).toEqual([[100, 300], [2, 0]]);
    expect(series.map(one => one.points[0]?.currency)).toEqual(['SAR', null]);
    // Bars show the first measure alone.
    expect(seriesOf(both, 'bar', words).map(one => one.name)).toEqual(['Revenue']);
  });
});
