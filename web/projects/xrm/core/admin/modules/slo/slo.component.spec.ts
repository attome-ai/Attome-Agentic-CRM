import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { type SloClass, SloComponent, allowed, effectiveTargets, roomLeft } from './slo.component';

const READ: SloClass = {
  id: 'S4', name_en: 'Record read', name_ar: 'قراءة سجل', kind: 'http', status: 'ok',
  target: { p50_ms: 10, p95_ms: 30, p99_ms: 60 }, override: null, budget_remaining: 0.8, error_ratio_30d: 0.0002,
};
const SIGN_IN: SloClass = {
  ...READ, id: 'S2', status: 'exhausted', target: { p50_ms: 150, p95_ms: 300, p99_ms: 500 },
  override: { p95_ms: 400, p99_ms: 700, row_version: 3, updated_by: 'u', updated_at: '2026-10-16T08:00:00Z' },
  budget_remaining: -1.5, error_ratio_30d: 0.0025,
};
const JOBS: SloClass = { ...READ, id: 'S10', status: 'unmeasured', target: null, budget_remaining: null, error_ratio_30d: null };

describe('SloComponent', () => {
  async function open() {
    const get = vi.fn((_: string) => of({ profile: 'solo', classes: [READ, SIGN_IN, JOBS] }));
    const put = vi.fn((_url: string, _body: unknown) => of({}));
    const del = vi.fn((_: string) => of(undefined));
    TestBed.configureTestingModule({ imports: [SloComponent], providers: pageProviders({ get, put, delete: del }) });
    const fixture = TestBed.createComponent(SloComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const rows = () => [...page.querySelectorAll('[data-testid="service-levels"] tbody tr')].map(row => row.textContent ?? '');
    const click = async (target: string) => { page.querySelector<HTMLElement>(target)?.click(); await settle(); };
    return { page, rows, click, get, put, del };
  }

  it('shows what is measured, and the rest on request', async () => {
    const { rows, click } = await open();
    expect(rows()).toHaveLength(2);
    for (const part of ['sloPage.status.ok', '80%', '30 ms', '60 ms']) expect(rows()[0]).toContain(part);
    for (const part of ['sloPage.status.exhausted', '0%', '0.25%', '400 ms', 'sloPage.own']) expect(rows()[1]).toContain(part);
    await click('[data-testid="show-all"]');
    expect(rows()).toHaveLength(3);
  });

  it('saves own targets with the version that was read, and goes back to the usual ones', async () => {
    const { page, click, put, del } = await open();
    await click('[data-change="S2"]');
    const field = page.querySelector<HTMLInputElement>('[data-testid="p95"]');
    expect([field?.min, field?.max, field?.value]).toEqual(['150', '900', '400']);
    if (field) field.value = '350';
    field?.dispatchEvent(new Event('input'));
    page.querySelector('#target-form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(put).toHaveBeenCalledWith('/api/v1/admin/slo/targets/S2', { p95_ms: 350, p99_ms: 700, row_version: 3 });
    await click('[data-change="S2"]');
    await click('[data-testid="use-usual"]');
    expect(del).toHaveBeenCalledWith('/api/v1/admin/slo/targets/S2');
  });

  it('never shows less than nothing left, and knows the range the server takes', () => {
    expect([READ, SIGN_IN, JOBS].map(roomLeft)).toEqual([0.8, 0, null]);
    expect([READ, SIGN_IN].map(effectiveTargets)).toEqual([{ p95: 30, p99: 60 }, { p95: 400, p99: 700 }]);
    expect(allowed(25)).toEqual({ min: 13, max: 75 });
  });
});
