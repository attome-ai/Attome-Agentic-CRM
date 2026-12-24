import { TestBed } from '@angular/core/testing';
import { type ApiKeyUsageRow, ApiUsageService, MAX_KEY_QUOTA } from '@attome/xrm/core/admin/data';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { ApiUsageComponent, parseQuota } from './api-usage.component';

const key = (part: Partial<ApiKeyUsageRow> = {}): ApiKeyUsageRow => ({
  id: 'k1', name: 'ERP sync', public_key: 'atk_pub_1', owner_id: 'u1', owner_name: 'Huda', is_active: true, expires_at: null, last_used_at: null, requests_per_minute: null, total_requests: 1200, ...part,
});

describe('parseQuota (S10-T1)', () => {
  it('takes a whole number in range, or nothing', () => {
    expect([parseQuota(''), parseQuota(' 60 '), parseQuota(String(MAX_KEY_QUOTA))]).toEqual([{ ok: true, value: null }, { ok: true, value: 60 }, { ok: true, value: MAX_KEY_QUOTA }]);
    expect(['0', '1.5', '-3', 'many', String(MAX_KEY_QUOTA + 1)].map(text => parseQuota(text).ok)).toEqual([false, false, false, false, false]);
  });
});

describe('ApiUsageComponent (S10-T1)', () => {
  let svc: Record<'keys' | 'summary' | 'setQuota', ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    svc = {
      keys: vi.fn(() => of({ items: [key(), key({ id: 'k2', name: 'Old', is_active: false, owner_name: null, requests_per_minute: 30 })], total: 2, page: 1, page_size: 50 })),
      summary: vi.fn(() => of({ items: [
        { method: 'GET', route_template: '/api/v1/{entity}', identity_kind: 'api_key', identity_label: 'k1', total_requests: 900 },
        { method: 'POST', route_template: '/api/v1/query/execute', identity_kind: 'user', identity_label: 'u-77', total_requests: 4 },
      ], total: 2, page: 1, page_size: 50 })),
      setQuota: vi.fn((id: string, limit: number | null) => of({ id, requests_per_minute: limit })),
    };
    TestBed.configureTestingModule({ imports: [ApiUsageComponent], providers: [...pageProviders({}), { provide: ApiUsageService, useValue: svc }] });
  });

  async function render() {
    const fixture = TestBed.createComponent(ApiUsageComponent);
    const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const root: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const write = async (selector: string, value: string, event = 'input') => { const box = root.querySelector<HTMLInputElement>(selector)!; box.value = value; box.dispatchEvent(new Event(event)); await settle(); };
    return { root, press, write };
  }

  it('lists the keys with their limits, and names who asked', async () => {
    const { root } = await render();
    expect(svc.keys).toHaveBeenCalledWith(7, 1, 50);
    const [erp, old] = [...root.querySelectorAll('[data-testid="api-keys"] tbody tr')].map(row => row.textContent);
    expect(erp).toContain('apiUsage.noQuota');
    expect(old).toContain('apiUsage.aMinute 30');
    expect(old).toContain('apiUsage.ownerGone');
    // A key that is revoked needs no limit.
    expect(root.querySelector('[data-limit="k2"]')).toBeNull();
    const routes = root.querySelector('[data-testid="api-routes"]')!.textContent;
    expect(routes).toContain('ERP sync');
    // regression: a person who asked stood there by their id.
    expect(routes).toContain('apiUsage.kinds.user');
    expect(routes).not.toContain('u-77');
  });

  it('sets a limit, takes it away, and refuses what is none', async () => {
    const { root, press, write } = await render();
    await press('[data-limit="k1"]');
    await write('[data-testid="key-limit-value"]', 'abc');
    await press('[data-testid="key-limit-save"]');
    expect(svc.setQuota).not.toHaveBeenCalled();
    expect(root.querySelector('dialog [role="alert"]')?.textContent).toContain('apiUsage.invalidQuota 100,000');
    await write('[data-testid="key-limit-value"]', '120');
    await press('[data-testid="key-limit-save"]');
    expect(svc.setQuota).toHaveBeenCalledWith('k1', 120);
    expect(root.querySelector('[role="status"]')?.textContent).toContain('apiUsage.quotaSaved ERP sync');
    await press('[data-limit="k1"]');
    await press('[data-testid="key-limit-save"]');
    expect(svc.setQuota).toHaveBeenLastCalledWith('k1', null);
  });

  it('asks again for another period', async () => {
    const { write } = await render();
    await write('[data-testid="usage-window"]', '30', 'change');
    expect(svc.keys).toHaveBeenLastCalledWith(30, 1, 50);
    expect(svc.summary).toHaveBeenLastCalledWith(30);
  });
});
