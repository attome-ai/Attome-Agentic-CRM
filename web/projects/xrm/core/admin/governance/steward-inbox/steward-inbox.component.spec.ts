import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MenuService } from '@attome/xrm/core/admin/data';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { StewardInboxComponent } from './steward-inbox.component';

const ITEMS = [
  { source: 'duplicate', id: 'd-1', entity: 'contact', record_id: 'r-1', related_id: 'r-2', detail: '0.95', field: null, since: '2026-12-01T08:00:00Z', due_at: '2026-12-03T08:00:00Z', link: '/xrm/admin/duplicates?type=contact' },
  { source: 'quality_issue', id: 'q-1', entity: 'account', record_id: 'r-3', related_id: null, detail: 'completeness', field: 'email', since: '2026-12-20T08:00:00Z', due_at: '2026-12-27T08:00:00Z', link: '/xrm/admin/data/quality?tab=problems&type=account' },
  { source: 'legal_hold', id: 'h-1', entity: 'contract', record_id: null, related_id: null, detail: 'Case 7', field: null, since: '2026-11-20T08:00:00Z', due_at: null, link: '/xrm/admin/data-protection/legal-holds?type=contract' },
];
const PAGES = [{ name: 'Duplicates', route: '/xrm/admin/duplicates' }, { name: 'Data quality', route: '/xrm/admin/data/quality' }];

describe('StewardInboxComponent (L3-T7)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(source?: string, items: unknown[] = ITEMS) {
    const api = {
      get: vi.fn((path: string, _query?: unknown) => of(path === '/api/v1/governance/inbox' ? { items, total: items.length, page: 1, page_size: 50 } : { fields: [], relationships: [] })),
      patch: vi.fn((..._: unknown[]) => of(null)),
    };
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: MenuService, useValue: { pages: () => PAGES } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(StewardInboxComponent);
    fixture.componentRef.setInput('source', source);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const rows = [...page.querySelectorAll('[data-testid="steward-inbox"] tbody tr')];
    return { api, navigate, page, rows, texts: rows.map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim()), click, settle };
  }

  it('says in words what waits, for which record and until when', async () => {
    const { rows, texts: [twice, empty, hold] } = await open();
    expect(twice).toContain('governanceInbox.source.duplicate');
    expect(twice).toContain('name of r-1');
    expect(twice).toContain('governanceInbox.alike 95% name of r-2');
    expect(twice).toContain('3 Dec 2026');
    expect(rows.map(row => !!row.querySelector('base-due-day base-status'))).toEqual([true, false, false]);
    expect(empty).toContain('dataQuality.problem.missing');
    // A hold covers every record of its type, and nobody has to do anything about it.
    expect(hold).toContain('governanceInbox.everyRecord');
    expect(hold).toContain('Case 7');
    expect(hold).toContain('—');
  });

  it('leads to the page that handles it, unless this person has no such page', async () => {
    const { rows } = await open();
    const link = (row: number) => rows[row].querySelector('[data-open]');
    expect(link(0)?.getAttribute('href')).toBe('/xrm/admin/duplicates?type=contact');
    expect(link(0)?.textContent).toContain('governanceInbox.openIn Duplicates');
    expect(link(1)?.getAttribute('href')).toBe('/xrm/admin/data/quality?tab=problems&type=account');
    expect(link(2)).toBeNull();
    expect(rows[2].querySelector('base-menu')).toBeNull();
  });

  it('says who may be waiting for access, to what and why, and leads whoever may answer to the requests', async () => {
    const asked = (more: object) => ({ source: 'access_request', entity: 'contact', record_id: null, related_id: null, since: '2026-12-23T08:00:00Z', due_at: '2026-12-25T08:00:00Z', link: '/xrm/admin/data/catalog?tab=requests', ...more });
    const { page, rows, texts: [field, type] } = await open(undefined, [asked({ id: 'a-1', field: 'email', detail: 'For the newsletter' }), asked({ id: 'a-2', field: null, detail: 'New in sales' })]);
    expect(page.querySelector('[data-source]')?.textContent).toContain('governanceInbox.source.access_request');
    expect(field).toContain('governanceInbox.source.access_request');
    expect(field).toContain('For the newsletter');
    expect(field.toLowerCase()).toContain('email');
    expect(field).not.toContain('dataQuality.problem.missing');
    expect(type).toContain('New in sales');
    expect(type).not.toContain('governanceInbox.everyRecord');
    // A steward answers them there although the page is not in their menu.
    expect(rows.map(row => row.querySelector('[data-open]')?.getAttribute('href'))).toEqual(['/xrm/admin/data/catalog?tab=requests', '/xrm/admin/data/catalog?tab=requests']);
  });

  it('settles a data quality problem right here', async () => {
    const { api, page, click } = await open();
    await click('[data-fixed]');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/data/quality/issues/q-1', { status: 'fixed', accepted_reason: null });
    expect(page.querySelector('[role="status"]')?.textContent).toContain('dataQuality.moved.fixed');
    expect(api.get.mock.calls.filter(([path]) => path === '/api/v1/governance/inbox')).toHaveLength(2);
  });

  it('shows one kind of work, chosen in the address', async () => {
    const { api, navigate, page, settle } = await open('duplicate');
    expect(api.get).toHaveBeenCalledWith('/api/v1/governance/inbox', { source: 'duplicate', page: 1, page_size: 50 });
    const kind = page.querySelector<HTMLSelectElement>('[data-source]')!;
    expect(kind.value).toBe('duplicate');
    kind.value = '';
    kind.dispatchEvent(new Event('change'));
    await settle();
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { source: null }, queryParamsHandling: 'merge' }));
  });

  it('says that nothing waits, and what would be listed', async () => {
    const { page } = await open(undefined, []);
    expect(page.textContent).toContain('governanceInbox.none');
    expect(page.textContent).toContain('governanceInbox.noneText');
  });
});
