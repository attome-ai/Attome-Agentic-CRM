import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { DataProfileService, MenuService } from '@attome/xrm/core/admin/data';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { AssetPageComponent } from './asset-page.component';

const ASSETS = '/api/v1/catalog/assets';
const asset = (more: object = {}) => ({
  id: 'a-1', kind: 'entity', ref: 'contact', parent_ref: null, name_en: 'Contact', name_ar: null, description_en: 'People we talk to.', description_ar: null, description_status: 'draft',
  domain_ref: 'd-1', label: null, node: 'entity:contact', row_version: 4, updated_at: '2026-12-20T08:00:00Z', ...more,
});
const email = { asset_id: 'a-2', logicalname: 'email', name: 'Email', field_type: 'text', label: 'personal', is_required: true, hidden: false };
const salary = { asset_id: 'a-3', logicalname: 'salary', name: 'Salary', field_type: '', label: null, is_required: false, hidden: true };
const counted = (field: string, more: object = {}) => ({
  field, rows: 200, null_pct: 5, nulls: 10, blanks: 10, distinct_count: 3, distinct_is_lower_bound: false, masked: false, top_values: [{ value: 'open', count: 100 }, { value: 'won', count: 80 }], ...more,
});
const use = (kind: string, id: string, label: string, more: object = {}) => ({ kind, id, label, part_of: null, attributes: [], whole_entity: false, since: '2026-12-01T08:00:00Z', ...more });
const page = (more: object = {}, own: object = {}) => ({
  asset: asset(own), domain: { id: 'd-1', name: 'Customers', description: null, stewards: ['u-1'] }, fields: null, terms: null, quality: null, profile: null, lineage: null, usage: null,
  certification: null, history: null, my_request: null, ...more,
});
const RECORD_TYPE = page({
  fields: [email, salary],
  profile: { row_count: 200, completed_at: '2026-12-22T09:00:00Z', fields: [counted('email')] },
  quality: [{ dimension: 'overall', score: 82, period: '2026-12-23', computed_at: '2026-12-23T01:00:00Z' }, { dimension: 'validity', score: 60, period: '2026-12-23', computed_at: '2026-12-23T01:00:00Z' }, { dimension: 'completeness', score: 95, period: '2026-12-23', computed_at: '2026-12-23T01:00:00Z' }],
  usage: { record_count: 1234, last_write_at: '2026-12-23T09:00:00Z', search_impressions_30d: 57, readers: { view: 2 }, unused: false, computed_at: '2026-12-24T01:00:00Z' },
  lineage: [
    use('view', 'v-1', 'Active contacts', { attributes: ['email', 'name', 'phone', 'city'], part_of: { kind: 'entity', ref: 'contact', name: 'Contact' } }),
    use('dashboard', 'w-1', 'New contacts', { whole_entity: true, part_of: { kind: 'dashboard', ref: 'b-1', name: 'Sales' } }),
  ],
});

describe('AssetPageComponent (L4-T2)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(answer: unknown = RECORD_TYPE, { rights = ['metadata.read'], address = { id: 'a-1' } as { id: string } | { kind: string; ref: string }, fields = [] as object[], offers = true, measure = vi.fn(() => of(true)) } = {}) {
    let current = answer;
    const api = {
      get: vi.fn((path: string, _query?: unknown): unknown => {
        if (path === ASSETS) return of({ items: [asset()], total: 1, page: 1, page_size: 1, facets: { kind: [], domain: [], label: [] } });
        if (path.startsWith(`${ASSETS}/`)) return current && typeof current === 'object' && 'subscribe' in current ? current : of(current);
        return of({ name: 'Deal', plural_name: 'Deals', fields, relationships: [] });
      }),
      patch: vi.fn((..._: unknown[]): unknown => of(asset({ row_version: 5 }))),
      post: vi.fn((..._: unknown[]): unknown => of({})),
    };
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders(api), { provide: MenuService, useValue: { offers: () => offers } }, { provide: DataProfileService, useValue: { measure } },
        { provide: AccessService, useValue: { hasPrivilege: (key: string) => rights.includes('system.admin') || rights.includes(key) } },
      ],
    });
    const fixture = TestBed.createComponent(AssetPageComponent);
    fixture.componentRef.setInput('address', address);
    const root: HTMLElement = fixture.nativeElement;
    document.body.append(root);
    const settle = async (): Promise<void> => { for (let turn = 0; turn < 3; turn++) { await fixture.whenStable(); fixture.detectChanges(); } };
    await settle();
    const text = (selector: string) => (root.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const texts = (selector: string) => [...root.querySelectorAll(selector)].map(one => (one.textContent ?? '').replace(/\s+/g, ' ').trim());
    const click = async (selector: string): Promise<void> => { root.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const write = (selector: string, words: string): void => { const field = root.querySelector<HTMLTextAreaElement>(selector)!; field.value = words; field.dispatchEvent(new Event('input')); };
    const submit = async (id: string): Promise<void> => { root.querySelector(`#${id}`)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    return { api, root, fixture, settle, text, texts, click, write, submit, measure, answerWith: (next: unknown) => { current = next; } };
  }

  it('shows a record type with its numbers, its fields and what uses it', async () => {
    const { root, text, texts } = await open(RECORD_TYPE, { rights: ['metadata.read', 'contact.read'] });
    expect(text('h1')).toContain('Contact');
    expect(text('.page-lead')).toBe('People we talk to.');
    expect(root.querySelector('[data-open]')?.getAttribute('href')).toBe('/xrm/entity/contact/list');
    expect(text('[data-figure="records"]')).toContain('1,234');
    expect(text('[data-figure="quality"]')).toBe('dataCatalog.figure.quality82%dataCatalog.weakest dataQuality.dimension.validity 60%');
    const [first, second] = texts('[data-testid="catalog-fields"] tbody tr');
    expect(first).toContain('Email');
    expect(first).toContain('fieldTypes.text');
    expect(first).toContain('sensitivity.personal');
    expect(first).toContain('90%');
    // Of a field this person may not see only the name is there, and the way to ask for it.
    expect(second).toContain('Salary');
    expect(second).toContain('dataCatalog.hidden');
    expect(second).toContain('dataCatalog.ask');
    const uses = texts('[data-testid="catalog-uses"] tbody tr');
    expect(uses[0]).toContain('Active contacts');
    expect(uses[0]).toContain('dataCatalog.andMore Email, Name and Phone 1');
    expect(uses[1]).toContain('dataCatalog.whole');
    expect([...root.querySelectorAll('[data-testid="catalog-uses"] tbody a')].map(link => link.getAttribute('href'))).toEqual(['/xrm/admin/views/v-1', '/xrm/dashboard/view?id=b-1']);
    expect(root.querySelector('[data-lineage]')?.getAttribute('href')).toBe('/xrm/admin/lineage?node=entity:contact');
    expect(text('[data-stewards]')).toBe('name of u-1');
  });

  it('leads nowhere this person may not go', async () => {
    const { root } = await open(RECORD_TYPE, { offers: false });
    expect(root.querySelector('[data-open], [data-lineage], [data-testid="catalog-uses"] tbody a, [data-measure]')).toBeNull();
  });

  it('finds a record type by its API name', async () => {
    const { api, text } = await open(RECORD_TYPE, { address: { kind: 'entity', ref: 'contact' } });
    expect(api.get).toHaveBeenCalledWith(ASSETS, { kind: 'entity', ref: 'contact', page_size: 1 });
    expect(text('h1')).toContain('Contact');
  });

  it('says so when the thing is not there, or not for this person', async () => {
    const { text } = await open(throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null)));
    expect(text('base-message')).toContain('dataCatalog.missing');
  });

  it('never shows the thing before while the next one loads', async () => {
    const { fixture, settle, text, root, answerWith } = await open();
    answerWith(new Subject());
    fixture.componentRef.setInput('address', { id: 'a-9' });
    await settle();
    expect(text('h1')).toBe('dataCatalog.title');
    expect(root.querySelector('[data-testid="catalog-fields"]')).toBeNull();
  });

  it('shows what a field holds, in the words of the field', async () => {
    const options = { choices: ['open', 'won', 'lost'], option_labels: { open: 'Open', won: 'Won', lost: 'Lost' } };
    const field = page({ profile: { row_count: 200, completed_at: '2026-12-22T09:00:00Z', fields: [counted('stage', { distinct_count: 2 })] } }, { kind: 'attribute', ref: 'deal.stage', parent_ref: 'deal', name_en: 'Stage' });
    const { text, texts, root } = await open(field, { fields: [{ name: 'stage', display_name: 'Stage', field_type: 'choice', options }] });
    expect(text('[data-figure="filled"]')).toContain('90%');
    expect(text('[data-figure="filled"]')).toContain('dataCatalog.ofRecords 180 200 200');
    expect(texts('[data-testid="catalog-choices"] tbody tr')).toEqual(['Open100', 'Won80', 'Lost0']);
    // The choices say it already.
    expect(root.querySelector('[data-testid="catalog-values"]')).toBeNull();
    expect(text('[data-about]')).toContain('fieldTypes.choice');
    expect(root.querySelector('[data-about] a')?.getAttribute('href')).toBe('/xrm/admin/data/catalog?entity=deal');
  });

  it('takes a description and leaves it to be approved', async () => {
    const { api, root, click, write, submit, text } = await open();
    await click('[data-describe]');
    expect([...root.querySelectorAll('[data-describe-in]')].map(one => one.getAttribute('data-describe-in'))).toEqual(['en', 'ar']);
    write('[data-describe-in="ar"]', ' من نتحدث إليهم. ');
    await submit('description-form');
    expect(api.patch).toHaveBeenCalledExactlyOnceWith(`${ASSETS}/a-1/description`, { description_en: 'People we talk to.', description_ar: 'من نتحدث إليهم.' }, 4);
    expect(api.post).not.toHaveBeenCalled();
    expect(text('[role="status"]')).toContain('dataCatalog.savedDraft');
    expect(root.querySelector('#description-form')).toBeNull();
    expect(root.querySelector('[data-approve]')).toBeNull();
  });

  it('keeps what was typed when somebody else was faster', async () => {
    const { api, root, click, write, submit, text } = await open();
    api.patch.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: 'x' }, null)));
    await click('[data-describe]');
    write('[data-describe-in="en"]', 'Our people.');
    const before = api.get.mock.calls.length;
    await submit('description-form');
    expect(text('#description-form [role="alert"]')).toContain('dataCatalog.changedMeanwhile');
    expect(root.querySelector<HTMLTextAreaElement>('[data-describe-in="en"]')!.value).toBe('Our people.');
    // The newest is fetched, so that saving again works.
    expect(api.get.mock.calls.length).toBeGreaterThan(before);
  });

  it('lets the compliance area approve a description', async () => {
    const { api, click, text } = await open(RECORD_TYPE, { rights: ['admin.compliance'] });
    await click('[data-approve]');
    expect(api.post).toHaveBeenCalledExactlyOnceWith(`${ASSETS}/a-1/description/approve`, undefined, { ifMatch: 4 });
    expect(text('[role="status"]')).toContain('dataCatalog.approved');
  });

  it('asks for access to a hidden field, once', async () => {
    const { api, root, click, write, submit, text } = await open();
    await click('[data-ask-for="salary"]');
    expect(text('dialog, [data-testid="ask-access"]')).toContain('dataCatalog.askFor Salary');
    await submit('ask-access');
    expect(api.post).not.toHaveBeenCalled();
    api.post.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    write('[data-reason]', 'Payroll in January');
    await submit('ask-access');
    expect(text('#ask-access [role="alert"]')).toContain('dataCatalog.askedAlready');
    await submit('ask-access');
    expect(api.post).toHaveBeenLastCalledWith(`${ASSETS}/a-3/access-requests`, { reason: 'Payroll in January' });
    expect(text('[role="status"]')).toContain('dataCatalog.asked');
    expect(root.querySelector('#ask-access')).toBeNull();
  });

  it('says that a request waits instead of offering another, and offers none to an administrator', async () => {
    const waiting = page({ my_request: { id: 'r-1', asset_id: 'a-1', requester_id: 'u-9', reason: 'x', status: 'pending', decided_by: null, decided_at: null, approval_request_id: null, created_at: '2026-12-23T09:00:00Z' } });
    const { root, text } = await open(waiting);
    expect(text('[data-my-request]')).toContain('dataCatalog.askedOn 23 Dec 2026');
    expect(root.querySelector('[data-ask]')).toBeNull();
    TestBed.resetTestingModule();
    const admin = await open(RECORD_TYPE, { rights: ['system.admin'] });
    expect(admin.root.querySelector('[data-ask], [data-ask-for]')).toBeNull();
  });

  it('counts the records anew for the compliance area', async () => {
    const { api, measure, click, text } = await open(RECORD_TYPE, { rights: ['admin.compliance'], measure: vi.fn().mockReturnValueOnce(of(false)).mockReturnValue(of(true)) });
    await click('[data-measure]');
    expect(measure).toHaveBeenCalledWith('contact');
    expect(text('xrm-asset-fields [role="alert"]')).toContain('dataCatalog.notMeasured');
    const before = api.get.mock.calls.length;
    await click('[data-measure]');
    expect(text('xrm-asset-fields [role="alert"]')).toBe('');
    expect(api.get.mock.calls.length).toBeGreaterThan(before);
  });
});
