import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { MaintenanceComponent, type MaintenanceWindow, stateOf, windowProblem } from './maintenance.component';

const NOW = '2026-10-28T08:00:00Z';
const PLANNED: MaintenanceWindow = {
  id: 'w1', title_en: 'Database upgrade', title_ar: 'ترقية قاعدة البيانات', components: ['records'], starts_at: '2026-10-29T20:00:00Z', ends_at: '2026-10-29T21:00:00Z',
  audience: 'public', cancelled_at: null, row_version: 3,
};
const OVER: MaintenanceWindow = { ...PLANNED, id: 'w2', starts_at: '2026-10-20T20:00:00Z', ends_at: '2026-10-20T21:00:00Z' };

describe('MaintenanceComponent (AB11-T9)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) }); });
  afterEach(() => { vi.useRealTimers(); });

  async function open(mayPlan = true) {
    const get = vi.fn((url: string, _query?: unknown) => of(url === '/api/v1/ops/status'
      ? { components: [{ key: 'records', name_en: 'Records', name_ar: 'السجلات' }] } : { items: [PLANNED, OVER] }));
    const post = vi.fn((_url: string, _body: unknown, _options?: unknown) => of({}));
    const patch = vi.fn((_url: string, _body: unknown, _version?: number) => of({}));
    const confirm = vi.fn(async () => true);
    TestBed.configureTestingModule({
      imports: [MaintenanceComponent],
      providers: [
        ...pageProviders({ get, post, patch }),
        { provide: DialogService, useValue: { confirm } },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => mayPlan } },
      ],
    });
    const fixture = TestBed.createComponent(MaintenanceComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); };
    const write = async (name: string, value: string) => {
      const field = page.querySelector<HTMLInputElement>(`[data-testid="${name}"]`);
      if (field) field.value = value;
      field?.dispatchEvent(new Event('input'));
      await settle();
    };
    const send = async () => { page.querySelector('#window-form')?.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    return { page, click, write, send, get, post, patch, confirm };
  }

  // regression: only the next 30 days were read, so a window planned later was gone once it was saved.
  it('shows the last month and the year ahead', async () => {
    const { page, get } = await open();
    expect(get).toHaveBeenCalledWith('/api/v1/ops/maintenance', { from: '2026-09-28T08:00:00.000Z', to: '2027-10-28T08:00:00.000Z' });
    const rows = [...page.querySelectorAll('[data-testid="om-list"] tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['Database upgrade', 'Records', 'ops.status.window.planned']) expect(rows[0]).toContain(part);
    expect(rows[1]).toContain('ops.status.window.over');
    expect(page.querySelectorAll('[data-cancel]')).toHaveLength(1);
  });

  it('plans one, and says what is missing', async () => {
    const { page, click, write, send, post } = await open();
    await click('[data-testid="om-new"]');
    await write('om-title-en', 'New disks');
    await write('om-title-ar', 'أقراص جديدة');
    await write('om-starts', '2026-11-02T20:00');
    await write('om-ends', '2026-11-02T19:00');
    await send();
    expect(page.querySelector('[data-testid="om-problem"]')?.textContent).toContain('ops.status.endAfterStart');
    await write('om-ends', '2026-11-02T21:30');
    await send();
    expect(post).toHaveBeenCalledWith('/api/v1/ops/maintenance', {
      title_en: 'New disks', title_ar: 'أقراص جديدة', starts_at: '2026-11-02T20:00:00.000Z', ends_at: '2026-11-02T21:30:00.000Z', audience: 'public', components: [],
    });
  });

  it('changes and cancels one with the version that was shown', async () => {
    const { page, click, write, send, post, patch, confirm } = await open();
    await click('[data-change="w1"]');
    expect(page.querySelector<HTMLInputElement>('[data-testid="om-starts"]')?.value).toBe('2026-10-29T20:00');
    await write('om-ends', '2026-10-29T22:00');
    await send();
    expect(patch).toHaveBeenCalledWith('/api/v1/ops/maintenance/w1', expect.objectContaining({ ends_at: '2026-10-29T22:00:00.000Z', components: ['records'] }), 3);
    await click('[data-cancel="w1"]');
    expect(confirm).toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith('/api/v1/ops/maintenance/w1/cancel', {}, { ifMatch: 3 });
  });

  it('only shows it to those who may not plan', async () => {
    const { page } = await open(false);
    for (const target of ['[data-testid="om-new"]', '[data-cancel]', '[data-change]']) expect(page.querySelector(target)).toBeNull();
  });

  it('needs both titles, both times, an end after the start and a start to come', () => {
    const now = Date.parse(NOW);
    expect(windowProblem('Upgrade', '', PLANNED.starts_at, PLANNED.ends_at, now)).toBe('ops.status.bothTitles');
    expect(windowProblem('Upgrade', 'ترقية', null, PLANNED.ends_at, now)).toBe('ops.status.needTimes');
    expect(windowProblem('Upgrade', 'ترقية', PLANNED.ends_at, PLANNED.starts_at, now)).toBe('ops.status.endAfterStart');
    expect(windowProblem('Upgrade', 'ترقية', OVER.starts_at, OVER.ends_at, now)).toBe('ops.status.startInFuture');
    expect(windowProblem('Upgrade', 'ترقية', PLANNED.starts_at, PLANNED.ends_at, now)).toBeNull();
    expect([PLANNED, OVER, { ...PLANNED, starts_at: NOW }, { ...PLANNED, cancelled_at: NOW }].map(one => stateOf(one, now))).toEqual(['planned', 'over', 'running', 'cancelled']);
  });
});
