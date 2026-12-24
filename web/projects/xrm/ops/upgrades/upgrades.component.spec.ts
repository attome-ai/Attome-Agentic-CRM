import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { type Upgrade, activeImpact, rollbackState } from './upgrade-detail.component';
import { UpgradesComponent } from './upgrades.component';

const NEWEST: Upgrade = {
  id: 'up-1', from_version: '2.3.0', to_version: '2.4.0', started_by: 'u-1', started_at: '2026-10-01T00:00:00Z', finished_at: '2026-10-01T00:20:00Z',
  status: 'verified', safety_point: 'pre-2.4.0-20261001', verification_evidence_id: 'ev-1', contract_applied_at: null, row_version: 2,
  check_report: {
    findings: [{ check: 'version_path', verdict: 'pass', detail: '' }, { check: 'disk', verdict: 'warn', detail: 'free space is tight' }],
    previous_binary: '/opt/attome/attome-2.3.0',
    impact: [
      { module: 'sales', en: 'Quotes gain a validity date.', ar: 'تحمل عروض الأسعار تاريخ صلاحية.' },
      { module: 'grc', en: 'Risk scores move to 5 x 5.', ar: 'تصبح درجات المخاطر 5 × 5.' },
      { module: 'platform', en: 'Faster list pages.', ar: 'صفحات قوائم أسرع.' },
    ],
    rehearsal: {
      old_binary: { ok: false, detail: 'the 2.3 binary refused the new schema' },
      customer_tests: { passed: 4, failed: 1, failures: ['discount_cap'] },
      conflicts: [{ object: 'view:account_list', detail: 'changed in both' }],
    },
  },
};
const FIRST: Upgrade = { ...NEWEST, id: 'up-0', from_version: null, to_version: '2.3.0', status: 'rolled_back', check_report: null, verification_evidence_id: null };
const MODULES = { modules: [{ name: 'sales', enabled: true }, { name: 'grc', enabled: false }] };

describe('UpgradesComponent (AB8-T8)', () => {
  async function open({ arabic = false, modules = MODULES as typeof MODULES | null } = {}) {
    const get = vi.fn((url: string, _query?: unknown) => url === '/api/v1/admin/license/modules'
      ? modules ? of(modules) : throwError(() => new Error('forbidden'))
      : of({ items: [NEWEST, FIRST], total: 2, page: 1, page_size: 20 }));
    TestBed.configureTestingModule({ imports: [UpgradesComponent], providers: pageProviders({ get }) });
    if (arabic) vi.spyOn(TestBed.inject(LangService), 'current').mockReturnValue('ar');
    const fixture = TestBed.createComponent(UpgradesComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const show = async (id: string) => { page.querySelector<HTMLElement>(`[data-upgrade="${id}"]`)?.click(); await settle(); };
    const text = (id: string) => page.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
    const impact = () => [...page.querySelectorAll('[data-testid="ud-impact-item"]')].map(item => item.textContent ?? '');
    return { page, show, text, impact, get };
  }

  it('lists every upgrade with who ran it', async () => {
    const { page, get } = await open();
    expect(get).toHaveBeenCalledWith('/api/v1/ops/upgrades', { page: '1', page_size: '20' });
    const rows = [...page.querySelectorAll('[data-testid="up-history"] tbody tr')].map(row => row.textContent ?? '');
    for (const part of ['ops.upgrades.fromTo 2.3.0 2.4.0', 'ops.upgrades.status.verified', 'name of u-1']) expect(rows[0]).toContain(part);
    expect(rows[1]).toContain('2.3.0');
  });

  it('opens one: its checks, its rehearsal, its evidence and whether it can be taken back', async () => {
    const { page, show, text } = await open();
    await show('up-1');
    expect(page.querySelectorAll('[data-testid="ud-finding"]')).toHaveLength(2);
    expect(page.querySelector('[data-testid="ud-evidence"]')?.getAttribute('href')).toBe('/xrm/ops/drills/ev-1');
    expect(text('ud-took')).toBe('20 mins');
    expect(text('ud-rollback')).toBe('ops.upgrades.rollbackState.open');
    for (const part of ['the 2.3 binary refused the new schema', 'ops.upgrades.verdict.fail']) expect(text('ud-old-binary')).toContain(part);
    for (const part of ['discount_cap', 'ops.upgrades.testsPassed 4 5']) expect(text('ud-customer-tests')).toContain(part);
    expect(text('ud-conflicts')).toContain('view:account_list');
  });

  it('says nothing about a rehearsal that was never recorded', async () => {
    const { show, text } = await open();
    await show('up-0');
    expect(text('ud-old-binary')).toBeNull();
    expect(text('ud-rollback')).toBe('ops.upgrades.rollbackState.done');
  });

  it('tells what changed for the modules in use only', async () => {
    const { show, impact } = await open();
    await show('up-1');
    expect(impact()).toHaveLength(2);
    expect(impact().join(' ')).toMatch(/Quotes gain a validity date\..*Faster list pages\./);
  });

  it('keeps what changed for everybody when the modules cannot be read, and speaks Arabic', async () => {
    const { show, impact } = await open({ arabic: true, modules: null });
    await show('up-1');
    expect(impact()).toHaveLength(1);
    expect(impact()[0]).toContain('صفحات قوائم أسرع.');
  });

  it('knows when an upgrade can still be taken back', () => {
    expect(rollbackState(NEWEST)).toBe('open');
    expect(rollbackState({ ...NEWEST, contract_applied_at: '2026-10-20T00:00:00Z' })).toBe('closed');
    expect(rollbackState({ ...NEWEST, status: 'rolled_back' })).toBe('done');
    expect(rollbackState({ ...NEWEST, check_report: null })).toBe('none');
  });

  it('falls back to English where a release wrote no Arabic', () => {
    expect(activeImpact([{ module: 'sales', en: 'Only English.', ar: '' }], new Set(['sales']), 'ar')).toEqual([{ module: 'sales', text: 'Only English.' }]);
  });
});
