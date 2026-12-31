import { Component, inject, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import type { EntityRecord } from '@attome/xrm';
import { Observable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testChoice, testColumn, testField, testLink } from '../../testing/list';
import { pageProviders } from '../../testing/page-providers';
import { findBlock, providePageBlocks } from './page-blocks';
import { PageContext } from './page-context';
import { NO_ROWS, PageDataService, type PageRows, type PageSource, type RowsAsked, listAddress } from './page-data.service';
import { type PageBinding, type PageDoc, type PageNode, bindingFilters, deviceOf, fillTarget, isVisible, staysInside } from './page-model';
import { PageRuntimeComponent } from './page-runtime.component';

const FLOW = '0190a8a0-0000-7000-8000-0000000000f2';
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error, message: error }, null));

const page = (children: PageNode[], more: Partial<PageDoc> = {}): PageDoc => ({
  page_type: 'record', title_en: 'Account', title_ar: 'الحساب', root: { id: 'main', type: 'container', children }, ...more,
});

const DEALS: PageRows = {
  entity: 'deal', kind: 'list', total: 2, filters: [],
  columns: [testColumn('id'), testColumn('name'), testColumn('stage', 'choice'), testColumn('amount', 'number'), testColumn('account_ref', 'lookup')],
  records: [
    { id: 'd1', name: 'Cooling', stage: 'in_talks', amount: 1200, account_ref: 'a1', __lookups: { account_ref: { exists: true, is_active: true, name: 'Najd' } } },
    { id: 'd2', name: 'Heating', stage: 'won', amount: 300, account_ref: 'a1' },
  ],
};
const DEAL = {
  id: 'e2', name: 'Deal', plural_name: 'Deals', relationships: [], primary_name_attribute: 'name',
  fields: [testField('name', 'text', { display_name: 'Deal' }), testChoice('stage', ['in_talks', 'won']), testField('amount', 'number', { display_name: 'Worth' }), testLink('account_ref', 'account')],
};
const ACCOUNT = {
  id: 'e1', name: 'Account', plural_name: 'Accounts', relationships: [], primary_name_attribute: 'name',
  fields: [testField('name', 'text', { display_name: 'Company' }), testChoice('status', ['open', 'closed']), testField('is_vip', 'bool', { display_name: 'Important' })],
};
const RECORD: EntityRecord = { id: 'a1', entity_id: 'e1', data: { name: 'Najd', status: 'open', is_vip: true }, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', row_version: 1 };

describe('page model (T2-T2)', () => {
  it('navigates only inside the app', () => {
    expect(fillTarget('/xrm/entity/contact/form?id={id}', 'c1')).toBe('/xrm/entity/contact/form?id=c1');
    expect(fillTarget('/xrm/entity/contact/form?id={id}', null)).toBeNull();
    for (const outside of ['https://evil.example/x', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) expect(staysInside(outside)).toBe(false);
  });

  it('a condition that cannot be decided hides the part', () => {
    const node = { id: 'n', type: 'text' as const, props: { visible: { when: { field: 'status', op: 'eq' as const, value: 'open' } } } };
    expect(isVisible(node, { roles: [], device: 'desktop', holds: () => null })).toBe(false);
    expect(isVisible(node, { roles: [], device: 'desktop', holds: () => true })).toBe(true);
  });

  it('turns a binding into query filters, every value as text', () => {
    expect(bindingFilters({ entity: 'opportunity', related_by: 'account_ref', where: [{ field: 'stage', op: 'in', value: ['proposal'] }, { field: 'is_open', op: 'eq', value: true }, { field: 'note', op: 'is_null' }] }, 'a1'))
      .toEqual([{ field: 'account_ref', op: 'eq', value: 'a1' }, { field: 'stage', op: 'in', value: ['proposal'] }, { field: 'is_open', op: 'eq', value: 'true' }, { field: 'note', op: 'is_null' }]);
    expect(bindingFilters({ view: 'v1' }, 'a1')).toEqual([]);
  });

  it('counts a phone where the rest of the app does', () => {
    expect([360, 720, 721, 1023, 1024].map(deviceOf)).toEqual(['phone', 'phone', 'tablet', 'tablet', 'desktop']);
  });

  it('shows the same records on the list of their type', () => {
    expect(listAddress({ view: 'v1' }, { ...DEALS, filters: [{ field: 'stage', op: 'eq', value: 'won' }] })).toBe('/xrm/entity/deal/list?view=v1');
    const related = { entity: 'deal', related_by: 'account_ref' };
    expect(decodeURIComponent(listAddress(related, { ...DEALS, filters: bindingFilters(related, 'a1') })!)).toBe('/xrm/entity/deal/list?filters=[{"field":"account_ref","op":"eq","value":"a1"}]');
    expect(listAddress({ query: 'q1' }, DEALS)).toBeNull();
  });
});

describe('PageRuntimeComponent (T2-T2)', () => {
  const rows = vi.fn((_binding: PageBinding, _record: string | null, _asked?: RowsAsked): Observable<PageRows> => of(DEALS));
  const data = {
    inApp: true,
    page: vi.fn((_id: string): Observable<PageDoc> => of(page([]))),
    myRoles: vi.fn(() => of(['Sales Rep'])),
    schema: vi.fn((entity: string) => (entity === 'deal' ? of(DEAL) : entity === 'account' ? of(ACCOUNT) : refused(404, 'not_found'))),
    rows,
    record: vi.fn((_entity: string, _id: string) => of(RECORD)),
    component: vi.fn(),
    route: (target: string) => target,
    startFlow: vi.fn((_id: string, _entity: string | null, _record: string | null): Observable<unknown> => of({})),
    runAction: vi.fn((_id: string, _entity: string | null, _record: string | null): Observable<unknown> => of({})),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    rows.mockImplementation(() => of(DEALS));
    data.page.mockImplementation(() => of(page([])));
    TestBed.configureTestingModule({
      providers: [...pageProviders({}), { provide: PageDataService, useValue: data satisfies Record<keyof PageSource, unknown> }],
    });
  });

  function render(doc: PageDoc | null, given: Record<string, unknown> = { entity: 'account', record: 'a1' }) {
    const fixture = TestBed.createComponent(PageRuntimeComponent);
    if (doc) fixture.componentRef.setInput('page', doc);
    for (const [name, value] of Object.entries(given)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  const node = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-node="${id}"]`);
  /** Whether a part of the page is there to see. */
  const seen = (root: HTMLElement, id: string) => !!node(root, id) && !node(root, id)!.hidden;

  it('draws every kind of part, and keeps a broken one in its own place', () => {
    rows.mockImplementation(binding => (binding.view === 'broken' ? refused(500, 'internal') : of(DEALS)));
    const { root } = render(page([
      { id: 'intro', type: 'text', props: { text_en: 'Welcome' } },
      { id: 'facts', type: 'form', props: { fields: ['name', 'is_vip'] } },
      { id: 'broken', type: 'list', binding: { view: 'broken' } },
      { id: 'total', type: 'metric', binding: { query: 'q1' }, props: { title_en: 'Worth' } },
      { id: 'by_name', type: 'chart', binding: { query: 'q1' }, props: { title_en: 'By name' } },
      { id: 'more', type: 'tabs', children: [
        { id: 'tab_a', type: 'text', props: { title_en: 'A', text_en: 'First' } },
        { id: 'tab_b', type: 'text', props: { title_en: 'B', text_en: 'Second' } },
      ] },
    ]));
    expect(root.querySelector('h1')?.textContent).toContain('Account');
    expect(node(root, 'intro')?.textContent).toContain('Welcome');
    // The record's fields by their names, a yes as a word.
    expect(node(root, 'facts')?.textContent).toMatch(/Company\s*Najd/);
    expect(node(root, 'facts')?.textContent).toMatch(/Important\s*ui\.yes/);
    expect(node(root, 'broken')?.querySelector('[data-node-error]')?.textContent).toContain('words for the error');
    expect(node(root, 'total')?.querySelector('[data-metric]')?.textContent).toBe('1,200');
    expect(node(root, 'by_name')?.querySelector('attome-dashboard-chart')).not.toBeNull();
    expect(node(root, 'tab_a')?.textContent).toContain('First');
    expect(node(root, 'tab_b')).toBeNull();
    [...root.querySelectorAll<HTMLElement>('[role="tab"]')][1].click();
    TestBed.tick();
    expect(node(root, 'tab_b')?.textContent).toContain('Second');
  });

  // regression: custom pages showed code names, choice codes and ids.
  it('names a list’s columns and values as a list of the app does', () => {
    const { root } = render(page([{ id: 'deals', type: 'list', binding: { view: 'v1' }, props: { title_en: 'Deals' } }]));
    const table = node(root, 'deals')!.querySelector('table')!;
    expect([...table.querySelectorAll('th')].map(cell => cell.textContent?.trim())).toEqual(['Deal', 'stage', 'Worth', 'account_ref']);
    const [first] = table.querySelectorAll('tbody tr');
    expect(first.querySelector('a')?.getAttribute('href')).toBe('/xrm/entity/deal/form?id=d1');
    expect(first.textContent).toMatch(/Cooling.*In talks.*1,200.*Najd/s);
    expect(table.textContent).not.toMatch(/in_talks|d1/);
  });

  it('shows parts by role, screen size and a condition on the record, and a section only when something in it shows', () => {
    const { root } = render(page([
      { id: 'for_sales', type: 'text', props: { text_en: 's', visible: { roles: ['Sales Rep'] } } },
      { id: 'for_finance', type: 'text', props: { text_en: 'f', visible: { roles: ['Finance'] } } },
      { id: 'phone_only', type: 'text', props: { text_en: 'p', visible: { devices: ['phone'] } } },
      { id: 'when_open', type: 'text', props: { text_en: 'o', visible: { when: { field: 'status', op: 'eq', value: 'open' } } } },
      { id: 'when_closed', type: 'text', props: { text_en: 'c', visible: { when: { field: 'status', op: 'eq', value: 'closed' } } } },
      { id: 'finance', type: 'container', props: { title_en: 'Money' }, children: [{ id: 'inner', type: 'text', props: { text_en: 'x', visible: { roles: ['Finance'] } } }] },
    ]));
    expect(['for_sales', 'for_finance', 'phone_only', 'when_open', 'when_closed', 'finance'].map(id => seen(root, id))).toEqual([true, false, false, true, false, false]);
  });

  // regression: a yes/no condition was sent as `true`, refused by the server, and the part vanished.
  it('decides a yes/no condition on the record', () => {
    const vip = (value: boolean) => ({ visible: { when: { field: 'is_vip', op: 'eq' as const, value } } });
    const { root } = render(page([{ id: 'vip', type: 'text', props: { text_en: 'v', ...vip(true) } }, { id: 'other', type: 'text', props: { text_en: 'n', ...vip(false) } }]));
    expect([seen(root, 'vip'), seen(root, 'other')]).toEqual([true, false]);
  });

  it('opens a row where its page says, and starts a flow with a button, saying that it did', () => {
    const { fixture, root } = render(page([
      { id: 'list', type: 'list', binding: { view: 'v1' }, events: [{ on: 'select', do: 'navigate', target: '/xrm/pages/p2?record={id}' }] },
      { id: 'renew', type: 'button', props: { label_en: 'Renew' }, binding: { record: 'current' }, events: [{ on: 'click', do: 'start_flow', target: FLOW }] },
      { id: 'win', type: 'list', binding: { view: 'v2' }, props: { label_en: 'Win' }, events: [{ on: 'select', do: 'run_action', target: 'deal.win' }] },
    ]));
    expect(node(root, 'list')?.querySelector('tbody a')?.getAttribute('href')).toBe('/xrm/pages/p2?record=d1');
    node(root, 'renew')!.querySelector('button')!.click();
    fixture.detectChanges();
    expect(data.startFlow).toHaveBeenCalledWith(FLOW, 'account', 'a1');
    expect(node(root, 'renew')?.querySelector('[role="status"]')?.textContent).toContain('pageRuntime.started');

    data.runAction.mockReturnValueOnce(refused(403, 'forbidden'));
    const start = node(root, 'win')!.querySelectorAll<HTMLElement>('[data-start]')[1];
    expect(start.textContent?.trim()).toBe('Win');
    start.click();
    fixture.detectChanges();
    expect(data.runAction).toHaveBeenCalledWith('deal.win', 'deal', 'd2');
    expect(node(root, 'win')?.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });

  it('keeps to the records of the page’s record, and leaves out a type that is not there for this person', () => {
    rows.mockImplementation(binding => (binding.entity === 'invoice' ? refused(404, 'not_found') : of({ ...DEALS, total: 30, filters: bindingFilters(binding, 'a1') })));
    const deals = { entity: 'deal', related_by: 'account_ref' };
    const { root } = render(page([
      { id: 'deals', type: 'list', binding: deals, props: { title_en: 'Deals' } },
      { id: 'count', type: 'metric', binding: deals, props: { title_en: 'Deals' } },
      { id: 'invoices', type: 'list', binding: { entity: 'invoice', related_by: 'account_ref' } },
    ]));
    expect(rows).toHaveBeenCalledWith(deals, 'a1', expect.objectContaining({ page: 1, size: 10 }));
    // The page's own record is the same on every row, so its column says nothing.
    expect([...node(root, 'deals')!.querySelectorAll('th')].map(cell => cell.textContent?.trim())).toEqual(['Deal', 'stage', 'Worth']);
    expect(node(root, 'deals')?.querySelector('[data-all]')?.getAttribute('href')).toContain('/xrm/entity/deal/list?filters=');
    expect(node(root, 'deals')?.querySelector('base-pager')).not.toBeNull();
    expect(node(root, 'count')?.querySelector('[data-metric]')?.textContent).toBe('30');
    expect(seen(root, 'invoices')).toBe(false);
  });

  // regression: when the last records of the last page were gone, the list said it was empty although there were others.
  it('goes back to the last page that has records', () => {
    let total = 21;
    rows.mockImplementation((_binding, _record, asked) => of({ ...DEALS, total, records: (asked?.page ?? 1) > Math.ceil(total / 10) ? [] : DEALS.records }));
    const { fixture, root } = render(page([{ id: 'deals', type: 'list', binding: { entity: 'deal' } }]));
    const settle = () => { for (let round = 0; round < 3; round++) fixture.detectChanges(); };
    const asked = () => rows.mock.lastCall?.[2]?.page;
    const next = () => { node(root, 'deals')!.querySelector<HTMLElement>('base-pager [data-testid="pager-next"]')!.click(); settle(); };
    next();
    next();
    expect(asked()).toBe(3);
    total = 12;
    fixture.componentInstance.again();
    settle();
    expect(asked()).toBe(2);
    expect(node(root, 'deals')!.querySelectorAll('tbody tr').length).toBe(2);
  });

  it('tells a story in order, the latest first', () => {
    rows.mockImplementation(() => of({
      ...DEALS, columns: [testColumn('id'), testColumn('name'), testColumn('closed_on', 'date')],
      records: [{ id: 'd1', name: 'Older', closed_on: '2026-11-02' }, { id: 'd2', name: 'Newer', closed_on: '2026-12-02' }],
    }));
    const { root } = render(page([{ id: 'story', type: 'timeline', binding: { entity: 'deal' } }]));
    expect([...node(root, 'story')!.querySelectorAll('ol.timeline > li')].map(line => line.querySelector('strong')?.textContent?.trim())).toEqual(['Newer', 'Older']);
    expect(node(root, 'story')?.textContent).toContain('2 Dec 2026');
  });

  it('loads a published page, says when there is none, and offers another try when it does not load', () => {
    data.page.mockImplementation(() => refused(404, 'not_found'));
    const gone = render(null, { id: 'p404' });
    expect(data.page).toHaveBeenCalledWith('p404');
    expect(gone.root.querySelector('[data-testid="page-missing"]')?.textContent).toContain('pageRuntime.notFound');

    data.page.mockImplementation(() => refused(503, 'unavailable'));
    const down = render(null, { id: 'p1' });
    expect(down.root.textContent).toContain('words for the error');
    data.page.mockImplementation(() => of(page([], { page_type: 'app_home', title_en: 'Back again' })));
    down.root.querySelector('button')!.click();
    down.fixture.detectChanges();
    down.fixture.detectChanges();
    expect(down.root.querySelector('h1')?.textContent).toContain('Back again');
  });

  it('asks for a record when a record page is opened without one, and names the record when it has one', () => {
    const alone = render(page([{ id: 'facts', type: 'form' }]), {});
    expect(alone.root.textContent).toContain('pageRuntime.needsRecord');
    expect(render(page([])).root.querySelector('base-page-header')?.textContent).toContain('Najd');
  });

  it('reads everything again when something beside the page changed it', () => {
    const { fixture } = render(page([{ id: 'deals', type: 'list', binding: { view: 'v1' } }]));
    const before = rows.mock.calls.length;
    fixture.componentInstance.again();
    fixture.detectChanges();
    expect(rows.mock.calls.length).toBe(before + 1);
  });

  // regression: looking at a page before it was published could start its flows and leave the designer.
  it('only shows itself in a preview: links lead nowhere, and nothing starts', () => {
    const { fixture, root } = render(page([
      { id: 'list', type: 'list', binding: { view: 'v1' }, events: [{ on: 'select', do: 'navigate', target: '/xrm/pages/p2?record={id}' }] },
      { id: 'renew', type: 'button', props: { label_en: 'Renew' }, events: [{ on: 'click', do: 'start_flow', target: FLOW }] },
    ]), { entity: 'account', record: 'a1', still: true });
    const went = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    node(root, 'list')!.querySelector('tbody a')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    node(root, 'renew')!.querySelector('button')!.click();
    fixture.detectChanges();
    expect(went).not.toHaveBeenCalled();
    expect(data.startFlow).not.toHaveBeenCalled();
    expect(node(root, 'renew')?.querySelector('[role="status"]')?.textContent).toContain('pageRuntime.still');
  });

  it('shows itself in the language of a preview', () => {
    const { root } = render(page([{ id: 'intro', type: 'text', props: { text_en: 'Welcome', text_ar: 'أهلًا' } }]), { entity: 'account', record: 'a1', previewArabic: true });
    expect(root.querySelector('[data-testid="page-runtime"]')?.getAttribute('dir')).toBe('rtl');
    expect(root.textContent).toContain('الحساب');
    expect(root.textContent).toContain('أهلًا');
  });
});

@Component({ selector: 'xrm-test-block', standalone: true, template: `<p data-block>{{ node().props?.['text'] }} {{ ctx.site() }}</p>` })
class TestBlockComponent {
  readonly node = input.required<PageNode>();
  protected readonly ctx = inject(PageContext);
}

describe('page blocks (F8-T10)', () => {
  it('finds the last registration of a name', () => {
    const a = { component: 'x.one', load: () => Promise.resolve(TestBlockComponent) };
    const b = { component: 'x.one', load: () => Promise.resolve(TestBlockComponent) };
    expect(findBlock([[a], [b]], 'x.one')).toBe(b);
    expect(findBlock([[a]], 'x.two')).toBeNull();
    expect(findBlock(null, 'x.one')).toBeNull();
    expect(findBlock([[a]], undefined)).toBeNull();
  });

  it('draws a registered block, and says that one nobody registered is not here', async () => {
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({}),
        { provide: PageDataService, useValue: { inApp: true, myRoles: () => of([]), rows: () => of(NO_ROWS), schema: () => refused(404, 'not_found') } },
        providePageBlocks([{ component: 'test.block', load: () => Promise.resolve(TestBlockComponent) }]),
      ],
    });
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const fixture = TestBed.createComponent(PageRuntimeComponent);
    fixture.componentRef.setInput('site', 'shop');
    fixture.componentRef.setInput('page', page([
      { id: 'mine', type: 'custom', component: 'test.block', props: { text: 'Hello' } },
      { id: 'other', type: 'custom', component: 'nobody.block' },
    ], { page_type: 'portal' }));
    fixture.detectChanges();
    // The block's import resolves on a later turn.
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('[data-node="mine"] [data-block]')?.textContent).toContain('Hello shop');
    expect(root.querySelector('[data-node="other"]')?.textContent).toContain('pageRuntime.notHere');
  });
});
