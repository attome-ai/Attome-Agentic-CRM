import { TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { OpsOverviewComponent, areaOf } from './ops-overview.component';

const metric = (name: string) => ({ name, kind: 'gauge', unit: 'items', en: `${name}.`, ar: `${name}.` });
const JOBS = Array.from({ length: 14 }, (_, n) => `job_${n}`);

describe('OpsOverviewComponent', () => {
  async function open() {
    const get = vi.fn((path: string, _query?: Record<string, unknown>) => of({ items:
      path.endsWith('/nodes') ? [
        { node: 'web-1:7865', version: '2.0.0', last_seen: '2026-10-15T08:00:00Z', healthy: true },
        { node: 'web-2:7865', version: '2.0.0', last_seen: '2026-10-15T07:00:00Z', healthy: false },
      ] : path.endsWith('/catalogue') ? ['http_requests_total', ...JOBS, 'cache_hits_total'].map(metric)
        : path.endsWith('/names') ? ['http_requests_total', ...JOBS]
          : path.endsWith('/query') ? [{ at: new Date().toISOString(), value: 5 }] : [] as unknown[] }));
    TestBed.configureTestingModule({
      providers: [...pageProviders({ get }), provideRouter([{ path: 'ops', component: OpsOverviewComponent }], withComponentInputBinding())],
    });
    const harness = await RouterTestingHarness.create('/ops');
    const settle = async () => { await harness.fixture.whenStable(); harness.detectChanges(); };
    await settle();
    return { page: harness.routeNativeElement as HTMLElement, settle };
  }

  it('says which server is silent', async () => {
    const rows = [...(await open()).page.querySelectorAll('[data-testid="servers"] tbody tr')].map(row => row.textContent ?? '');
    expect(rows[0]).toContain('opsOverview.healthy');
    expect(rows[1]).toContain('opsOverview.silent');
  });

  it('draws one part at a time, twelve charts at first, and only parts that were measured', async () => {
    const { page, settle } = await open();
    expect([...page.querySelectorAll('[data-area]')].map(tab => tab.getAttribute('data-area'))).toEqual(['requests', 'jobs']);
    const drawn = () => [...page.querySelectorAll('[data-metric]')].map(card => card.getAttribute('data-metric'));
    expect(drawn()).toEqual(['http_requests_total']);
    page.querySelector<HTMLElement>('[data-area="jobs"]')?.click();
    await settle();
    expect(drawn()).toHaveLength(12);
    page.querySelector<HTMLElement>('[data-testid="all-charts"]')?.click();
    await settle();
    expect(drawn()).toEqual(JOBS);
  });

  it('sorts metrics into parts by name', () => {
    expect(['http_request_duration_seconds', 'db_pool_connections', 'apalis_pending_jobs', 'attome_inference_requests_total', 'ai_turns_total', 'something_else'].map(areaOf))
      .toEqual(['requests', 'database', 'jobs', 'models', 'models', 'other']);
  });
});
