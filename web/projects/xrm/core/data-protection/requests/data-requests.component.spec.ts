import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuService } from '@attome/xrm/core/admin/data';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { DataRequestsComponent } from './data-requests.component';

const REQUESTS = '/api/v1/admin/dsr/requests';
const HERE = '/xrm/admin/data-protection/dsr';
const asked = (id: string, more: object = {}) => ({
  id, subject_reference: 'jane@example.com', request_type: 'access', status: 'pending', block_reason: null, requested_by: 'u-1', requested_at: '2026-12-20T08:00:00Z',
  due_at: '2026-12-30T08:00:00Z', law: 'PDPL (Saudi Arabia)', fulfilled_at: null, resolution: null, ...more,
});
const opened = (more: object = {}) => ({ ...asked('r-1'), places: PLACES, outcome: [], lifted_at: null, approval_request_id: null, copies_leave_region: null, ...more });
const PLACES = [
  { entity_logicalname: 'contact', match_attribute: 'email', records: 3, held: 0, record_ids: ['c-1', 'c-2'] },
  { entity_logicalname: 'sales_order', match_attribute: 'customer_email', records: 1, held: 1, record_ids: ['o-1'] },
];
const CONTACT = { entity_logicalname: 'contact', match_attribute: 'email' };
const ORDER = { entity_logicalname: 'sales_order', match_attribute: 'customer_email' };
type Inputs = Partial<Record<'id' | 'state' | 'kind', string>>;

describe('DataRequestsComponent (L11-T3)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  /** `request` answers for the opened request; a list of them, one after the other. */
  async function open(inputs: Inputs = {}, { items = [asked('r-1')] as unknown[], request = [opened()] as unknown[], yes = true } = {}) {
    const pages = [...request];
    /** What a place somebody names holds; one that is not here cannot be looked into. */
    const places = new Map<string, object>();
    const api = {
      get: vi.fn((path: string, query?: Record<string, unknown>) => {
        if (path === REQUESTS) return of({ items, total: items.length, page: 1, page_size: 50 });
        if (path.endsWith('/places')) {
          const place = places.get(`${query?.['entity_logicalname']}.${query?.['match_attribute']}`);
          return place ? of(place) : throwError(() => apiErrorOf(422, { error: 'validation', message: 'x' }, null));
        }
        const answer = path.startsWith(`${REQUESTS}/`) ? (pages.length > 1 ? pages.shift() : pages[0]) : { items: [], fields: [], attributes: [] };
        return answer instanceof Error || (answer as { kind?: string }).kind ? throwError(() => answer) : of(answer);
      }),
      post: vi.fn((_path: string, _body?: unknown) => of({} as unknown)),
      getAllPages: vi.fn(() => of([])),
    };
    const confirm = vi.fn(async (_: { title?: string; message: string; variant?: string }) => yes);
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders(api), { provide: DialogService, useValue: { confirm } },
        { provide: MenuService, useValue: { pages: () => [{ route: '/xrm/admin/security/users/list', name: 'Users' }] } },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(DataRequestsComponent);
    const settle = async (): Promise<void> => { for (let round = 0; round < 3; round++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const give = async (all: Inputs): Promise<void> => { for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value); await settle(); };
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    await give(inputs);
    const text = (selector: string) => (page.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const texts = (selector: string) => [...page.querySelectorAll(selector)].map(one => (one.textContent ?? '').replace(/\s+/g, ' ').trim());
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); await settle(); };
    const submit = async (id: string): Promise<void> => { page.querySelector(`#${id}`)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    const boxes = () => [...page.querySelectorAll<HTMLInputElement>('[data-testid="request-places"] input[type="checkbox"]')];
    return { api, places, confirm, navigate, fixture, page, give, settle, text, texts, click, submit, boxes };
  }

  it('lists who waits for an answer, what they ask for, and by when it is due', async () => {
    const { api, page, texts } = await open({}, { items: [asked('r-1'), asked('r-2', { subject_reference: '+966500000001', request_type: 'erasure', status: 'blocked', due_at: '2026-12-22T08:00:00Z' })] });
    const [first, second] = texts('[data-testid="data-requests"] tbody tr');
    expect(first).toContain('jane@example.com');
    expect(first).toContain('dataRequests.kind.access');
    expect(first).toContain('dataRequests.status.pending');
    expect(second).toContain('dataRequests.kind.erasure');
    expect(second).toContain('dataRequests.status.blocked');
    expect(page.querySelector('[data-testid="data-requests"] tbody a')?.getAttribute('href')).toBe(`${HERE}?id=r-1`);
    expect(api.get).toHaveBeenCalledWith(REQUESTS, { status: 'open', request_type: null, page: 1, page_size: 50 });
    // Nobody waits for an answer that was given.
    expect(texts('[data-testid="data-requests"] th').join(' ')).not.toContain('dataRequests.answered');
  });

  it('keeps what the list shows in the address', async () => {
    const { api, page, navigate, give, click, texts } = await open();
    expect([...page.querySelectorAll('[data-state]')].map(one => one.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
    await click('[data-state="fulfilled"]');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { state: 'fulfilled' }, queryParamsHandling: 'merge' }));
    const kinds = page.querySelector<HTMLSelectElement>('[data-kind]')!;
    kinds.value = 'erasure';
    kinds.dispatchEvent(new Event('change'));
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { kind: 'erasure' } }));
    await give({ state: 'all', kind: 'erasure' });
    expect(api.get).toHaveBeenLastCalledWith(REQUESTS, { status: null, request_type: 'erasure', page: 1, page_size: 50 });
    expect(texts('[data-testid="data-requests"] th').join(' ')).toContain('dataRequests.answered');
  });

  it('puts its one button into the empty list', async () => {
    const { page, give, text } = await open({}, { items: [] });
    expect(page.querySelectorAll('[data-new]')).toHaveLength(1);
    expect(page.querySelector('[data-new]')?.classList).toContain('btn-primary');
    expect(text('base-data-table')).toContain('dataRequests.noneText');
    await give({ state: 'rejected' });
    expect(text('base-data-table')).toContain('dataRequests.noneSuch');
    expect(text('base-data-table')).not.toContain('dataRequests.noneText');
  });

  it('records a request, opens it and says by when it has to be answered', async () => {
    const { api, page, navigate, give, text, click, submit } = await open();
    api.post.mockReturnValue(of(asked('r-1')));
    await click('[data-new]');
    await submit('new-request');
    expect(api.post).not.toHaveBeenCalled();
    const reference = page.querySelector<HTMLInputElement>('[data-reference]')!;
    reference.value = ' jane@example.com ';
    reference.dispatchEvent(new Event('input'));
    page.querySelector('[data-testid="new-request"] input[value="access"]')!.dispatchEvent(new Event('change'));
    await submit('new-request');
    expect(api.post).toHaveBeenCalledWith(REQUESTS, { subject_reference: 'jane@example.com', request_type: 'access' });
    expect(navigate).toHaveBeenLastCalledWith([HERE], { queryParams: { id: 'r-1' } });
    await give({ id: 'r-1' });
    expect(text('[role="status"]')).toContain('dataRequests.recorded 30 Dec 2026');
  });

  it('copies everything that was found and stays ticked, and offers the files', async () => {
    const outcome = [
      { entity_logicalname: 'contact', records: 3, withheld: 0, file: true }, { entity_logicalname: 'memory', records: 2, withheld: 0, file: true },
      { entity_logicalname: 'audit_consent', records: 0, withheld: 0, file: true },
    ];
    const { api, page, text, texts, click, boxes } = await open({ id: 'r-1' }, { request: [opened(), opened({ status: 'fulfilled', places: [], outcome, fulfilled_at: '2026-12-24T09:00:00Z' })] });
    expect(text('h1')).toContain('jane@example.com');
    expect(boxes().map(one => one.checked)).toEqual([true, true]);
    expect(text('[data-place="contact.email"]')).toContain('name of c-1');
    expect(text('[data-place="contact.email"]')).toContain('dataRequests.more 1 1');
    boxes()[1].dispatchEvent(new Event('change'));
    await click('[data-answer]');
    expect(api.post).toHaveBeenCalledWith(`${REQUESTS}/r-1/fulfill-access`, { scopes: [CONTACT], admin_override: false });
    expect(text('[role="status"]')).toContain('dataRequests.copied');
    // A list without anything in it is no result.
    expect(texts('[data-testid="request-outcome"] tbody tr')).toHaveLength(2);
    expect(texts('[data-testid="request-outcome"] tbody tr')[1]).toContain('dataRequests.list.memory');
    expect(page.querySelector('[data-file="contact"]')?.getAttribute('href')).toBe(`${REQUESTS}/r-1/files/contact`);
    expect(page.querySelector('[data-answer], [data-close]')).toBeNull();
  });

  it('asks before a copy is stored outside the region the data has to stay in', async () => {
    const request = [opened({ copies_leave_region: 'us-east-1' })];
    const no = await open({ id: 'r-1' }, { request, yes: false });
    await no.click('[data-answer]');
    expect(no.confirm.mock.calls[0][0].message).toContain('us-east-1');
    expect(no.api.post).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const yes = await open({ id: 'r-1' }, { request });
    await yes.click('[data-answer]');
    expect(yes.api.post).toHaveBeenCalledWith(`${REQUESTS}/r-1/fulfill-access`, { scopes: [CONTACT, ORDER], admin_override: true });
  });

  it('erases only what was ticked, after a warning, and never an account', async () => {
    const account = { entity_logicalname: 'user_account', match_attribute: 'email', records: 1, held: 0, record_ids: ['u-7'] };
    const { api, confirm, page, text, click, boxes } = await open({ id: 'r-1' }, { request: [opened({ request_type: 'erasure', places: [...PLACES, account] })] });
    expect(boxes().map(one => one.checked)).toEqual([false, false]);
    expect(text('xrm-request-places')).toContain('dataRequests.wholeRecords');
    expect(text('[data-place="sales_order.customer_email"]')).toContain('dataRequests.held 1 1');
    expect(text('[data-account]')).toContain('dataRequests.closeIn Users');
    expect(page.querySelector('[data-account] a')?.getAttribute('href')).toBe('/xrm/admin/security/users/list');
    api.post.mockReturnValue(of({ status: 'fulfilled' }));
    boxes()[0].dispatchEvent(new Event('change'));
    await click('[data-answer]');
    expect(confirm.mock.calls[0][0]).toMatchObject({ message: 'dataRequests.eraseText 3 3', variant: 'danger' });
    expect(api.post).toHaveBeenCalledWith(`${REQUESTS}/r-1/fulfill-erasure`, { scopes: [CONTACT] });
    expect(text('[role="status"]')).toContain('dataRequests.erased');
  });

  it('waits while somebody else has to approve the erasure', async () => {
    const { page, text, boxes } = await open({ id: 'r-1' }, { request: [opened({ request_type: 'erasure', approval_request_id: 'ap-1' })] });
    expect(text('[data-approval]')).toContain('dataRequests.approving');
    expect(page.querySelector('[data-approval] a')?.getAttribute('href')).toBe('/xrm/admin/approvals');
    expect(boxes().every(one => one.disabled)).toBe(true);
    expect(page.querySelector('[data-answer], [data-add-place]')).toBeNull();
  });

  it('names the legal hold that stopped an erasure, which can be tried again', async () => {
    const { page, text } = await open({ id: 'r-1' }, { request: [opened({ request_type: 'erasure', status: 'blocked', block_reason: 'Case 42' })] });
    expect(text('[data-blocked]')).toContain('dataRequests.stopped Case 42');
    expect(page.querySelector('[data-blocked] a')?.getAttribute('href')).toBe('/xrm/admin/data-protection/legal-holds');
    expect(page.querySelector('[data-answer]')).not.toBeNull();
  });

  it('stops the use of data and allows it again', async () => {
    const limited = opened({ request_type: 'restriction', status: 'fulfilled', places: [], outcome: [{ entity_logicalname: 'contact', records: 3, withheld: 0, file: false }] });
    const { api, page, text, click, boxes } = await open({ id: 'r-1' }, { request: [opened({ request_type: 'restriction' }), limited, { ...limited, lifted_at: '2026-12-24T09:00:00Z' }] });
    for (const box of boxes()) box.dispatchEvent(new Event('change'));
    await click('[data-place="contact.email"]');
    // Without a place there is nothing to limit.
    expect(page.querySelector<HTMLButtonElement>('[data-answer]')!.disabled).toBe(true);
    boxes()[0].dispatchEvent(new Event('change'));
    await click('[data-place="contact.email"]');
    await click('[data-answer]');
    expect(api.post).toHaveBeenLastCalledWith(`${REQUESTS}/r-1/restrict`, { scopes: [CONTACT] });
    expect(page.querySelector('[data-file]')).toBeNull();
    await click('[data-allow]');
    expect(api.post).toHaveBeenLastCalledWith(`${REQUESTS}/r-1/lift`, {});
    expect(text('[role="status"]')).toContain('dataRequests.allowed');
    expect(page.querySelector('[data-allow]')).toBeNull();
    expect(text('[data-testid="request-facts"]')).toContain('dataRequests.allowedAgain');
  });

  it('closes a request that was answered by hand, with a note', async () => {
    const { api, page, text, click, submit, boxes } = await open({ id: 'r-1' }, { request: [opened({ request_type: 'rectification' }), opened({ request_type: 'rectification', status: 'rejected', places: [], resolution: 'The address was right.' })] });
    expect(boxes()).toEqual([]);
    expect(page.querySelector('[data-answer], [data-add-place]')).toBeNull();
    expect(page.querySelector('[data-close]')?.classList).toContain('btn-primary');
    await click('[data-close]');
    await submit('close-request');
    expect(api.post).not.toHaveBeenCalled();
    page.querySelector('[data-testid="close-request"] input[value="rejected"]')!.dispatchEvent(new Event('change'));
    const note = page.querySelector<HTMLTextAreaElement>('[data-note]')!;
    note.value = 'The address was right.';
    note.dispatchEvent(new Event('input'));
    await submit('close-request');
    expect(api.post).toHaveBeenCalledWith(`${REQUESTS}/r-1/close`, { outcome: 'rejected', resolution: 'The address was right.' });
    expect(page.querySelector('[data-testid="close-request"]')).toBeNull();
    expect(text('[role="status"]')).toContain('dataRequests.closed.rejected');
    expect(text('[data-resolution]')).toBe('The address was right.');
  });

  /** Names a record type and one of its fields in the form for another place. */
  async function name({ fixture, settle, click, submit }: Awaited<ReturnType<typeof open>>, type: string, field: string): Promise<void> {
    if (!fixture.debugElement.query(By.directive(TypePickerComponent))) await click('[data-add-place]');
    fixture.debugElement.query(By.directive(TypePickerComponent)).componentInstance.value.set(type);
    await settle();
    fixture.debugElement.query(By.directive(FieldPickerComponent)).componentInstance.value.set(field);
    await settle();
    await submit('add-place');
    await settle();
  }

  // regression: the records of a place somebody added were erased without a number, here and on the approval.
  it('covers a place somebody adds, an erasure included, with the records it holds', async () => {
    const lead = { entity_logicalname: 'lead', match_attribute: 'email_address' };
    const page = await open({ id: 'r-1' }, { request: [opened({ request_type: 'erasure', places: [] })] });
    expect(page.text('xrm-request-places')).toContain('dataRequests.nothingText jane@example.com');
    page.places.set('lead.email_address', { ...lead, records: 40, held: 2, record_ids: ['l-1', 'l-2'] });
    await name(page, 'lead', 'email_address');
    expect(page.api.get).toHaveBeenCalledWith(`${REQUESTS}/r-1/places`, lead);
    expect(page.page.querySelector<HTMLInputElement>('[data-place="lead.email_address"] input')!.checked).toBe(true);
    const row = page.text('[data-place="lead.email_address"]');
    for (const part of ['dataRequests.records 40 40', 'dataRequests.byYou', 'name of l-1', 'dataRequests.more 38 38', 'dataRequests.held 2 2']) expect(row).toContain(part);
    await page.click('[data-answer]');
    expect(page.confirm.mock.calls[0][0].message).toBe('dataRequests.eraseText 40 40');
    expect(page.api.post).toHaveBeenCalledWith(`${REQUESTS}/r-1/fulfill-erasure`, { scopes: [lead] });
  });

  it('says why a place cannot be looked into, and what an empty one means', async () => {
    const page = await open({ id: 'r-1' }, { request: [opened({ request_type: 'erasure', places: [] })] });
    await name(page, 'lead', 'full_name');
    expect(page.text('#add-place [data-refused]')).toBe('words for the error');
    expect(page.page.querySelector('[data-place]')).toBeNull();
    page.places.set('lead.phone', { entity_logicalname: 'lead', match_attribute: 'phone', records: 0, held: 0, record_ids: [] });
    await name(page, 'lead', 'phone');
    expect(page.page.querySelector('#add-place')).toBeNull();
    expect(page.text('[data-place="lead.phone"]')).toContain('dataRequests.noRecords');
    await page.click('[data-answer]');
    expect(page.confirm.mock.calls[0][0].message).toBe('dataRequests.eraseListsText');
  });

  it('counts a record once that two places hold', async () => {
    const again = { entity_logicalname: 'contact', match_attribute: 'second_email', records: 1, held: 0, record_ids: ['c-1'] };
    const { confirm, click, boxes } = await open({ id: 'r-1' }, { request: [opened({ request_type: 'erasure', places: [PLACES[0], again] })] });
    for (const box of boxes()) box.dispatchEvent(new Event('change'));
    await click('[data-answer]');
    expect(confirm.mock.calls[0][0].message).toBe('dataRequests.eraseText 3 3');
  });

  it('says so when somebody else answered meanwhile, and shows how the request stands', async () => {
    const { api, page, text, click } = await open({ id: 'r-1' }, { request: [opened(), opened({ status: 'fulfilled', places: [] })] });
    api.post.mockReturnValue(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)));
    await click('[data-answer]');
    expect(text('[role="alert"]')).toContain('dataRequests.answeredMeanwhile');
    expect(page.querySelector('[data-answer]')).toBeNull();
    expect(text('xrm-data-request')).toContain('dataRequests.nothingDone');
  });

  it('says when there is no such request', async () => {
    const { page, text } = await open({ id: 'r-404' }, { request: [apiErrorOf(404, { error: 'not_found', message: 'x' }, null)] });
    expect(text('xrm-data-request')).toContain('dataRequests.missing');
    expect(page.querySelector('base-page-header a')?.getAttribute('href')).toBe(HERE);
  });
});
