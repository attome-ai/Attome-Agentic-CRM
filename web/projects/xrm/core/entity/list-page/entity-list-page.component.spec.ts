import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityRouteRegistry } from '@attome/xrm/core/entity/data';
import type { AvailableView } from '@attome/xrm/core/query/data';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestList, listProviders, testField, testView } from '../../../testing/list';
import { CHART_VIEW_LOADER, EntityListPageComponent } from './entity-list-page.component';

@Component({ selector: 'xrm-test-chart', template: 'chart of {{ view().id }}' })
class TestChartComponent { readonly view = input.required<AvailableView>(); }

const VIEWS = [
  testView({ id: 'all' }), testView({ id: 'board', kind: 'kanban', is_default: false, view_metadata: { state_field: 'status' } }),
  testView({ id: 'chart', kind: 'chart', is_default: false }),
];

describe('EntityListPageComponent', () => {
  const loadChart = vi.fn(() => Promise.resolve(TestChartComponent) as Promise<never>);
  beforeEach(() => vi.clearAllMocks());

  async function create(url = '/xrm/entity/contact/list', list: TestList = {}, special = {}) {
    TestBed.configureTestingModule({
      imports: [EntityListPageComponent],
      providers: [
        ...listProviders({ views: VIEWS, fields: [testField('name'), testField('status')], rows: [{ id: 'r1', name: 'Sara' }], ...list }).providers,
        { provide: MenuService, useValue: { listName: () => 'Contacts', offers: () => true } }, { provide: CHART_VIEW_LOADER, useValue: loadChart },
        { provide: EntityRouteRegistry, useValue: { get: () => special } },
      ],
    });
    // What the page draws only when asked for (AA14-T6) is resolved before the first one is made.
    await TestBed.compileComponents();
    const router = TestBed.inject(Router);
    vi.spyOn(router, 'url', 'get').mockReturnValue(url);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(EntityListPageComponent);
    fixture.componentRef.setInput('name', 'contact');
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    return { page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, navigate, settle };
  }

  it('says what it lists and how many there are', async () => {
    const { el } = await create();
    expect(el.querySelector('h1')?.textContent).toContain('Contacts');
    expect(el.textContent).toContain('recordList.count 1 1');
    expect(el.querySelector('[data-testid="record-table"]')).not.toBeNull();
    // What draws a chart is fetched the first time one is shown.
    expect(loadChart).not.toHaveBeenCalled();
  });

  it('draws the records the way the address says', async () => {
    const { el } = await create('/xrm/entity/contact/list?view=board');
    expect(el.querySelector('xrm-kanban-board')).not.toBeNull();
  });

  it('shows a chart, and says so when it could not be loaded', async () => {
    expect((await create('/xrm/entity/contact/list?view=chart')).el.textContent).toContain('chart of chart');
    TestBed.resetTestingModule();
    loadChart.mockReturnValueOnce(Promise.reject(new Error('chunk')));
    const { page, settle } = await create('/xrm/entity/contact/list?view=chart');
    await settle();
    expect(page.chartFailed()).toBe(true);
    expect(page.chart()).toBeNull();
  });

  it('opens an empty form, of the chosen kind and with the values it is given (A27-T4)', async () => {
    const { page, navigate } = await create();
    page.onCreate();
    page.onCreate('partner', { status: 'open' });
    expect(navigate.mock.calls).toEqual([
      [['/xrm', 'entity', 'contact', 'form'], undefined],
      [['/xrm', 'entity', 'contact', 'form'], { queryParams: { record_type: 'partner', status: 'open' } }],
    ]);
  });

  it('goes to a page of its own where a new record starts there', async () => {
    const { page, navigate } = await create('/list', {}, { newPage: '/xrm/admin/workflow/definitions/new' });
    page.onCreate();
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/workflow/definitions/new'], undefined);
  });

  // negative: "New" is not offered to those who may only read.
  it('offers "New" only to those who may add', async () => {
    expect((await create()).el.querySelector('[data-testid="new-record"]')).not.toBeNull();
    TestBed.resetTestingModule();
    expect((await create(undefined, { allowed: ['read'] })).el.querySelector('[data-testid="new-record"]')).toBeNull();
  });
});
