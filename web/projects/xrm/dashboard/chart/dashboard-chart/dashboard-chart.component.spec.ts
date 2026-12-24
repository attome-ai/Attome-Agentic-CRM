import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { ChartBucket, ChartCategory, ChartKind, ChartSeries, DashboardChartComponent } from './dashboard-chart.component';

const point = (category: string, value: number, part: Partial<ChartBucket> = {}): ChartBucket =>
  ({ trackKey: category, label: category, value, key: { kind: 'value', value: category }, ...part });
const named = (...names: string[]): ChartCategory[] => names.map(name => ({ trackKey: name, label: name }));
const one = (...points: (ChartBucket | null)[]): ChartSeries[] => [{ trackKey: 'total', name: '', color: 'var(--chart-1)', points }];

/** Without an observer of its size a chart is 320 by 180. */
function render(kind: ChartKind, inputs: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({ imports: [DashboardChartComponent], providers: pageProviders({}) });
  const fixture = TestBed.createComponent(DashboardChartComponent);
  const given = { kind, title: 'Deals', categories: named('Open', 'Won'), series: one(point('Open', 117), point('Won', 4)), ...inputs };
  for (const [name, value] of Object.entries(given)) fixture.componentRef.setInput(name, value);
  const selected: string[] = [];
  fixture.componentInstance.selected.subscribe(bucket => selected.push(bucket.label));
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map(node => node.textContent?.trim().replace(/\u00a0/g, ' '));
  return { fixture, host, chart: fixture.componentInstance, selected, texts, asTable: () => { host.querySelector<HTMLElement>('[data-as-table]')!.click(); fixture.detectChanges(); } };
}

describe('DashboardChartComponent', () => {
  it('is one picture whose name sums the values up', () => {
    const { host, texts } = render('bar');

    const svg = host.querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('dashboard.chart.summary Deals 2 2 Open 117 Won 4');
    expect(host.querySelectorAll('[role="button"]')).toHaveLength(0);
    // Few bars carry their values themselves, and their names stand in full.
    expect(texts('.xch-value')).toEqual(['117', '4']);
    expect(texts('.xch-axis')).toEqual(['0', '50', '100', '150', 'Open', 'Won']);
  });

  it('lets every value be reached and opened by the keyboard, on more than the mark itself', () => {
    const { host, selected } = render('bar', { interactive: true });

    expect(host.querySelector('svg')?.getAttribute('role')).toBe('group');
    const places = host.querySelectorAll<SVGRectElement>('.xch-hit[role="button"]');
    expect([...places].map(place => place.getAttribute('aria-label'))).toEqual(['Open: 117', 'Won: 4']);
    // The smallest bar can be hit as easily as the tallest.
    expect(places[1].getAttribute('height')).toBe(places[0].getAttribute('height'));
    places[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    places[0].dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(selected).toEqual(['Won', 'Open']);
  });

  it('tells the values where the pointer or the keyboard is', () => {
    const { fixture, host } = render('line', { interactive: true });
    expect(host.querySelector('[data-tip]')).toBeNull();
    host.querySelector('circle.xch-hit')!.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();

    expect(host.querySelector('[data-tip]')?.textContent).toContain('Open');
    expect(host.querySelector('[data-tip] strong')?.textContent).toBe('117');
    expect(host.querySelector('.xch-cross')).not.toBeNull();
  });

  // regression: long names were cut in half or left out.
  it('gives each bar a row of its own when the names do not fit side by side', () => {
    const { host, chart, texts, selected } = render('bar', {
      interactive: true, categories: named('Refrigeration and cooling units', 'Won'), series: one(point('Refrigeration and cooling units', 200), point('Won', 50)),
    });

    expect(host.querySelector('svg')).toBeNull();
    expect(texts('.xch-row .xch-name')).toEqual(['Refrigeration and cooling units', 'Won']);
    expect(chart.rows().map(row => row.percent)).toEqual([100, 25]);
    host.querySelectorAll<HTMLElement>('.xch-row')[1].click();
    expect(selected).toEqual(['Won']);
  });

  it('leaves names of a scale out rather than turning the chart', () => {
    const months = Array.from({ length: 24 }, (_, at) => ({ trackKey: `${at}`, label: `Month number ${at}`, short: `M${at}`, scale: true }));
    const { host, texts } = render('bar', { categories: months, series: one(...months.map((month, at) => point(month.label, at))) });

    expect(host.querySelector('.xch-rows')).toBeNull();
    const shown = texts('.xch-axis').filter(text => text?.startsWith('M'));
    expect(shown[0]).toBe('M0');
    expect(shown.length).toBeLessThan(12);
  });

  it('shows the parts of a whole with their share, and the whole in the middle', () => {
    const { fixture, host, texts } = render('donut', { categories: [...named('Open', 'Won'), { trackKey: 'rest', label: 'Other', rest: true }], series: one(point('Open', 60), point('Won', 30), point('Other', 10)) });

    expect(texts('.xch-share')).toEqual(['60%', '30%', '10%']);
    expect(texts('.xch-middle strong')).toEqual(['100']);
    const slices = [...host.querySelectorAll<SVGPathElement>('.xch-slice')];
    expect(slices.map(slice => slice.style.fill)).toEqual(['var(--chart-1)', 'var(--chart-2)', 'var(--chart-rest)']);

    slices[1].dispatchEvent(new MouseEvent('mouseenter'));
    fixture.detectChanges();
    expect(texts('.xch-middle strong')).toEqual(['30%']);
    expect(texts('.xch-middle span')).toEqual(['Won']);
  });

  it('writes amounts with their currency, and shares as per cent', () => {
    const amounts = render('donut', { series: one(point('Open', 1200, { currency: 'SAR' })) });
    expect(amounts.texts('.xch-amount')).toEqual(['SAR 1,200']);

    TestBed.resetTestingModule();
    expect(render('bar', { unit: 'percent', series: one(point('Open', 62.5), point('Won', 37.5)) }).texts('.xch-value')).toEqual(['62.5%', '37.5%']);
  });

  it('writes large numbers short on the axis, and in full at the pointer', () => {
    const { fixture, chart, texts } = render('bar', { series: one(point('Open', 125_000), point('Won', 50_000)) });
    expect(texts('.xch-axis').slice(0, 2)).toEqual(['0', '50K']);

    chart.at.set(0);
    fixture.detectChanges();
    expect(texts('[data-tip] strong')).toEqual(['125,000']);
  });

  it('draws the limit with its number', () => {
    const { host, texts } = render('bar', { threshold: 100 });

    expect(host.querySelector('.xch-limit')).not.toBeNull();
    expect(texts('.xch-axis')).toContain('dashboard.chart.limit 100');
  });

  it('gives the same values as a table, where they open too', () => {
    const { host, texts, asTable, selected } = render('donut', { interactive: true });
    asTable();

    expect(texts('tbody tr').map(row => row?.replace(/\s+/g, ' '))).toEqual(['Open 117', 'Won 4'].map(row => row.replace(' ', '')));
    host.querySelectorAll<HTMLElement>('td button')[1].click();
    expect(selected).toEqual(['Won']);
    expect(host.querySelector('[data-as-table]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('has no bar and a dash where a series has no value', () => {
    const { host, texts, asTable } = render('bar', { series: [
      { trackKey: 'a', name: 'North', color: 'var(--chart-1)', points: [point('Open', 2), null] },
      { trackKey: 'b', name: 'South', color: 'var(--chart-2)', points: [point('Open', 3), point('Won', 5)] },
    ] });

    expect(host.querySelectorAll('.xch-bar')).toHaveLength(3);
    expect(texts('.xch-legend li')).toEqual(['North', 'South']);
    asTable();
    expect(texts('tbody td')).toEqual(['2', '3', '—', '5']);
  });

  it('shows the steps of a funnel in the order they came', () => {
    const { host, texts } = render('funnel', { categories: named('Won', 'Open'), series: one(point('Won', 4), point('Open', 117)) });

    expect(texts('.xch-row .xch-name')).toEqual(['Won', 'Open']);
    expect(host.querySelector('.xch-rows')?.getAttribute('role')).toBe('img');
  });

  it('says so when a kind needs more numbers than there are', () => {
    expect(render('scatter').host.textContent).toContain('dashboard.chart.needsMeasures');
  });
});
