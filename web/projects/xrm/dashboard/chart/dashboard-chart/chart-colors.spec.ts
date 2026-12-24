import { describe, expect, it } from 'vitest';
import { REST_COLOR, chartColor, inkOn, withColors } from './chart-colors';

describe('the colours of a chart', () => {
  // regression: the ninth part had the colour of the first, and read as the same thing.
  it('never come round again', () => {
    expect(chartColor(0)).toBe('var(--chart-1)');
    expect(chartColor(7)).toBe('var(--chart-8)');
    expect([chartColor(8), chartColor(30)]).toEqual([REST_COLOR, REST_COLOR]);
  });

  it('carry a text that can be read', () => {
    expect([chartColor(0), chartColor(1), chartColor(5)].map(inkOn)).toEqual(['var(--chart-ink-strong)', 'var(--chart-ink)', 'var(--chart-ink-strong)']);
  });

  it('are written out for a library that mixes them itself, and leave the records alone', () => {
    const bucket = { label: 'var(--chart-1)' };
    const option = withColors({ color: ['var(--chart-1)', 'var(--unknown)', '#fff'], series: [{ itemStyle: { color: 'var(--chart-2)' }, data: [{ value: 3, bucket }] }] },
      token => ({ '--chart-1': '#111111', '--chart-2': '#222222' })[token] ?? '');

    expect(option).toEqual({ color: ['#111111', 'var(--unknown)', '#fff'], series: [{ itemStyle: { color: '#222222' }, data: [{ value: 3, bucket }] }] });
  });
});
