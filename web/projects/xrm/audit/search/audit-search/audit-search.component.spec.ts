import { TestBed } from '@angular/core/testing';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { AuditSearchComponent } from './audit-search.component';
import { SAVED_SEARCHES_KEY } from './saved-searches';

const NOBODY = '00000000-0000-0000-0000-000000000000';
const event = (id: string, over: object = {}) => ({
  id, created_at: '2026-12-24T08:00:00Z', organization_ref: 'o1', category: 1, entity_name: 'account', record_id: 'a1', operation: 1, user_id: 'u1',
  user_name: '', user_email: 'maha@example.com', changed_on: '2026-12-24T08:00:00Z', correlation_id: null, event_name: null, ...over,
});
const EVENTS = [event('e1'), event('e2', { user_id: NOBODY, user_email: '', operation: 9, entity_name: null, record_id: null, event_name: 'login_password' })];

function setUp() {
  const asked: [string, unknown][] = [];
  const sent: [string, unknown][] = [];
  const api = {
    get: vi.fn((path: string, query?: unknown) => { asked.push([path, query]); return of(path.endsWith('/audit/search') ? { items: EVENTS, total: 120, page: 1, page_size: 50 } : { items: [], fields: [], attributes: [] }); }),
    getAllPages: vi.fn(() => of([{ id: 't1', logicalname: 'account', name: 'Company' }])),
    post: vi.fn((path: string, body?: unknown) => { sent.push([path, body]); return of({ events: [], proofs: [] }); }),
  };
  TestBed.configureTestingModule({ providers: pageProviders(api) });
  const last = () => asked.filter(([path]) => path.endsWith('/audit/search')).at(-1)?.[1];
  return { last, sent };
}

describe('the audit search', () => {
  beforeEach(() => localStorage.removeItem(SAVED_SEARCHES_KEY));
  afterEach(() => { localStorage.removeItem(SAVED_SEARCHES_KEY); vi.unstubAllGlobals(); });

  it('lists what was done in words, by whom and about which record', async () => {
    const { last } = setUp();
    const page = await openInTest(AuditSearchComponent);
    expect(last()).toEqual({ page: '1', page_size: '50' });
    const [first, second] = page.rows('audit-events');
    expect(first).toMatch(/name of u1.*maha@example\.com.*name of a1.*account/);
    expect(second).toMatch(/auditSearch\.system.*Signed in with a password.*login_password/);
    expect(page.find<HTMLAnchorElement>('[data-testid="audit-events"] tbody a[href*="/account/"]').getAttribute('href')).toBe('/xrm/entity/account/form?id=a1');
  });

  it('keeps what is looked for in the address, from the first moment of a day to the last', async () => {
    const { last } = setUp();
    const page = await openInTest(AuditSearchComponent, { person: 'u1', type: 'account', record: 'a1', action: 'hard_delete', from: '2026-12-01', to: '2026-12-24' });
    expect(last()).toEqual({
      user_id: 'u1', entity_name: 'account', record_id: 'a1', operation: '3', date_from: '2026-12-01T00:00:00.000Z', date_to: '2026-12-25T00:00:00.000Z', page: '1', page_size: '50',
    });
    page.part(TypePickerComponent).value.set('lead');
    await page.settle();
    // Another record type has other records and fields.
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { type: 'lead', record: null, field: null }, queryParamsHandling: 'merge' }));
    await page.press('[data-clear]');
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: {}, queryParamsHandling: 'replace' }));
  });

  it('asks for a record only once its type is known', async () => {
    setUp();
    const page = await openInTest(AuditSearchComponent);
    expect(page.has('xrm-field-picker')).toBe(false);
    expect(page.page.querySelectorAll('xrm-record-picker')).toHaveLength(1);
    await page.give({ type: 'account' });
    expect(page.page.querySelectorAll('xrm-record-picker')).toHaveLength(2);
    expect(page.has('xrm-field-picker')).toBe(true);
  });

  it('goes from one event to everything else by that person, or about that record', async () => {
    setUp();
    const page = await openInTest(AuditSearchComponent, { from: '2026-12-01' });
    await page.press('[data-testid="audit-events"] tbody tr base-menu button');
    await page.press('[data-by="u1"]');
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { person: 'u1' }, queryParamsHandling: 'replace' }));
    await page.press('[data-about="a1"]');
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { type: 'account', record: 'a1' }, queryParamsHandling: 'replace' }));
  });

  it('keeps a search under a name, opens it again and forgets it', async () => {
    setUp();
    const page = await openInTest(AuditSearchComponent, { type: 'account', from: '2026-12-01' });
    await page.press('[data-keep]');
    page.find<HTMLInputElement>('[data-name]').value = ' Companies ';
    await page.submit('#keep-search');
    expect(JSON.parse(localStorage.getItem(SAVED_SEARCHES_KEY) ?? '')).toEqual([{ name: 'Companies', wanted: { type: 'account', from: '2026-12-01' } }]);
    await page.press('[data-saved="Companies"]');
    expect(page.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { type: 'account', from: '2026-12-01' }, queryParamsHandling: 'replace' }));
    await page.press('[data-forget="Companies"]');
    expect(page.has('[data-saved]')).toBe(false);
    expect(localStorage.getItem(SAVED_SEARCHES_KEY)).toBe('[]');
  });

  it('is downloaded as it was searched', async () => {
    setUp();
    const page = await openInTest(AuditSearchComponent, { type: 'account', from: '2026-12-01' });
    const address = page.find<HTMLAnchorElement>('[data-format="cef"]').getAttribute('href');
    expect(address).toBe('/api/v1/admin/audit/export?entity_name=account&from=2026-12-01T00%3A00%3A00.000Z&format=cef');
  });

  it('proves some days or one record, and asks for them first', async () => {
    const { sent } = setUp();
    const made = vi.fn(() => 'blob:pack');
    Object.assign(URL, { createObjectURL: made, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const page = await openInTest(AuditSearchComponent, { from: '2026-12-01' });
    await page.press('[data-evidence]');
    expect(page.has('[data-get]')).toBe(false);
    await page.give({ from: '2026-12-01', to: '2026-12-24' });
    expect(page.text('.facts')).toContain('auditSearch.evidence.days');
    await page.press('[data-get]');
    expect(sent).toEqual([['/api/v1/admin/audit/evidence-packs', { from: '2026-12-01T00:00:00.000Z', to: '2026-12-25T00:00:00.000Z' }]]);
    expect(made).toHaveBeenCalled();
    expect(page.has('[data-testid="evidence-pack"]')).toBe(false);
    await page.give({ type: 'account', record: 'a1' });
    await page.press('[data-evidence]');
    await page.press('[data-get]');
    expect(sent[1][1]).toEqual({ entity_name: 'account', record_id: 'a1' });
    click.mockRestore();
  });
});
