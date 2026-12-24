import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { type ApiGroup, POLL_INTERVAL_MS, ProfilerComponent, type StatRow, profileRows } from './profiler.component';

const stat = (name: string, total_ms: number, count = 1): StatRow => ({ name, count, total_ms, avg_ms: total_ms / count, min_ms: 2, max_ms: total_ms });
const GROUPS: ApiGroup[] = [
  { api: stat('GET /api/v1/a', 300, 100), parts: [stat('database', 200), stat('render', 40)] },
  { api: stat('boot', 5000), parts: [stat('boot.migrations', 4000)] },
  { api: stat('job.anything-else', 200), parts: [] },
];

// `document.visibilityState` is a read-only accessor on the prototype; an own
// property shadows it and is deleted again after each test.
let visibility: DocumentVisibilityState = 'visible';

function show(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

function open(groups: ApiGroup[] = GROUPS) {
  const getBackground = vi.fn((_path: string) => of(groups));
  const get = vi.fn((_path: string, _query?: unknown) => of([
    { ts: Date.parse('2026-10-01T08:00:00Z'), total_ms: 35, parts: [{ name: 'render', ms: 4 }, { name: 'database', ms: 30 }] },
  ]));
  TestBed.configureTestingModule({ imports: [ProfilerComponent], providers: pageProviders({ get, getBackground }) });
  const fixture = TestBed.createComponent(ProfilerComponent);
  fixture.detectChanges();
  const page = fixture.nativeElement as HTMLElement;
  return { fixture, page, get, asked: () => getBackground.mock.calls.length, getBackground };
}

describe('ProfilerComponent', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  });
  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    vi.useRealTimers();
  });

  it('asks at once and then on and on, without keeping an idle session alive', () => {
    const { asked, getBackground } = open();
    expect(getBackground).toHaveBeenCalledWith('/api/v1/admin/profiler/stats');
    vi.advanceTimersByTime(POLL_INTERVAL_MS - 1);
    expect(asked()).toBe(1);
    vi.advanceTimersByTime(1 + POLL_INTERVAL_MS);
    expect(asked()).toBe(3);
  });

  it('asks nothing while the tab is hidden, and at once when it is seen again', () => {
    const { asked, fixture } = open();
    show('hidden');
    vi.advanceTimersByTime(POLL_INTERVAL_MS * 5);
    expect(asked()).toBe(1);
    show('visible');
    expect(asked()).toBe(2);
    fixture.destroy();
    vi.advanceTimersByTime(POLL_INTERVAL_MS * 5);
    expect(asked()).toBe(2);
  });

  it('puts what costs most first, with its part of the whole', () => {
    const rows = [...open().page.querySelectorAll('[data-testid="profiler"] tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['profilerPage.kinds.start', '90.9%', '5 secs']) expect(rows[0]).toContain(part);
    for (const part of ['GET /api/v1/a', 'profilerPage.kinds.request', '300 ms', '3 ms']) expect(rows[1]).toContain(part);
    for (const part of ['Anything else', 'profilerPage.kinds.job']) expect(rows[2]).toContain(part);
  });

  it('opens one with its parts and its latest calls', async () => {
    const { fixture, page, get } = open();
    page.querySelector<HTMLElement>('[data-probe="GET /api/v1/a"]')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(get).toHaveBeenCalledWith('/api/v1/admin/profiler/trace', { name: 'GET /api/v1/a', limit: '10' });
    expect(page.querySelectorAll('[data-testid="profiler-parts"] tbody tr')).toHaveLength(2);
    expect(page.querySelector('[data-testid="profiler-samples"]')?.textContent).toMatch(/database 30\s?ms · render 4\s?ms/);
  });

  it('says how to turn it on while nothing is measured', () => {
    const { page } = open([]);
    expect(page.querySelector('[data-testid="profiler-off"]')?.textContent).toContain('profilerPage.offText');
    expect(page.querySelector('table')).toBeNull();
  });

  it('shares nothing out when no time was measured', () => {
    expect(profileRows([{ api: stat('boot', 0), parts: [] }])).toMatchObject([{ share: 0, kind: 'start' }]);
  });
});
