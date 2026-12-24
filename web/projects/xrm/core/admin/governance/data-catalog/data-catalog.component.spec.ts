import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AccessService } from '@attome/xrm/core/access/data';
import { MenuService } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { DataCatalogComponent } from './data-catalog.component';

const ASSETS = '/api/v1/catalog/assets';
const REQUESTS = '/api/v1/catalog/access-requests';
const asset = (id: string, kind: string, ref: string, more: object = {}) => ({
  id, kind, ref, parent_ref: null, name_en: `Name of ${ref}`, name_ar: null, description_en: null, description_ar: null, description_status: 'missing',
  domain_ref: null, label: null, node: null, row_version: 0, updated_at: '2026-12-20T08:00:00Z', ...more,
});
const ITEMS = [
  asset('a-1', 'entity', 'contact', { domain_ref: 'd-1', description_en: 'People we talk to.' }),
  asset('a-2', 'attribute', 'contact.email', { parent_ref: 'contact', domain_ref: 'd-1', label: 'personal' }),
  asset('a-3', 'agent_tool', 'email.send'),
];
const FACETS = {
  kind: [{ value: 'attribute', name: null, count: 2976 }, { value: 'entity', name: null, count: 346 }],
  domain: [{ value: 'd-1', name: 'Customers', count: 2 }],
  label: [{ value: 'personal', name: null, count: 1 }, { value: 'secret', name: null, count: 1 }],
};
type Inputs = Partial<Record<'id' | 'entity' | 'tab' | 'q' | 'kind' | 'domain' | 'label', string>>;

describe('DataCatalogComponent (L4-T1)', () => {
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(inputs: Inputs = {}, { rights = ['metadata.read'], waiting = 0, items = ITEMS as unknown[], answers = {} as Record<string, unknown> } = {}) {
    const api = {
      get: vi.fn((path: string, _query?: Record<string, unknown>) => {
        if (path in answers) return answers[path] as object;
        if (path === ASSETS) return of({ items, total: items.length, page: 1, page_size: 50, facets: items.length ? FACETS : { kind: [], domain: [], label: [] } });
        if (path === REQUESTS) return of({ items: [], total: waiting, page: 1, page_size: 1 });
        return of({ items: [], total: 0, page: 1, page_size: 50, fields: [], relationships: [] });
      }),
    };
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders(api), { provide: MenuService, useValue: { offers: () => true } },
        { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (key: string) => rights.includes(key) } },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(DataCatalogComponent);
    const give = async (all: Inputs): Promise<void> => { for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value); await settle(); };
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    await give(inputs);
    const text = (selector: string) => (page.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rows = () => [...page.querySelectorAll('[data-testid="catalog"] tbody tr')].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    const searches = () => api.get.mock.calls.filter(([path]) => path === ASSETS).map(([, query]) => query);
    return { api, navigate, page, give, settle, text, rows, searches };
  }

  it('lists what there is, with what each thing is and belongs to', async () => {
    const { page, rows } = await open();
    const [type, field, action] = rows();
    expect(type).toContain('Name of contact');
    expect(type).toContain('People we talk to.');
    expect(type).toContain('dataCatalog.kind.entity');
    expect(type).toContain('Customers');
    expect(field).toContain('contact');
    expect(field).toContain('sensitivity.personal');
    // An action of the assistant is known to people by its words, not by its code.
    expect(action).toContain('Send email');
    expect(action).not.toContain('email.send');
    expect(page.querySelector('[data-testid="catalog"] a')?.getAttribute('href')).toBe('/xrm/admin/data/catalog?id=a-1');
  });

  it('counts what each choice would leave, and keeps the chosen one', async () => {
    const { page, navigate, searches } = await open({ kind: 'attribute', label: 'health', q: 'mail' });
    expect(searches()).toEqual([{ q: 'mail', kind: 'attribute', domain: null, label: 'health', page: 1, page_size: 50, locale: 'en-GB' }]);
    const options = (key: string) => [...page.querySelectorAll<HTMLOptionElement>(`[data-narrow="${key}"] option`)].map(one => `${one.selected ? '*' : ''}${one.textContent}`.trim());
    expect(options('kind')).toEqual(['dataCatalog.every.kind', 'dataCatalog.kind.entity (346)', '*dataCatalog.kind.attribute (2,976)']);
    expect(options('domain')).toEqual(['*dataCatalog.every.domain', 'Customers (2)']);
    expect(options('label')).toEqual(['dataCatalog.every.label', 'sensitivity.secret (1)', '*sensitivity.health (0)', 'sensitivity.personal (1)']);
    const kind = page.querySelector<HTMLSelectElement>('[data-narrow="kind"]')!;
    kind.value = '';
    kind.dispatchEvent(new Event('change'));
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { kind: null }, queryParamsHandling: 'merge', replaceUrl: false }));
  });

  it('searches once the typing pauses, and never takes letters back', async () => {
    const { page, navigate, give, settle, searches } = await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const field = page.querySelector<HTMLInputElement>('[data-search]')!;
    const type = (text: string): void => { field.value = text; field.dispatchEvent(new Event('input')); };
    type('em');
    type('ema');
    vi.advanceTimersByTime(300);
    expect(navigate).toHaveBeenCalledExactlyOnceWith([], expect.objectContaining({ queryParams: { q: 'ema' }, replaceUrl: true }));
    type('email');
    vi.useRealTimers();
    await give({ q: 'ema' });
    expect(field.value).toBe('email');
    expect(searches().at(-1)).toMatchObject({ q: 'ema' });
    // The way back in the browser brings the earlier words again.
    await give({ q: 'phone' });
    await settle();
    expect(field.value).toBe('phone');
  });

  it('offers a way out of a search without a result', async () => {
    const { page, navigate, text } = await open({ q: 'zzz' }, { items: [] });
    expect(text('base-data-table')).toContain('ui.nothingFound');
    page.querySelector<HTMLElement>('[data-clear]')!.click();
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { q: null, kind: null, domain: null, label: null } }));
  });

  it('shows the requests only to whoever answers them', async () => {
    const tabs = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('[role="tab"]')].map(tab => (tab.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(tabs((await open()).page)).toEqual(['dataCatalog.tab.catalog', 'dataCatalog.tab.personal']);
    TestBed.resetTestingModule();
    expect(tabs((await open({}, { waiting: 3 })).page)).toEqual(['dataCatalog.tab.catalog', 'dataCatalog.tab.personal', 'dataCatalog.tab.requests 3']);
    TestBed.resetTestingModule();
    expect(tabs((await open({}, { rights: ['admin.compliance'] })).page)).toHaveLength(3);
  });

  it('opens on the requests for a steward who may not read definitions, and on nothing for anybody else', async () => {
    const steward = await open({}, { rights: [], waiting: 1 });
    expect(steward.page.querySelector('xrm-access-requests')).not.toBeNull();
    expect(steward.page.querySelector('[role="tablist"]')).toBeNull();
    expect(steward.searches()).toEqual([]);
    TestBed.resetTestingModule();
    const stranger = await open({}, { rights: [] });
    expect(stranger.text('.page-stack')).toContain('dataCatalog.notYours');
    expect(stranger.searches()).toEqual([]);
  });

  it('lists the fields about people and where they are used', async () => {
    const used = ['Active Contacts', 'Welcome mail', 'Birthdays', 'All contacts'].map((label, at) => ({ kind: 'view', id: `v-${at}`, label, part_of: null, attributes: [], whole_entity: false, since: '2026-12-01T08:00:00Z' }));
    const items = [{ asset_id: 'a-2', entity: 'contact', attribute: 'email', entity_name: 'Contact', attribute_name: 'Email', label: 'personal', used_by: used }];
    const { page, text } = await open({ tab: 'personal' }, { answers: { '/api/v1/catalog/personal-data-map': of({ items, total: 1, page: 1, page_size: 50 }) } });
    expect(page.querySelector('[data-testid="personal-data"] a')?.getAttribute('href')).toBe('/xrm/admin/data/catalog?id=a-2');
    expect(text('[data-testid="personal-data"] tbody tr')).toContain('dataCatalog.usedBy 4 4');
    expect(text('[data-testid="personal-data"] tbody tr')).toContain('dataCatalog.andMore Active Contacts, Welcome mail and Birthdays 1');
  });

  it('says what went wrong', async () => {
    const { text } = await open({}, { answers: { [ASSETS]: throwError(() => ({ kind: 'unknown', message: 'x' })) } });
    expect(text('base-data-table')).toContain('words for the error');
  });
});
