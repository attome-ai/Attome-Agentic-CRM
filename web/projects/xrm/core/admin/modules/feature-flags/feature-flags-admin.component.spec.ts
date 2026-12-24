import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import type { FeatureFlagPolicy, FeatureFlagView } from '@attome/xrm/core/admin/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { FeatureFlagsAdminComponent, inForce, withReach } from './feature-flags-admin.component';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const policy = (over: Partial<FeatureFlagPolicy> = {}): FeatureFlagPolicy => ({ deployment: false, user_overrides: {}, role_overrides: {}, percentage: null, ...over });
const flag = (key: string, over: Partial<FeatureFlagPolicy> = {}, requires: string[] = []): FeatureFlagView =>
  ({ key, module: key.split('.')[0], description: `about ${key}`, default: false, requires, policy: policy(over) });

describe('who gets a feature', () => {
  it('reads nobody, a share and everyone', () => {
    expect([policy(), policy({ deployment: true }), policy({ deployment: true, percentage: 25 }), policy({ deployment: true, percentage: 0 })].map(one => inForce(one, NOW)))
      .toEqual([{ reach: 'nobody', share: 100 }, { reach: 'everyone', share: 100 }, { reach: 'share', share: 25 }, { reach: 'nobody', share: 0 }]);
  });

  it('lets the last planned change that is over count, and an answer given here win over it', () => {
    const planned = policy({ schedule: [{ at: '2026-11-01T00:00:00Z', deployment: true, percentage: 50 }, { at: '2026-10-01T00:00:00Z', deployment: true }, { at: '2027-01-01T00:00:00Z', deployment: true }] });
    expect(inForce(planned, NOW)).toEqual({ reach: 'share', share: 50 });
    const off = withReach(planned, 'nobody', 100, NOW);
    expect(inForce(off, NOW).reach).toBe('nobody');
    expect(off.schedule).toEqual([{ at: '2027-01-01T00:00:00Z', deployment: true }]);
  });
});

describe('FeatureFlagsAdminComponent', () => {
  const FLAGS = [
    flag('sales.deal_teams'), flag('sales.splits', {}, ['sales.deal_teams']),
    flag('scan.enabled', { deployment: true }), flag('scan.actions_enabled', { deployment: true, percentage: 10, user_overrides: { u1: true, u2: false }, team_overrides: { t1: true } }, ['scan.enabled']),
  ];

  async function open(yes = true) {
    const put = vi.fn((url: string, body: unknown) => of({ ...FLAGS[0], key: url, policy: body }));
    const confirm = vi.fn(async (_question: { message: string }) => yes);
    TestBed.configureTestingModule({
      imports: [FeatureFlagsAdminComponent],
      providers: [
        ...pageProviders({ get: (url: string) => url.endsWith('/admin/features') ? of({ items: FLAGS }) : of({ flags: {}, items: [], fields: [], relationships: [] }), put, getAllPages: () => of([]) }),
        { provide: DialogService, useValue: { confirm } },
      ],
    });
    const fixture = TestBed.createComponent(FeatureFlagsAdminComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const page = fixture.nativeElement as HTMLElement;
    const click = async (selector: string) => { page.querySelector<HTMLElement>(selector)?.click(); await settle(); await settle(); };
    return { page, click, settle, put, confirm };
  }

  it('says who has each feature, and what one still waits for', async () => {
    const { page } = await open();
    const who = (key: string) => page.querySelector(`[data-who="${key}"]`)?.textContent;
    expect([who('sales.splits'), who('scan.enabled'), who('scan.actions_enabled')])
      .toEqual([expect.stringContaining('featureFlags.has.nobody'), expect.stringContaining('featureFlags.has.everyone'), expect.stringContaining('featureFlags.shareAnd 1 1 10')]);
    // A feature Attome has no words for speaks for itself.
    expect(page.textContent).toContain('about sales.splits');
  });

  it('switches on what a feature builds on first, once somebody agreed', async () => {
    const { click, put, confirm } = await open();
    await click('[data-switch="sales.splits"]');
    expect(confirm.mock.calls[0][0].message).toContain('featureFlags.needsText');
    expect(put.mock.calls.map(([url]) => url)).toEqual(['/api/v1/admin/features/sales.deal_teams', '/api/v1/admin/features/sales.splits']);
    expect(put.mock.calls[1][1]).toEqual(policy({ deployment: true }));
  });

  it('says what stops too before it switches one off, and does nothing on no', async () => {
    const { page, click, put, confirm } = await open(false);
    await click('[data-switch="scan.enabled"]');
    expect(confirm.mock.calls[0][0].message).toContain('featureFlags.stopText');
    expect(put).not.toHaveBeenCalled();
    expect(page.querySelector<HTMLInputElement>('[data-switch="scan.enabled"]')?.checked).toBe(true);
  });

  it('gives a feature to a share of the people and keeps every rule it has no field for', async () => {
    const { page, click, settle, put } = await open();
    await click('[data-who="scan.actions_enabled"]');
    for (const note of ['featureFlags.never 1 1', 'featureFlags.groups']) expect(page.textContent).toContain(note);
    const share = page.querySelector<HTMLInputElement>('[data-testid="share"]')!;
    share.value = '40';
    share.dispatchEvent(new Event('input'));
    page.querySelector('#who-gets-it')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    await settle();
    expect(put).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/features/scan.actions_enabled',
      { deployment: true, percentage: 40, user_overrides: { u1: true, u2: false }, role_overrides: {}, team_overrides: { t1: true } });
    expect(page.querySelector('dialog, [role="dialog"]')?.textContent ?? '').not.toContain('featureFlags.groups');
  });
});
