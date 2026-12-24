import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { PeoplePickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { LegalHoldsComponent } from './legal-holds.component';

const HOLDS = '/api/v1/admin/legal-holds';
const hold = (id: string, more: object = {}) => ({
  id, entity_logicalname: 'contact', record_id: 'c-1', matter_reference: 'Case 42', placed_by: 'u-1', placed_at: '2026-12-01T08:00:00Z', released_at: null, people_told: 0, people_confirmed: 0, ...more,
});
type Inputs = Partial<Record<'state' | 'type' | 'q', string>>;

describe('LegalHoldsComponent (R4-T1)', () => {
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(inputs: Inputs = {}, { items = [hold('h-1')] as unknown[], people = [] as unknown[], yes = true } = {}) {
    const api = {
      get: vi.fn((path: string, _query?: Record<string, unknown>) => of(path === HOLDS ? { items, total: items.length, page: 1, page_size: 50 } : { items: [], fields: [], attributes: [] })),
      post: vi.fn((_path: string, _body?: unknown) => of({} as unknown)),
      getAllPages: vi.fn((path: string) => of(path.startsWith(HOLDS) ? people : [])),
    };
    const confirm = vi.fn(async (_: { message: string }) => yes);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(LegalHoldsComponent);
    const settle = async (): Promise<void> => { for (let round = 0; round < 3; round++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const give = async (all: Inputs): Promise<void> => { for (const [name, value] of Object.entries(all)) fixture.componentRef.setInput(name, value); await settle(); };
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    await give(inputs);
    const text = (selector: string) => (page.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rows = (table = 'legal-holds') => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(one => (one.textContent ?? '').replace(/\s+/g, ' ').trim());
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); await settle(); };
    const submit = async (id: string): Promise<void> => { page.querySelector(`#${id}`)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    const picker = <T>(kind: new (...args: never[]) => T, inside: string): T => fixture.debugElement.query(By.css(inside)).query(By.directive(kind)).componentInstance as T;
    return { api, confirm, navigate, page, give, settle, text, rows, click, submit, picker };
  }

  it('lists what is held, for which matter, and how many people confirmed it', async () => {
    const { api, page, rows } = await open({}, { items: [hold('h-1', { people_told: 3, people_confirmed: 2 }), hold('h-2', { record_id: null, matter_reference: 'Audit 7' })] });
    const [one, every] = rows();
    expect(one).toContain('Case 42');
    expect(one).toContain('name of c-1');
    expect(one).toContain('legalHolds.by name of u-1');
    expect(one).toContain('legalHolds.confirmed 2 3');
    expect(every).toContain('legalHolds.every');
    expect(every).not.toContain('legalHolds.confirmed');
    expect(page.querySelector('[data-testid="legal-holds"] tbody a')?.getAttribute('href')).toBe('/xrm/entity/contact/form?id=c-1');
    expect(api.get).toHaveBeenCalledWith(HOLDS, { status: 'active', entity_logicalname: null, matter: null, page: 1, page_size: 50 });
  });

  it('keeps the state, the record type and the matter in the address', async () => {
    const { api, page, navigate, give, click, picker, rows } = await open();
    await click('[data-state="released"]');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { state: 'released' }, queryParamsHandling: 'merge', replaceUrl: false }));
    picker(TypePickerComponent, 'base-data-table').value.set('lead');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { type: 'lead' } }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const field = page.querySelector<HTMLInputElement>('[data-matter]')!;
    for (const part of ['Ca', 'Case ']) { field.value = part; field.dispatchEvent(new Event('input')); }
    vi.advanceTimersByTime(300);
    vi.useRealTimers();
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { q: 'Case' }, replaceUrl: true }));
    await give({ state: 'released', type: 'lead', q: 'Case' });
    expect(field.value).toBe('Case ');
    expect(api.get).toHaveBeenLastCalledWith(HOLDS, { status: 'released', entity_logicalname: 'lead', matter: 'Case', page: 1, page_size: 50 });
    expect(rows()).toHaveLength(1);
  });

  it('puts its one button into the empty list, and offers it when nothing matches too', async () => {
    const { page, give, text } = await open({}, { items: [] });
    expect(page.querySelectorAll('[data-new]')).toHaveLength(1);
    expect(text('base-data-table')).toContain('legalHolds.noneText');
    await give({ type: 'lead' });
    expect(text('base-data-table')).toContain('legalHolds.noneSuch');
    expect(text('base-data-table')).not.toContain('legalHolds.noneText');
  });

  it('places a hold on one record and says who is told', async () => {
    const { api, page, text, click, submit, settle, picker } = await open({ type: 'contact' });
    api.post.mockReturnValue(of({ ...hold('h-9', { people_told: 2 }), resolved_steward_ref: 'u-5' }));
    await click('[data-new]');
    expect(picker(TypePickerComponent, 'xrm-new-hold').value()).toBe('contact');
    expect([...page.querySelectorAll('#hold-matters option')].map(one => one.getAttribute('value'))).toEqual(['Case 42']);
    const matter = page.querySelector<HTMLInputElement>('[data-matter-name]')!;
    matter.value = ' Case 42 ';
    matter.dispatchEvent(new Event('input'));
    await settle();
    // Which record is still to be said.
    expect(page.querySelector<HTMLButtonElement>('[data-save]')!.disabled).toBe(true);
    await submit('new-hold');
    expect(api.post).not.toHaveBeenCalled();
    picker(RecordPickerComponent, 'xrm-new-hold').value.set('c-1');
    picker(PeoplePickerComponent, 'xrm-new-hold').ids.set(['u-2', 'u-3']);
    await settle();
    await submit('new-hold');
    expect(api.post).toHaveBeenCalledWith(HOLDS, { entity_logicalname: 'contact', record_id: 'c-1', matter_reference: 'Case 42', user_ids: ['u-2', 'u-3'] });
    expect(page.querySelector('[data-testid="new-hold"]')).toBeNull();
    expect(text('[role="status"]')).toBe('legalHolds.placedAndTold 2 2 legalHolds.steward name of u-5');
  });

  it('holds every record of a type, and keeps what was typed when that is refused', async () => {
    const { api, page, text, click, submit, settle, picker } = await open();
    api.post.mockReturnValue(throwError(() => apiErrorOf(422, { error: 'validation_error', message: 'x' }, null)));
    await click('[data-new]');
    picker(TypePickerComponent, 'xrm-new-hold').value.set('lead');
    const matter = page.querySelector<HTMLInputElement>('[data-matter-name]')!;
    matter.value = 'Audit 7';
    matter.dispatchEvent(new Event('input'));
    page.querySelector('[data-testid="new-hold"] input[value="every"]')!.dispatchEvent(new Event('change'));
    await settle();
    await submit('new-hold');
    expect(api.post).toHaveBeenCalledWith(HOLDS, { entity_logicalname: 'lead', record_id: null, matter_reference: 'Audit 7', user_ids: [] });
    expect(text('[data-testid="new-hold"] [role="alert"]')).toBe('words for the error');
    expect(matter.value).toBe('Audit 7');
  });

  it('ends a hold only after asking, and says that its people are told', async () => {
    const items = [hold('h-1', { people_told: 3 })];
    const no = await open({}, { items, yes: false });
    await no.click('[data-end]');
    expect(no.confirm.mock.calls[0][0].message).toBe('legalHolds.endText name of c-1 legalHolds.endTold 3 3');
    expect(no.api.post).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const yes = await open({}, { items });
    await yes.click('[data-end]');
    expect(yes.api.post).toHaveBeenCalledWith(`${HOLDS}/h-1/release`, {});
    expect(yes.text('[role="status"]')).toBe('legalHolds.ended Case 42');
  });

  it('shows who was told and who confirmed it, and tells others', async () => {
    const people = [
      { user_id: 'u-2', email: 'a@example.com', notified_at: '2026-12-01T08:00:00Z', acknowledged_at: '2026-12-02T08:00:00Z' },
      { user_id: 'u-3', email: 'b@example.com', notified_at: '2026-12-01T08:00:00Z', acknowledged_at: null },
    ];
    const { api, page, text, rows, click, submit, settle, picker } = await open({}, { items: [hold('h-1', { people_told: 2, people_confirmed: 1 })], people });
    api.post.mockReturnValue(of(['u-4']));
    await click('[data-people]');
    // Whoever has not confirmed it yet stands first.
    expect(rows('hold-people-list').map(row => row.includes('name of u-3'))).toEqual([true, false]);
    expect(rows('hold-people-list')[1]).toContain('2 Dec 2026');
    expect(page.querySelector<HTMLButtonElement>('[data-tell]')!.disabled).toBe(true);
    picker(PeoplePickerComponent, 'xrm-hold-people').ids.set(['u-3', 'u-4']);
    await settle();
    await submit('tell-people');
    expect(api.post).toHaveBeenCalledWith(`${HOLDS}/h-1/custodians`, { user_ids: ['u-3', 'u-4'] });
    expect(text('[data-testid="hold-people"] [role="status"]')).toBe('legalHolds.toldNow 1 1');
    // The people and the numbers in the list behind are read again.
    expect(api.getAllPages.mock.calls.filter(([path]) => path === `${HOLDS}/h-1/custodians`)).toHaveLength(2);
    expect(api.get.mock.calls.filter(([path]) => path === HOLDS)).toHaveLength(2);
  });

  it('leaves an ended hold as it is', async () => {
    const { page, text, rows, click } = await open({ state: 'released' }, { items: [hold('h-1', { released_at: '2026-12-20T08:00:00Z' })] });
    expect(rows()[0]).toContain('20 Dec 2026');
    expect(page.querySelector('[data-end]')).toBeNull();
    await click('[data-people]');
    expect(text('[data-testid="hold-people"]')).toContain('legalHolds.nobody');
    expect(page.querySelector('[data-tell], #tell-people')).toBeNull();
  });
});
