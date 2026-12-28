import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ScreenService, UserPreferencesService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityRouteOverride, EntityRouteRegistry } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, openedList, testChoice, testColumn, testField, testLink } from '../../../testing/list';
import { RecordTableComponent } from './record-table.component';

@Component({ selector: 'xrm-test-score', template: '{{ row().score }} of {{ row().most }}' })
class ScoreComponent { readonly row = input.required<Record<string, unknown>>(); }

const LIST: TestList = {
  fields: [testField('name'), testField('amount', 'currency'), testChoice('stage', ['open', 'won']), testLink('account_ref', 'account'), testField('due_date', 'date')],
  columns: [
    testColumn('name'), testColumn('amount', 'currency'), testColumn('stage', 'choice'), testColumn('account_ref', 'lookup'), testColumn('due_date', 'date'),
    testColumn('id', 'text', { is_visible: false }),
  ],
  rows: [
    { id: 'r1', row_version: 3, name: 'Fit-out', amount: 1200, amount_currency: 'SAR', stage: 'open', account_ref: 'a1', due_date: '2020-01-02', __lookups: { account_ref: { exists: true, is_active: true, name: 'Acme' } } },
    { id: 'r2', name: 'Repair', amount: null, stage: 'won', account_ref: null, due_date: '2020-01-02' },
  ],
  total: 120,
};

describe('RecordTableComponent', () => {
  const entities = {
    deleteImpact: () => of({ blocked_by: [], cascades: [], reason_required: false }), delete: vi.fn(() => of({})), restoreOperation: vi.fn(() => of({ restored: 1, failed: [] })),
    clone: vi.fn(() => of({ id: 'r9' })), update: vi.fn((..._: unknown[]) => of({})),
  };
  beforeEach(() => vi.clearAllMocks());

  function create(list: TestList = LIST, { phone = false, special = {} as Partial<EntityRouteOverride>, canAdd = false } = {}) {
    const { asked, providers } = listProviders(list, entities);
    TestBed.configureTestingModule({
      imports: [RecordTableComponent],
      providers: [
        ...providers, { provide: ScreenService, useValue: { phone: signal(phone) } }, { provide: EntityRouteRegistry, useValue: { get: () => special } },
        { provide: DialogService, useValue: { confirm: async () => true, error: vi.fn(async () => undefined) } },
      ],
    });
    const query = openedList();
    const fixture = TestBed.createComponent(RecordTableComponent);
    fixture.componentRef.setInput('query', query);
    fixture.componentRef.setInput('canAdd', canAdd);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const row = (id: string) => el.querySelector<HTMLElement>(`tr[data-record-id="${id}"]`)!;
    const click = async (target: HTMLElement) => { target.click(); await fixture.whenStable(); fixture.detectChanges(); };
    return { fixture, table: fixture.componentInstance, query, asked, el, row, click };
  }

  it('says every value the way a person reads it', () => {
    const { el, row } = create();
    expect([...el.querySelectorAll('th[data-column]')].map(head => head.getAttribute('data-column'))).toEqual(['name', 'amount', 'stage', 'account_ref', 'due_date']);
    const cells = [...row('r1').querySelectorAll('td')].slice(1, 6);
    expect(cells[0].querySelector('a')?.getAttribute('href')).toBe('/xrm/entity/deal/form?id=r1');
    expect(cells[1].textContent).toContain('1,200');
    expect(cells[1].classList).toContain('num');
    expect(cells[2].querySelector('base-status')?.textContent).toContain('Open');
    expect(cells[3].querySelector('a')?.getAttribute('href')).toBe('/xrm/entity/account/form?id=a1');
    expect(cells[3].textContent).toContain('Acme');
    // A day that has passed stands out while the record is still open.
    expect(cells[4].querySelector('.late')).not.toBeNull();
    expect(row('r2').querySelector('.late')).toBeNull();
  });

  it('writes a day in one calendar and says it in both on hovering', () => {
    const cell = (due_date: string) => {
      TestBed.resetTestingModule();
      TestBed.overrideProvider(UserPreferencesService, { useValue: { timezone: () => 'UTC', calendar: () => 'both', digits: () => null } });
      return create({ ...LIST, rows: [{ id: 'r1', name: 'Fit-out', stage: 'open', due_date }] }).row('r1').querySelectorAll('td')[5].querySelector('span')!;
    };
    expect(cell('2060-01-02').textContent).toBe('2 Jan 2060');
    expect(cell('2060-01-02').title).toMatch(/^2 Jan 2060 \(.+\d{4}\)$/);
    // One that has passed says that as well.
    expect(cell('2020-01-02').textContent?.trim()).toBe('2 Jan 2020');
    expect(cell('2020-01-02').title).toMatch(/· 2 Jan 2020 \(.+\)$/);
  });

  // regression: a draft invoice has no number yet, and its only way in read "—".
  it('goes by the name of its type while its first column says nothing', () => {
    const { row } = create({ ...LIST, rows: [{ id: 'r1', name: null, amount: 5 }] });
    const link = row('r1').querySelector('.cell-link');
    expect(link?.textContent).not.toContain('—');
    expect(link?.textContent?.trim()).toBeTruthy();
  });

  it('sorts by its headings and says so', () => {
    const { fixture, asked, el } = create();
    el.querySelector<HTMLElement>('th[data-column="amount"] .sort')!.click();
    fixture.detectChanges();
    expect(el.querySelector('th[data-column="amount"]')?.getAttribute('aria-sort')).toBe('ascending');
    expect(asked.mock.lastCall?.[0].sort).toEqual({ field: 'amount', descending: false });
  });

  it('gives a registered cell the whole row, and the others the usual one', () => {
    const { row } = create({ columns: [testColumn('name'), testColumn('score', 'number')], rows: [{ id: 'r1', name: 'A', score: 3, most: 5 }] }, {
      special: { cellRenderers: { score: ScoreComponent } },
    });
    expect(row('r1').textContent).toContain('3 of 5');
    expect(row('r1').querySelectorAll('xrm-list-cell').length).toBe(1);
  });

  it('keeps what is ticked from page to page, and lets go when the list is about something else', async () => {
    const { table, query, el, row, click, fixture } = create();
    await click(row('r1').querySelector<HTMLElement>('input')!);
    query.turnTo(2);
    fixture.detectChanges();
    expect([...table.chosen().keys()]).toEqual(['r1']);
    await click(el.querySelector<HTMLElement>('th.tick input')!);
    expect([...table.chosen().keys()]).toEqual(['r1', 'r2']);
    query.search('fit');
    fixture.detectChanges();
    expect(table.chosen().size).toBe(0);
  });

  it('deletes a row and offers to bring it back', async () => {
    const { el, row, asked, click } = create();
    const before = asked.mock.calls.length;
    await click(row('r1').querySelector<HTMLElement>('[data-testid="row-delete"]')!);
    expect(entities.delete).toHaveBeenCalledWith('deal', 'r1', expect.objectContaining({ operationId: expect.any(String) }));
    expect(asked.mock.calls.length).toBe(before + 1);
    await click(el.querySelector<HTMLElement>('[data-testid="undo-delete"] .btn')!);
    expect(entities.restoreOperation).toHaveBeenCalled();
  });

  // regression: "Duplicate" on a row always answered "not implemented".
  it('opens the copy of a row', async () => {
    const { row, click } = create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await click(row('r1').querySelector<HTMLElement>('[data-testid="row-copy"]')!);
    expect(entities.clone).toHaveBeenCalledWith('deal', 'r1');
    expect(navigate).toHaveBeenCalledWith(['/xrm', 'entity', 'deal', 'form'], { queryParams: { id: 'r9' } });
  });

  // negative: what somebody may not do is not offered.
  it('offers no copy and no delete to those who may only read', () => {
    const { row } = create({ ...LIST, allowed: ['read'] });
    expect(row('r1').querySelector('[data-testid="row-copy"], [data-testid="row-delete"]')).toBeNull();
  });

  it('is one card per record on a phone, and a swipe finishes one', async () => {
    const { fixture, el } = create({ ...LIST, fields: [testField('name'), testChoice('status', ['open', 'done'])] }, { phone: true });
    expect(el.querySelector('table')).toBeNull();
    expect(el.querySelectorAll('[data-testid="list-card"]').length).toBe(2);
    fixture.componentInstance['swipe']({ action: 'complete', record: fixture.componentInstance.records()![0] });
    expect(entities.update).toHaveBeenCalledWith('deal', 'r1', { status: 'done' }, 3, { mergeAttributes: false });
  });

  it('goes back to the last page when the records ran out', () => {
    const { query, fixture } = create({ ...LIST, rows: [], total: 60 });
    query.turnTo(9);
    fixture.detectChanges();
    expect(query.asked().page).toBe(2);
  });

  it('says why nothing is shown', () => {
    const { el, query, fixture } = create({ ...LIST, rows: [], total: 0 }, { canAdd: true });
    expect(el.querySelector('[data-empty-action="create"]')).not.toBeNull();
    query.search('zzz');
    fixture.detectChanges();
    el.querySelector<HTMLElement>('[data-empty-action="clear"]')!.click();
    expect(query.narrowed()).toBe(false);
  });
});
