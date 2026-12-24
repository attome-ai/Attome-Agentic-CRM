import { describe, expect, it } from 'vitest';
import { init } from '../../echarts/public-api';
import type { ChartBucket, ChartCategory, ChartSeries } from '../dashboard-chart/dashboard-chart.component';
import {
  CHART_REGISTRY, ChartInput, ChartOption, EChartKind, boxRows, calendarDays, controlLimits, correlationCells, isEChartKind,
  paretoRows, rangeBand, tip, waterfallSteps,
} from './chart-registry';

const KINDS = Object.keys(CHART_REGISTRY) as EChartKind[];

const categories: ChartCategory[] = [
  { trackKey: 'a', label: '2026-01-01', date: '2026-01-01' },
  { trackKey: 'b', label: '2026-01-02', date: '2026-01-02' },
  { trackKey: 'c', label: '2026-01-03', date: '2026-01-03' },
];

/** A series; its `pair` (read only by the correlation matrix) correlates `amount` with its name. */
function series(name: string, numbers: (number | null)[], color = '#8b5cf6'): ChartSeries {
  return {
    trackKey: name,
    name,
    color,
    pair: ['amount', name],
    points: numbers.map((value, i): ChartBucket | null => value === null ? null : {
      trackKey: `${categories[i].trackKey}|${name}`, label: categories[i].label, value, key: null,
    }),
  };
}

function input(overrides: Partial<ChartInput> = {}): ChartInput {
  return {
    categories,
    series: [series('Won', [5, 3, 9]), series('Lost', [2, 7, 1], '#22d3ee'), series('Open', [4, 4, 8], '#f59e0b')],
    threshold: null,
    rtl: false,
    textColor: '#111111',
    locale: 'en',
    labels: { cumulativeShare: 'Running share', mean: 'Mean', upperLimit: 'Upper', lowerLimit: 'Lower', limit: 'Limit 6' },
    format: String,
    compact: String,
    ...overrides,
  };
}

/** The real library, drawing without a browser. */
function draw(option: ChartOption): string {
  const chart = init(null as unknown as HTMLElement, null, { renderer: 'svg', ssr: true, width: 640, height: 360 });
  chart.setOption({ animation: false, ...option });
  const svg = chart.renderToSVGString();
  chart.dispose();
  return svg;
}

function seriesOf(option: ChartOption): Record<string, unknown>[] {
  return option['series'] as Record<string, unknown>[];
}

describe('the chart registry', () => {
  it('registers an adapter per kind and nothing else', () => {
    expect(KINDS).toHaveLength(18);
    expect(isEChartKind('sankey')).toBe(true);
    expect(isEChartKind('bar')).toBe(false);
  });

  for (const kind of KINDS) {
    for (const rtl of [false, true]) {
      it(`${kind} draws marks ${rtl ? 'right to left' : 'left to right'}`, () => {
        const svg = draw(CHART_REGISTRY[kind].option(input({ rtl })));
        expect(svg).toContain('<svg');
        expect(svg).toMatch(/<(path|rect|polygon)\b/);
      });
    }

    it(`${kind} draws with the fewest series it allows, some of them missing`, () => {
      const few = [series('One', [4, null, 2]), series('Two', [1, 2, null]), series('Three', [3, 3, 3])]
        .slice(0, CHART_REGISTRY[kind].minSeries);
      expect(draw(CHART_REGISTRY[kind].option(input({ series: few })))).toContain('<svg');
    });

    it(`${kind} escapes a label in its tooltip`, () => {
      const hostile = '<img src=x onerror=alert(1)>';
      const named = [{ ...categories[0], label: hostile }, categories[1], categories[2]];
      // Enough series for the kind's fewest (a box plot needs five).
      const enough = [...input().series, series('Four', [6, 6, 6]), series('Five', [9, 9, 9])]
        .slice(0, Math.max(3, CHART_REGISTRY[kind].minSeries));
      const withLabel = input({
        categories: named,
        series: enough.map(s => ({
          ...s, points: s.points.map((p, i) => p && (i === 0 ? { ...p, label: hostile } : p)),
        })),
      });
      const json = JSON.stringify(CHART_REGISTRY[kind].option(withLabel));
      const tips = [...json.matchAll(/"tip":"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
      expect(tips.length).toBeGreaterThan(0);
      for (const text of tips) expect(text).not.toContain('<img');
    });
  }
});

describe('right to left', () => {
  it('mirrors a category axis and moves the value axis across', () => {
    const ltr = CHART_REGISTRY.stacked_bar.option(input());
    const rtl = CHART_REGISTRY.stacked_bar.option(input({ rtl: true }));
    expect((ltr['xAxis'] as ChartOption)['inverse']).toBe(false);
    expect((rtl['xAxis'] as ChartOption)['inverse']).toBe(true);
    expect((ltr['yAxis'] as ChartOption)['position']).toBe('left');
    expect((rtl['yAxis'] as ChartOption)['position']).toBe('right');
  });

  it('draws the first category on the right', () => {
    const first = (rtl: boolean) => {
      const svg = draw(CHART_REGISTRY.stacked_bar.option(input({ rtl })));
      return [...svg.matchAll(/transform="translate\(([\d.]+) [\d.]+\)"[^>]*>2026-01-01/g)].map(m => Number(m[1]))[0];
    };
    expect(first(true)).toBeGreaterThan(first(false));
  });

  it('turns a sankey around by swapping each link', () => {
    const link = (rtl: boolean) => (seriesOf(CHART_REGISTRY.sankey.option(input({ rtl })))[0]['links'] as ChartOption[])[0];
    expect(link(false)['source']).toBe('c:a');
    expect(link(true)['source']).toBe('s:Won');
  });
});

describe('what an adapter computes', () => {
  it('runs a waterfall through zero', () => {
    expect(waterfallSteps(series('Net', [5, -8, 2])).map(s => [s.from, s.to])).toEqual([[0, 5], [5, -3], [-3, -1]]);
  });

  it('orders a pareto largest first and ends at the whole', () => {
    const rows = paretoRows(series('Issues', [1, 6, 3]));
    expect(rows.map(r => r.bucket.value)).toEqual([6, 3, 1]);
    expect(rows.map(r => Math.round(r.share))).toEqual([60, 90, 100]);
  });

  it('leaves zero and negative values out of a pareto', () => {
    expect(paretoRows(series('Issues', [0, -2, 3])).map(r => r.bucket.value)).toEqual([3]);
  });

  it('takes control limits from the values shown', () => {
    expect(controlLimits([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ mean: 5, upper: 11, lower: -1 });
    expect(controlLimits([])).toEqual({ mean: 0, upper: 0, lower: 0 });
  });

  it('skips a category with no date in a calendar and sorts the rest', () => {
    const days = calendarDays(input({
      categories: [{ trackKey: 'x', label: 'Unknown' }, categories[2], categories[1]],
      series: [series('Won', [5, 3, 9])],
    }));
    expect(days.map(d => d.day)).toEqual(['2026-01-02', '2026-01-03']);
  });

  it('draws a box per category from five measures, in ascending order', () => {
    const five = [
      series('Highest', [9, 8, 7]), series('Q1', [3, 2, 2]), series('Median', [5, 4, null]),
      series('Q3', [7, 6, 5]), series('Lowest', [1, 1, 1]),
    ];
    const rows = boxRows(input({ series: five }));
    expect(rows.map(r => r.index)).toEqual([0, 1]);
    expect(rows[0].entries.map(e => e.bucket.value)).toEqual([1, 3, 5, 7, 9]);
    const [box] = seriesOf(CHART_REGISTRY.box_plot.option(input({ series: five })));
    const data = box['data'] as (ChartOption | string[])[];
    const first = data[0] as ChartOption;
    expect(first['value']).toEqual([1, 3, 5, 7, 9]);
    expect((first['bucket'] as ChartBucket).trackKey).toBe('a|Median');
    expect(data[2]).toEqual(['-', '-', '-', '-', '-']);
    expect(draw(CHART_REGISTRY.box_plot.option(input({ series: five })))).toMatch(/<path\b/);
    expect(boxRows(input())).toEqual([]);
  });

  it('lays corr measures out as a symmetric matrix with 1 on the diagonal', () => {
    const corr = (name: string, pair: [string, string], value: number): ChartSeries => ({
      ...series(name, [value]), pair,
    });
    const { fields, cells } = correlationCells([
      corr('a·b', ['amount', 'discount'], 0.5),
      corr('a·c', ['amount', 'margin'], -0.25),
      { ...series('no pair', [9]), pair: undefined },
    ]);
    expect(fields).toEqual(['amount', 'discount', 'margin']);
    const at = (x: number, y: number) => cells.find(c => c.x === x && c.y === y);
    expect(at(0, 1)?.value).toBe(0.5);
    expect(at(1, 0)?.value).toBe(0.5);
    expect(at(2, 0)?.value).toBe(-0.25);
    expect(at(1, 1)).toEqual({ x: 1, y: 1, value: 1, bucket: null });
    expect(at(1, 2)).toBeUndefined();
    expect(at(0, 1)?.bucket?.trackKey).toBe('a|a·b');

    const option = CHART_REGISTRY.correlation.option(input({ series: [corr('a·b', ['amount', 'discount'], 0.5)] }));
    expect((option['visualMap'] as ChartOption)['min']).toBe(-1);
    expect((option['visualMap'] as ChartOption)['max']).toBe(1);
    const [heat] = seriesOf(option);
    expect((heat['data'] as ChartOption[]).filter(d => 'bucket' in d)).toHaveLength(2);
    expect(draw(option)).toMatch(/<path\b/);
  });

  it('draws a candle per category from open, close, low and high', () => {
    const four = [
      series('Open', [10, 12, 9]), series('Close', [12, 9, null]), series('Low', [9, 8, 8]), series('High', [13, 12, 10]),
    ];
    const [candles] = seriesOf(CHART_REGISTRY.candlestick.option(input({ series: four })));
    const data = candles['data'] as (ChartOption | string[])[];
    expect((data[0] as ChartOption)['value']).toEqual([10, 12, 9, 13]);
    expect(((data[0] as ChartOption)['bucket'] as ChartBucket).trackKey).toBe('a|Close');
    expect(data[2]).toEqual(['-', '-', '-', '-']);
    expect(draw(CHART_REGISTRY.candlestick.option(input({ series: four })))).toMatch(/<path\b/);
  });

  it('skips a category missing either edge of a band', () => {
    const band = rangeBand(input({ series: [series('Low', [1, null, 3]), series('High', [2, 5, 6])] }));
    expect(band).toEqual([{ index: 0, low: 1, high: 2 }, { index: 2, low: 3, high: 6 }]);
  });

  it('inherits the text colour and the font, so a theme switch needs no redraw', () => {
    const svg = draw(CHART_REGISTRY.stacked_bar.option(input({ textColor: 'currentColor' })));
    expect(svg).toContain('fill="currentColor"');
    expect(svg).toContain('font-family:inherit');
    expect(svg).not.toContain('YaHei');
  });

  it('keeps each value\'s bucket on the data item so a click can drill', () => {
    const items = seriesOf(CHART_REGISTRY.scatter.option(input()))[0]['data'] as ChartOption[];
    expect((items[0]['bucket'] as ChartBucket).trackKey).toBe('a|Won');
    expect(items[0]['value']).toEqual([5, 2]);
  });

  it('sizes a bubble by area', () => {
    const items = seriesOf(CHART_REGISTRY.bubble.option(input({
      series: [series('X', [1, 2, 3]), series('Y', [1, 2, 3]), series('Size', [100, 25, 1])],
    })))[0]['data'] as ChartOption[];
    expect(items.map(i => i['symbolSize'])).toEqual([40, 20, 6]);
  });

  it('draws the threshold as a line', () => {
    const [first] = seriesOf(CHART_REGISTRY.stacked_bar.option(input({ threshold: 6 })));
    expect((first['markLine'] as { data: unknown[] }).data).toEqual([{ yAxis: 6 }]);
  });

  it('gives a category and a series with the same name separate sankey nodes', () => {
    const same = input({ series: [series('2026-01-01', [5, 3, 9])] });
    expect(draw(CHART_REGISTRY.sankey.option(same))).toContain('<svg');
  });

  it('puts the limits of a control chart on its axis', () => {
    const option = CHART_REGISTRY.control.option(input({ series: [series('Rate', [10, 17, 24])] }));
    const axis = option['yAxis'] as { min: number; max: number };
    const limits = controlLimits([10, 17, 24]);
    expect(axis.min).toBeLessThan(limits.lower);
    expect(axis.max).toBeGreaterThan(limits.upper);
  });

  it('tells the parts of a single series treemap apart', () => {
    const data = seriesOf(CHART_REGISTRY.treemap.option(input({ series: [series('Won', [5, 3, 9])] })))[0]['data'] as ChartOption[];
    expect(new Set(data.map(d => (d['itemStyle'] as { color: string }).color)).size).toBe(3);
  });

  it('drops a value a treemap cannot draw', () => {
    const data = seriesOf(CHART_REGISTRY.treemap.option(input({ series: [series('Won', [5, 0, -2])] })))[0]['data'];
    expect(data).toHaveLength(1);
  });

  it('escapes every line of a tooltip', () => {
    expect(tip('<b>', 'a & b')).toBe('&#60;b&#62;<br/>a &#38; b');
  });
});
