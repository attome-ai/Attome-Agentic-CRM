import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { OpsMetricsComponent } from './metrics.component';

const METRICS = [
  { name: 'pool_size', kind: 'gauge', unit: 'connections', en: 'Open connections.', ar: 'الاتصالات المفتوحة.' },
  { name: 'axum_http_requests_total', kind: 'counter', unit: 'requests', en: 'Requests, by route.', ar: 'الطلبات، حسب المسار.' },
  { name: 'never_read', kind: 'gauge', unit: 'items', en: 'Never read.', ar: 'لم يُقرأ.' },
];

describe('OpsMetricsComponent', () => {
  async function open(url: string, names: string[]) {
    const get = vi.fn((path: string, _query?: Record<string, unknown>) =>
      of({ items: path.endsWith('/catalogue') ? METRICS : path.endsWith('/names') ? names : [] as unknown[] }));
    TestBed.configureTestingModule({
      providers: [...pageProviders({ get }), provideRouter([{ path: 'metrics', component: OpsMetricsComponent }], withComponentInputBinding())],
    });
    const harness = await RouterTestingHarness.create(url);
    const settle = async () => { await harness.fixture.whenStable(); harness.detectChanges(); };
    await settle();
    const asked = () => get.mock.calls.filter(([path]) => path.endsWith('/query')).map(([, query]) => [query?.['name'], query?.['step']]);
    return { page: harness.routeNativeElement as HTMLElement, asked, settle };
  }

  it('opens with the requests of the last hour and offers only metrics with a reading', async () => {
    const { page, asked, settle } = await open('/metrics', ['pool_size', 'axum_http_requests_total']);
    expect(asked()).toEqual([['axum_http_requests_total', 60]]);
    page.querySelector<HTMLInputElement>('[role="combobox"]')?.click();
    await settle();
    expect([...page.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value'))).toEqual(['pool_size', 'axum_http_requests_total']);
    page.querySelector<HTMLElement>('[data-range="week"]')?.click();
    await settle();
    expect(asked().at(-1)).toEqual(['axum_http_requests_total', 3600]);
    expect(page.querySelector('[data-range="week"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('reads the metric and the time from its address', async () => {
    const { asked } = await open('/metrics?metric=pool_size&range=day', ['pool_size', 'axum_http_requests_total']);
    expect(asked()).toEqual([['pool_size', 600]]);
  });

  it('says where the readings come from when there are none', async () => {
    expect((await open('/metrics', [])).page.textContent).toContain('metricsPage.noneText');
  });
});
