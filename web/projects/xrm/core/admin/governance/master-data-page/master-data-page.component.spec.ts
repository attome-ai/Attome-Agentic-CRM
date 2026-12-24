import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { MasterDataPageComponent } from './master-data-page.component';

const TWO = [{ entity: 'account', source_systems: ['crm', 'erp'], may_act: true }, { entity: 'vendor', source_systems: ['erp'], may_act: true }];
const HELD = [
  { entity: 'account', id: 'h-1', source_system: 'erp', external_id: 'E-7', received_at: '2026-10-22T08:00:00Z', held_reason: 'phone is not valid' },
  { entity: 'vendor', id: 'h-2', source_system: 'erp', external_id: 'V-3', received_at: '2026-10-21T08:00:00Z', held_reason: 'name is required' },
];

async function open(types: unknown[] = TWO, held: unknown[] = HELD) {
  const api = {
    get: vi.fn((path: string, _query?: unknown) => of<unknown>(
      path === '/api/v1/master/entities' ? { items: types } : path === '/api/v1/master/held' ? { items: held, total: held.length } : path.endsWith('/xref') ? { golden_id: 'a-1', status: 'attached' } : { items: [] })),
    getAllPages: vi.fn(() => of([])), post: vi.fn((_path: string, _body?: unknown) => of<unknown>(null)),
  };
  TestBed.configureTestingModule({ providers: pageProviders(api) });
  const fixture = TestBed.createComponent(MasterDataPageComponent);
  const settle = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
  await settle();
  const page = fixture.nativeElement as HTMLElement;
  const at = <T extends HTMLElement>(selector: string) => page.querySelector<T>(selector)!;
  const click = async (selector: string) => { at(selector).click(); await settle(); };
  const type = async (selector: string, text: string) => {
    const box = at<HTMLInputElement>(selector);
    box.value = text;
    box.dispatchEvent(new Event('input'));
    await settle();
  };
  const submit = async (selector: string) => { at(selector).dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
  const pick = async (testId: string, value: string) => {
    await click(`input[data-testid="${testId}"], [data-testid="${testId}"] input`);
    await click(`[role="option"][data-value="${value}"]`);
  };
  return { api, page, at, click, type, submit, pick, settle };
}

describe('MasterDataPageComponent (L1-T9)', () => {
  it('says what master data is for while no record type uses it', async () => {
    const { page, at } = await open([]);
    expect(page.textContent).toContain('masterPage.noneText');
    expect(at('base-message a').getAttribute('href')).toBe('/xrm/admin/governance-domains');
    expect(page.querySelector('[data-testid="find-form"]')).toBeNull();
  });

  it('finds a record by its number elsewhere, choosing among the systems that send that record type', async () => {
    const { api, page, at, type, submit, pick } = await open();
    expect(at<HTMLButtonElement>('[data-testid="find-go"]').disabled).toBe(true);
    await pick('find-type', 'account');
    await pick('find-system', 'crm');
    await type('[data-testid="find-number"]', ' C-1 ');
    await submit('[data-testid="find-form"]');
    expect(api.get).toHaveBeenCalledWith('/api/v1/master/account/xref', { system: 'crm', external_id: 'C-1' });
    expect(at('[data-testid="find-found"]').textContent).toContain('masterPage.found C-1 crm');
    expect(at('[data-testid="find-found"] a').getAttribute('href')).toContain('a-1');

    api.get.mockImplementation((path: string) => path.endsWith('/xref') ? throwError(() => ({ status: 404, kind: 'not_found' })) : of({ items: [] }));
    await submit('[data-testid="find-form"]');
    expect(page.querySelector('[data-testid="find-found"]')).toBeNull();
    expect(at('[data-testid="find-none"]').textContent).toContain('masterPage.notFound C-1 crm');
  });

  it('chooses the only record type and its only system by itself', async () => {
    const { api, type, submit } = await open([TWO[1]]);
    await type('[data-testid="find-number"]', 'V-9');
    await submit('[data-testid="find-form"]');
    expect(api.get).toHaveBeenCalledWith('/api/v1/master/vendor/xref', { system: 'erp', external_id: 'V-9' });
  });

  it('lists what waits with what is wrong, and checks one again', async () => {
    const { api, page, click } = await open();
    const rows = [...page.querySelectorAll('[data-testid="held"] tbody tr')].map(row => row.textContent);
    expect(rows[0]).toContain('account');
    expect(rows[0]).toContain('phone is not valid');
    await click('[data-testid="held"] tbody tr:first-child [data-again]');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/master/account/contributions/h-1/release', {});
    expect(page.querySelector('[role="status"]')?.textContent).toContain('masterPage.taken E-7 erp');
  });

  it('refuses one only with a reason', async () => {
    const { api, page, at, click, type, submit } = await open();
    await click('[data-testid="held"] tbody tr:last-child [data-refuse]');
    expect(at<HTMLButtonElement>('[data-testid="refuse-go"]').disabled).toBe(true);
    await submit('#refuse-form');
    expect(api.post).not.toHaveBeenCalled();
    await type('[data-testid="refuse-reason"]', 'a second copy of V-2');
    await submit('#refuse-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/master/vendor/contributions/h-2/reject', { reason: 'a second copy of V-2' });
    expect(page.querySelector('#refuse-form')).toBeNull();
  });

  it('keeps the question open when the server refuses', async () => {
    const { api, page, click, type, submit } = await open();
    api.post.mockReturnValueOnce(throwError(() => ({ status: 409, kind: 'conflict' })));
    await click('[data-testid="held"] tbody tr:first-child [data-refuse]');
    await type('[data-testid="refuse-reason"]', 'why');
    await submit('#refuse-form');
    expect(page.querySelector('#refuse-form [role="alert"]')?.textContent).toContain('words for the error');
  });
});
