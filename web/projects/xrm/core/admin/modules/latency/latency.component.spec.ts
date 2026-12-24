import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { LatencyComponent } from './latency.component';

describe('LatencyComponent', () => {
  async function open(report: unknown) {
    TestBed.configureTestingModule({ imports: [LatencyComponent], providers: pageProviders({ get: vi.fn(() => of(report)) }) });
    const fixture = TestBed.createComponent(LatencyComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('lists the slowest request first and marks only slow ones', async () => {
    const page = await open({ enabled: true, routes: [
      { method: 'GET', endpoint: '/api/v1/{entity}/{id}', count: 300, p50_ms: 8.26, p95_ms: 25, p99_ms: 40 },
      { method: 'POST', endpoint: '/api/v1/query/execute', count: 40, p50_ms: 120, p95_ms: 800, p99_ms: 1230 },
    ] });
    const rows = [...page.querySelectorAll('tbody tr')].map(row => row.textContent ?? '');
    expect(rows[0]).toContain('POST /api/v1/query/execute');
    expect(rows[0]).toContain('latencyPage.slow');
    expect(rows[0]).toContain('1.2 sec');
    expect(rows[1]).toContain('8.3 ms');
    expect(rows[1]).not.toContain('slow');
  });

  it('says how to turn measuring on when it is off', async () => {
    expect((await open({ enabled: false, routes: [] })).textContent).toContain('latencyPage.offText');
  });
});
