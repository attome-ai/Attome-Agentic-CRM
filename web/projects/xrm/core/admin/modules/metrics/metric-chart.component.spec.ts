import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DashboardChartComponent } from '@attome/xrm/dashboard/chart';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { MetricChartComponent, type MetricInfo, metricName, unitFor } from './metric-chart.component';

const REQUESTS: MetricInfo = {
  name: 'http_requests_total', kind: 'counter', unit: 'requests',
  en: 'Requests answered, by method and route.', ar: 'الطلبات التي تمت الإجابة عنها، حسب الطريقة والمسار.',
};

describe('MetricChartComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-14T11:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  async function open(metric: MetricInfo, items: { at: string; value: number }[]) {
    const get = vi.fn((_path: string, _query: Record<string, unknown>) => of({ items }));
    TestBed.configureTestingModule({ imports: [MetricChartComponent], providers: pageProviders({ get }) });
    const fixture = TestBed.createComponent(MetricChartComponent);
    fixture.componentRef.setInput('metric', metric);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const chart = fixture.debugElement.query(By.directive(DashboardChartComponent))?.componentInstance as DashboardChartComponent | undefined;
    return { page: fixture.nativeElement as HTMLElement, chart, get };
  }

  it('adds up what a counter rose, and leaves out the minutes without a reading', async () => {
    const { page, chart, get } = await open(REQUESTS, [{ at: '2026-10-14T10:00:00Z', value: 4 }, { at: '2026-10-14T10:02:00Z', value: 6 }]);
    expect(get.mock.calls[0]).toEqual(['/api/v1/admin/ops/metrics/query', {
      name: 'http_requests_total', from: '2026-10-14T10:00:00.000Z', to: '2026-10-14T11:00:00.000Z', step: 60,
    }]);
    expect(page.querySelector('h2')?.textContent?.trim()).toBe('Requests answered');
    expect(page.querySelector('[data-testid="metric-now"]')?.textContent).toBe('10');
    expect(page.textContent).toContain('metricsPage.in.hour');
    expect(chart?.categories()).toHaveLength(60);
    expect(chart?.series()[0].points.slice(0, 4).map(point => point?.value ?? null)).toEqual([4, null, 6, null]);
  });

  it('writes a time in the unit that suits it, in the figure and in the chart', async () => {
    const { page, chart } = await open({ ...REQUESTS, kind: 'histogram', unit: 'seconds' }, [{ at: '2026-10-14T10:00:00Z', value: 1.5 }, { at: '2026-10-14T10:01:00Z', value: 0.25 }]);
    expect(page.querySelector('[data-testid="metric-now"]')?.textContent).toBe('250 ms');
    expect(chart?.unit()).toBe('second');
    expect(chart?.series()[0].points[1]?.value).toBe(0.25);
  });

  it('answers a yes-or-no metric in words, and says when nothing was recorded', async () => {
    const flag = await open({ ...REQUESTS, kind: 'gauge', unit: 'flag' }, [{ at: '2026-10-14T10:00:00Z', value: 1 }]);
    expect(flag.page.querySelector('[data-testid="metric-now"]')?.textContent).toBe('ui.yes');
    TestBed.resetTestingModule();
    expect((await open(REQUESTS, [])).page.textContent).toContain('metricsPage.nothing');
  });

  it('names a metric without its labels, and knows the units', () => {
    expect(metricName(REQUESTS, 'ar')).toBe('الطلبات التي تمت الإجابة عنها');
    expect(unitFor('bytes', 2_500_000)).toEqual({ name: 'megabyte', by: 1e-6 });
    expect(unitFor('milliseconds', 0)?.name).toBe('millisecond');
    expect(unitFor('jobs', 5)).toBeNull();
  });
});
