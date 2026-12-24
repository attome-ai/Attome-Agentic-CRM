import { TestBed } from '@angular/core/testing';
import { UnsavedWork, apiErrorOf } from '@attome/base';
import { AdminService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryAdminService, ViewAdminService } from '@attome/xrm/core/query/data';
import { DashboardService, MetricService, type WidgetPreview } from '@attome/xrm/dashboard/data';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testChoice, testField, testLink } from '../../testing/list';
import { TEST_MENU, menuProviders } from '../../testing/menu';
import { DashboardDesignerComponent } from './dashboard-designer.component';

const rec = (id: string, data: Record<string, unknown>, row_version = 1) => ({ id, entity_id: '', data, row_version, created_at: '', updated_at: '' });

const STAGES = { data: { source: 'deal', measures: [{ aggregation: 'count' }], group: { field: 'stage' }, bindings: [{ source: 'parameter', name: 'Period', field: 'closed_on', op: 'range' }] } };
const DEAL = {
  id: 'e1', name: 'Deal', plural_name: 'Deals', relationships: [],
  fields: [
    testField('name', 'text', { display_name: 'Name' }), testChoice('stage', ['in_talks', 'won']), testField('worth', 'currency', { display_name: 'Worth' }),
    testField('closed_on', 'date', { display_name: 'Closed on' }), testLink('seller', 'user_account'),
  ],
};
const PERIOD = { dashboard_id: 'd1', page_id: null, name: 'Period', name_ar: 'الفترة', parameter_type: 'date_range', default_value: '{"start":"2026-01-01","end":"2026-01-31"}', lookup_entity_logicalname: null };
/** What the server says a widget shows. */
const counted = (value: number) => ({
  widget_id: 'w', widget_type: 'metric', render_kind: 'scalar', data_class: 'structured', drillability: 'exact', definition_source: 'draft', as_of: new Date().toISOString(), timezone: 'UTC',
  timezone_source: 'utc', definition_fingerprint: 'fp', applied_filters: [],
  structured: { measures: [{ aggregation: 'count' }], group: null, buckets: [{ key: { kind: 'total' }, label: null, values: [value] }], truncated: false, currencies: [null], mixed_currencies: false },
});

describe('DashboardDesignerComponent (P5-T1)', () => {
  let dashboards: Record<string, ReturnType<typeof vi.fn>>;
  let records: Record<string, ReturnType<typeof vi.fn>>;
  let about: Record<string, unknown>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    about = { name: 'Sales', visibility: 'private', lifecycle_status: 'draft' };
    let made = 0;
    dashboards = {
      loadTree: vi.fn(() => of({
        dashboard: rec('d1', about, 4),
        pages: [rec('p1', { name: 'Overview', name_ar: 'نظرة', sequence: 10 }), rec('p2', { name: 'Team', sequence: 20, is_visible: false })],
        sections: [rec('s1', { page_id: 'p1' }), rec('s2', { page_id: 'p2' })],
        widgetsBySection: new Map([
          ['s1', [
            rec('w1', { widget_type: 'metric', name: 'Won deals', grid_col: 0, grid_row: 0, grid_col_span: 3, grid_row_span: 1, config: JSON.stringify({ data: { ...STAGES.data, group: undefined } }) }),
            rec('w2', { widget_type: 'bar_chart', name: 'By stage', grid_col: 3, grid_row: 0, grid_col_span: 4, grid_row_span: 3, config: JSON.stringify(STAGES) }),
          ]],
          ['s2', []],
        ]),
      })),
      previewWidget: vi.fn((_: string, widget: WidgetPreview) => of({ ...counted(117), widget_type: widget.widget_type })),
      healthCheck: vi.fn(() => of({ blocking: [], broken: [], warnings: [], checked: 2, publishable: true })),
      publishPersonal: vi.fn(() => of({ id: 'd1', lifecycle_status: 'published', visibility: 'private', row_version: 6, version_id: 'v1' })),
      transition: vi.fn(() => of({ id: 'd1', lifecycle_status: 'draft', row_version: 5 })),
      createPage: vi.fn(() => of({ id: 'p9', root_section_id: 's9' })),
      validateWidgetConfig: vi.fn(() => of({ valid: true })),
    };
    records = {
      list: vi.fn((entity: string) => of({ data: entity === 'dashboard_parameter' ? [rec('f1', PERIOD)] : [rec('d2', { name: 'Regions' })], meta: { total: 1, limit: 200, offset: 0 } })),
      getSchema: vi.fn(() => of(DEAL)),
      get: vi.fn((_: string, id: string) => of(rec(id, {}, 1))),
      create: vi.fn((_: string, data: Record<string, unknown>) => of(rec(`n${++made}`, data))),
      update: vi.fn((_: string, id: string, patch: Record<string, unknown>, version: number) => of(rec(id, patch, version + 1))),
      delete: vi.fn(() => of(undefined)),
    };
    TestBed.configureTestingModule({
      imports: [DashboardDesignerComponent],
      providers: [
        ...menuProviders(TEST_MENU),
        { provide: AdminService, useValue: { getSidebar: () => of(TEST_MENU), listEntities: () => of([{ id: 'e1', logicalname: 'deal', name: 'Deal' }, { id: 'e2', logicalname: 'account', name: 'Account' }]) } },
        { provide: DashboardService, useValue: dashboards },
        { provide: EntityService, useValue: records },
        { provide: MetricService, useValue: { all: () => of([{ id: 'm1', name: 'Win rate' }, { id: 'm2', name: 'Margin' }]) } },
        { provide: QueryAdminService, useValue: { listQueries: () => of([{ id: 'q1', name: 'Late invoices', entity_logical_name: 'invoice', is_active: true }]) } },
        { provide: ViewAdminService, useValue: { listAvailable: vi.fn((entity: string) => of([{ id: `v-${entity}`, name: 'All of them', kind: 'list' }, { id: 'v-in', name: 'Deals (Related)', kind: 'list' }])) } },
      ],
    });
  });
  afterEach(() => vi.useRealTimers());

  function render(more: Record<string, string> = {}) {
    const fixture = TestBed.createComponent(DashboardDesignerComponent);
    fixture.componentRef.setInput('id', 'd1');
    for (const [name, value] of Object.entries(more)) fixture.componentRef.setInput(name, value);
    const draw = () => {
      for (let n = 0; n < 3; n++) { fixture.detectChanges(); TestBed.tick(); }
      vi.runAllTimers();
      for (let n = 0; n < 2; n++) { fixture.detectChanges(); TestBed.tick(); }
    };
    draw();
    const root: HTMLElement = fixture.nativeElement;
    const one = <T extends HTMLElement>(selector: string): T => {
      const found = root.querySelector<T>(selector);
      if (!found) throw new Error(`no ${selector}`);
      return found;
    };
    const press = (selector: string) => { one(selector).click(); draw(); };
    const choose = (selector: string, value: string) => { const box = one<HTMLSelectElement>(selector); box.value = value; box.dispatchEvent(new Event('change')); draw(); };
    const write = (selector: string, value: string) => { const box = one<HTMLInputElement>(selector); box.value = value; box.dispatchEvent(new Event('input')); draw(); };
    const find = (testId: string, value: string) => { press(`[data-testid="${testId}"]`); press(`[role="option"][data-value="${value}"]`); };
    const pick = (path: string) => press(`[data-path="${path}"]`);
    const checks = () => [...root.querySelectorAll('[data-check]')].map(check => check.getAttribute('data-check'));
    const key = (name: string, init: KeyboardEventInit = {}) => { one('[data-testid="canvas-tree"]').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init })); draw(); };
    const save = async (button = 'save') => { one(`[data-testid="designer-${button}"]`).click(); for (let n = 0; n < 40; n++) await Promise.resolve(); draw(); };
    const board = () => fixture.debugElement.injector.get(DashboardDesignerComponent)['design'].board()!;
    const widget = (at: number) => board().root.children[0].children[at].props;
    return { root, draw, one, press, choose, write, find, pick, checks, key, save, board, widget };
  }
  const options = (box: HTMLElement) => [...box.querySelectorAll('option')].map(option => option.value);
  /** What the server was last asked to work out. */
  const asked = () => dashboards['previewWidget'].mock.lastCall![1] as WidgetPreview;

  it('draws a page with its real numbers, narrowed as its filters say', () => {
    const { one, root } = render();
    expect(one('[data-widget="w1"]').textContent).toContain('117');
    expect([...root.querySelectorAll('[data-page]')].map(tab => tab.textContent?.trim())).toEqual(['Overview', 'Team']);
    // Only the open page is worked out.
    expect(dashboards['previewWidget']).toHaveBeenCalledTimes(2);
    expect(dashboards['previewWidget'].mock.calls[1]).toEqual(['d1', {
      widget_type: 'bar_chart', config: STAGES, view_id: null, query_id: null, timezone: null, parameters: { Period: { start: '2026-01-01', end: '2026-01-31' } },
      filters: [{ name: 'Period', parameter_type: 'date_range', default_value: PERIOD.default_value }],
    }]);
  });

  it('opens the page its address names', () => {
    const { one } = render({ page: 'p2' });
    expect(one('[data-page="1"]').getAttribute('aria-selected')).toBe('true');
    expect(dashboards['previewWidget']).not.toHaveBeenCalled();
  });

  it('puts a new chart into the first gap, and builds it up until it shows something', () => {
    const { press, find, choose, widget, checks, one } = render();
    press('[data-add="stacked_bar_chart"]');
    expect(widget(2).at).toEqual({ col: 7, row: 0, w: 4, h: 3 });
    expect(checks()).toEqual(['type']);
    expect(one('[data-path="/root/children/0/children/2"]').textContent).toContain('dashboardDesigner.lacks.type');
    find('widget-type', 'deal');
    expect(checks()).toEqual(['group']);
    // A number of records needs no field; a total does, and only of an amount.
    choose('[data-number="0"] [data-how]', 'sum');
    expect(options(one('[data-number="0"] [data-field]'))).toEqual(['', 'worth']);
    choose('[data-number="0"] [data-field]', 'worth');
    choose('[data-testid="widget-group"]', 'stage');
    expect(checks()).toEqual(['split']);
    expect(dashboards['previewWidget']).toHaveBeenCalledTimes(2);
    choose('[data-testid="widget-split"]', 'seller');
    expect(checks()).toEqual([]);
    expect(asked()).toMatchObject({ widget_type: 'stacked_bar_chart', config: { data: { source: 'deal', measures: [{ aggregation: 'sum', field: 'worth' }], group: { field: 'stage' }, series: 'seller' } }, filters: [] });
    // It is called after what it shows until somebody names it.
    expect(widget(2).name).toMatch(/^dashboardDesigner\.by dashboard\.measure\.sum Worth +stage$/);
  });

  // regression: a chart with settings left over from another kind of chart was refused by the server.
  it('draws it another way, and drops what cannot be said that way', () => {
    const { pick, choose, widget } = render();
    pick('/root/children/0/children/1');
    choose('[data-look="threshold"]', '5');
    expect(widget(1).config.data?.presentation).toEqual({ threshold: 5 });
    choose('[data-testid="widget-kind"]', 'donut_chart');
    expect(widget(1)).toMatchObject({ kind: 'donut_chart', name: 'By stage' });
    expect(widget(1).config.data).toEqual({ source: 'deal', measures: [{ aggregation: 'count' }], group: { field: 'stage' } });
  });

  it('moves a widget by key, makes it larger, and says its place in numbers', () => {
    const { pick, key, widget, one, choose } = render();
    pick('/root/children/0/children/0');
    key('ArrowDown', { altKey: true });
    expect(widget(0).at).toEqual({ col: 0, row: 1, w: 3, h: 1 });
    key('ArrowRight', { altKey: true, shiftKey: true });
    // What stands in the way makes room.
    expect(widget(0).at).toEqual({ col: 0, row: 1, w: 4, h: 1 });
    expect(widget(1).at).toEqual({ col: 3, row: 2, w: 4, h: 3 });
    expect(one<HTMLInputElement>('[data-side="row"]').value).toBe('2');
    choose('[data-side="col"]', '40');
    expect(widget(0).at.col).toBe(8);
    key('z', { ctrlKey: true });
    expect(widget(0).at.col).toBe(0);
  });

  it('moves a widget with the pointer in one step that undo takes back', () => {
    const { one, widget, draw, key } = render();
    const at = (type: string, x: number, y: number) => new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
    const pointer = (type: string, x: number, y: number) => Object.assign(at(type, x, y), { pointerId: 1, isPrimary: true });
    one('[data-widget="w1"]').dispatchEvent(pointer('pointerdown', 10, 10));
    // Without a layout a column is 32 pixels wide here, and a row 112 high.
    window.dispatchEvent(pointer('pointermove', 12, 12));
    expect(one('[data-widget="w1"]').getAttribute('data-held')).toBeNull();
    window.dispatchEvent(pointer('pointermove', 10 + 8 * 32, 10 + 112));
    draw();
    expect(one('[data-widget="w1"]').getAttribute('data-held')).toBe('true');
    expect(widget(0).at.col).toBe(0);
    window.dispatchEvent(pointer('pointerup', 10 + 8 * 32, 10 + 112));
    draw();
    expect(widget(0).at).toEqual({ col: 8, row: 1, w: 3, h: 1 });
    // Escape leaves everything where it was.
    one('[data-widget="w1"]').dispatchEvent(pointer('pointerdown', 10, 10));
    window.dispatchEvent(pointer('pointermove', 10, 10 + 3 * 112));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    window.dispatchEvent(pointer('pointerup', 10, 10 + 3 * 112));
    draw();
    expect(widget(0).at.row).toBe(1);
    key('z', { ctrlKey: true });
    expect(widget(0).at).toEqual({ col: 0, row: 0, w: 3, h: 1 });
  });

  it('drops a new widget where the pointer lets it go', () => {
    const { one, draw, widget } = render();
    one('[data-add="metric"]').dispatchEvent(new Event('dragstart'));
    draw();
    const over = (type: string) => Object.assign(new MouseEvent(type, { clientX: 2 * 32 + 5, clientY: 112 + 5, bubbles: true, cancelable: true }), { dataTransfer: null });
    one('[data-testid="board-drop"]').dispatchEvent(over('dragover'));
    draw();
    expect(one('.dd-ghost').style.gridArea).toContain('2 / 3');
    one('[data-testid="board-drop"]').dispatchEvent(over('drop'));
    draw();
    expect(widget(2)).toMatchObject({ kind: 'metric', at: { col: 2, row: 1, w: 3, h: 1 } });
    // The chart that stood there moved down.
    expect(widget(1).at).toEqual({ col: 3, row: 2, w: 4, h: 3 });
  });

  it('lets a filter narrow the widgets that have a field for it', () => {
    const { press, choose, write, board, checks, one } = render();
    press('[data-testid="board-add-filter"]');
    press('[data-filter-kind="entity_lookup"]');
    expect(checks()).toEqual(['filterType']);
    write('[data-filter-name]', 'Seller');
    press('[data-testid="filter-type"]');
    // People are records like any other.
    expect(board().filters[1]).toMatchObject({ name: 'Seller', kind: 'entity_lookup', of: '' });
    press('[data-remove-filter]');
    expect(board().filters).toHaveLength(1);

    press('[data-board-filter="Period"] summary');
    one<HTMLDetailsElement>('[data-board-filter="Period"]').open = true;
    one('[data-board-filter="Period"]').dispatchEvent(new Event('toggle'));
    press('[data-testid="canvas-tree"] [data-path="/root"]');
    expect(options(one('[data-follower="w2"]'))).toEqual(['', 'closed_on', 'created_at', 'modified_at']);
    choose('[data-follower="w2"]', 'created_at');
    expect(asked()).toMatchObject({ config: { data: { bindings: [{ source: 'parameter', name: 'Period', field: 'created_at', op: 'range' }] } } });
    // Renaming it needs nothing from the widgets.
    write('[data-filter-name]', 'Closed in');
    expect(asked()).toMatchObject({ filters: [{ name: 'Closed in' }], config: { data: { bindings: [{ name: 'Closed in' }] } } });
  });

  it('lets one chart follow a click in another', async () => {
    const { pick, choose, press, save } = render();
    pick('/root/children/0/children/0');
    choose('[data-narrower="w2"] [data-through]', 'stage');
    expect(asked().config).toMatchObject({ data: { bindings: [{ name: 'Period' }, { source: 'variable', field: 'stage', op: 'eq' }] } });
    press('[data-testid="canvas-undo"]');
    press('[data-testid="canvas-redo"]');
    await save();
    // The one that is clicked tells it, the other listens, both by the same name.
    const written = new Map(records['update'].mock.calls.map(([, id, patch]) => [id, patch]));
    expect(JSON.parse(written.get('w2').emits)).toEqual(JSON.parse(written.get('w1').listens));
  });

  it('saves only what changed, and shows it to its owner once it is published', async () => {
    const { pick, write, save, one, press } = render();
    pick('/root/children/0/children/1');
    write('xrm-part-settings [data-prop="name"]', 'Deals by stage');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    await save('save');
    expect(records['update'].mock.calls).toEqual([['dashboard_widget', 'w2', { name: 'Deals by stage' }, 1]]);
    expect(records['create']).not.toHaveBeenCalled();
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
    expect(dashboards['publishPersonal']).not.toHaveBeenCalled();
    press('[data-add="divider"]');
    await save('publish');
    expect(records['create'].mock.calls.map(([kind, data]) => [kind, data.widget_type, data.section_id])).toEqual([['dashboard_widget', 'divider', 's1']]);
    expect(dashboards['publishPersonal']).toHaveBeenCalledWith('d1', 4);
    expect(one('.notice[data-tone="good"]').textContent).toContain('dashboardDesigner.published');
  });

  it('keeps a new page together with what stands on it', async () => {
    const { press, save, board, pick, one } = render();
    press('[data-testid="board-add-page"]');
    expect(board().root.children.map(({ props }) => props.name)).toEqual(['Overview', 'Team', 'dashboardDesigner.newPage 3']);
    expect(one('[data-page="2"]').getAttribute('aria-selected')).toBe('true');
    press('[data-add="divider"]');
    expect(board().root.children[2].children).toHaveLength(1);
    await save();
    expect(dashboards['createPage']).toHaveBeenCalledWith('d1', { name: 'dashboardDesigner.newPage 3', name_ar: null, sequence: 30, is_visible: true, settings: null });
    expect(records['create']).toHaveBeenCalledWith('dashboard_widget', expect.objectContaining({ section_id: 's9', widget_type: 'divider' }));
    // Taking the old page out takes its record along.
    press('[data-page="1"]');
    expect(one('[data-testid="page-name"]')).toBeTruthy();
    press('[data-path="/root/children/1"] > [data-testid="canvas-tools"] [data-testid="canvas-remove"]');
    pick('/root');
    await save();
    expect(records['delete'].mock.calls).toEqual([['dashboard_section', 's2'], ['dashboard_page', 'p2']]);
  });

  // regression: changing a published dashboard left it marked as published, and an approved one could not be changed at all.
  it('makes a shared dashboard a draft again, and leads to its review', async () => {
    about = { name: 'Sales', visibility: 'organization', lifecycle_status: 'approved' };
    const { press, save, root, one } = render();
    expect(root.querySelector('[data-testid="designer-publish"]')).toBeNull();
    press('[data-add="divider"]');
    await save();
    expect(dashboards['transition']).toHaveBeenCalledWith('d1', 'start-revision', 4);
    expect(one('base-status').textContent).toContain('Draft');
    expect(one('[data-testid="board-next"] a').getAttribute('href')).toBe('/xrm/entity/attome_dashboard/form?id=d1');
  });

  // negative: something the server cannot store never leaves the page.
  it('says what to fix before it saves', async () => {
    const { press, find, choose, save, one, board } = render();
    press('[data-add="metric"]');
    find('widget-type', 'deal');
    choose('[data-number="0"] [data-how]', 'avg');
    press('[data-page="0"]');
    await save();
    expect(records['create']).not.toHaveBeenCalled();
    expect(one('[role="alert"]').textContent).toContain('canvas.fixFirst');
    expect(one('[data-path="/root/children/0/children/2"]').getAttribute('aria-selected')).toBe('true');
    expect(board().root.children[0].children).toHaveLength(3);
  });

  it('shows what the server found, and leads there', async () => {
    dashboards['healthCheck'] = vi.fn(() => of({
      blocking: [{ code: 'missing_metric', message: 'metric 7 is gone', page_id: null, widget_id: 'w2' }], broken: [{ widget_id: 'w2' }], warnings: [], checked: 2, publishable: false,
    }));
    const { press, save, root, one, pick } = render();
    pick('/root');
    press('[data-add="divider"]');
    await save('publish');
    expect(root.querySelector('[data-testid="board-checks"]')?.textContent).toContain('dashboardForm.problems.missing_metric');
    expect(root.textContent).not.toContain('metric 7 is gone');
    // What keeps it from working is not shown to its owner either.
    expect(dashboards['publishPersonal']).not.toHaveBeenCalled();
    expect(one('[data-path="/root/children/0/children/1"]').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps what was not saved, and goes on from there', async () => {
    const { press, save, one } = render();
    press('[data-add="divider"]');
    press('[data-page="0"]');
    press('[data-add="rich_text"]');
    records['create'].mockImplementationOnce((_: string, data: Record<string, unknown>) => of(rec('n1', data)))
      .mockImplementationOnce(() => throwError(() => apiErrorOf(503, { error: 'unavailable', message: 'down' }, null)));
    await save();
    expect(one('[role="alert"]').textContent).toContain('words for the error');
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    await save();
    // The first one is not made twice.
    expect(records['create'].mock.calls.map(([, data]) => data.widget_type)).toEqual(['divider', 'rich_text', 'rich_text']);
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('copies widgets to another page, and keeps what narrowed them there', () => {
    const { pick, key, press, board } = render();
    pick('/root/children/0/children/1');
    key('c', { ctrlKey: true });
    press('[data-page="1"]');
    key('v', { ctrlKey: true });
    const [copy] = board().root.children[1].children;
    expect(copy.props).toMatchObject({ kind: 'bar_chart', name: 'By stage', at: { col: 0, row: 0, w: 4, h: 3 }, bindings: [{ source: 'parameter', name: 'f1' }] });
    expect(copy.id).not.toBe('w2');
  });

  it('takes a widget to another page', () => {
    const { pick, choose, board, one } = render();
    pick('/root/children/0/children/0');
    choose('[data-testid="widget-page"]', 'p2');
    expect(board().root.children.map(({ children }) => children.map(({ id }) => id))).toEqual([['w2'], ['w1']]);
    expect(one('[data-page="1"]').getAttribute('aria-selected')).toBe('true');
    expect(one('[data-path="/root/children/1/children/0"]').getAttribute('aria-selected')).toBe('true');
  });

  it('offers the lists of a record type by name, but not those that show inside a record', () => {
    const { press, find, one, choose, widget } = render();
    press('[data-add="table"]');
    find('widget-type', 'account');
    expect(options(one('[data-testid="widget-list"]'))).toEqual(['', 'v-account']);
    choose('[data-testid="widget-list"]', 'v-account');
    expect(widget(2)).toMatchObject({ view: 'v-account', query: null, name: 'All of them' });
    expect(asked()).toMatchObject({ widget_type: 'table', view_id: 'v-account', query_id: null });
    choose('[data-testid="widget-from"]', 'query');
    find('widget-query', 'q1');
    expect(widget(2)).toMatchObject({ view: null, query: 'q1', name: 'Late invoices' });
  });

  it('writes a text in two languages, and shows each in its own', () => {
    const { press, write, one, widget } = render();
    press('[data-add="rich_text"]');
    write('[data-text="en"]', 'Read this first');
    write('[data-text="ar"]', 'اقرأ هذا أولًا');
    expect(widget(2).config).toEqual({ content: 'Read this first', content_ar: 'اقرأ هذا أولًا' });
    expect(one('[data-path="/root/children/0/children/2"]').textContent).toContain('Read this first');
  });

  it('takes rules only once they can be read and mean something', () => {
    const { press, choose, widget, root } = render();
    press('[data-add="declarative_widget"]');
    choose('[data-testid="widget-rules"]', '{ "layout": ');
    expect(root.textContent).toContain('dashboardDesigner.notJson');
    expect(dashboards['validateWidgetConfig']).not.toHaveBeenCalled();
    dashboards['validateWidgetConfig'].mockReturnValueOnce(of({ valid: false, errors: ['layout: unknown'] }));
    choose('[data-testid="widget-rules"]', '{ "layout": "x" }');
    expect(root.textContent).toContain('layout: unknown');
    expect(widget(2).config).toEqual({});
    choose('[data-testid="widget-rules"]', '{ "layout": "table" }');
    expect(widget(2).config).toEqual({ layout: 'table' });
  });

  it('shows the page as people see it, with filters that work', () => {
    const { press, root, one } = render();
    press('[data-testid="designer-preview"]');
    expect(one('[data-testid="board-preview"]').textContent).toContain('117');
    expect(one('xrm-canvas').hidden).toBe(true);
    expect(root.querySelector('[data-testid="board-filters"] xrm-dashboard-filter')).not.toBeNull();
    expect(root.querySelector('[data-testid="board-add-page"]')).toBeNull();
  });

  it('says so when there is nothing here to design', () => {
    dashboards['loadTree'].mockReturnValue(throwError(() => apiErrorOf(404, { error: 'not_found', message: 'nope' }, null)));
    expect(render().one('a.btn-primary').getAttribute('href')).toBe('/xrm/entity/attome_dashboard/list');
    TestBed.resetTestingModule();
  });

  it('sends whoever opens an archived dashboard to its form', () => {
    about = { name: 'Old', visibility: 'private', lifecycle_status: 'archived' };
    const { root, one } = render();
    expect(root.querySelector('xrm-designer')).toBeNull();
    expect(one('a.btn-primary').getAttribute('href')).toBe('/xrm/entity/attome_dashboard/form?id=d1');
  });
});
