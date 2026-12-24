import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import {
  DashboardParameter, DashboardService, DashboardTree, DashboardVariableBusService, PageDataResponse, PublishedState,
} from '@attome/xrm/dashboard/data';
import { testChoice } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { DashboardViewerComponent, refreshIntervalMinutes } from './dashboard-viewer.component';

@Component({ selector: 'xrm-elsewhere', standalone: true, template: 'another page' })
class ElsewhereComponent {}

function record(entity_id: string, id: string, data: Record<string, unknown>): EntityRecord {
  return { id, entity_id, data, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', row_version: 0 };
}

const page = (id: string, name: string, settings?: Record<string, unknown>): EntityRecord =>
  record('dashboard_page', id, settings ? { name, settings: JSON.stringify(settings) } : { name });

function parameter(name: string, parameter_type: DashboardParameter['parameter_type'] = 'text', part: Partial<DashboardParameter> = {}): DashboardParameter {
  return { id: `param-${name}`, name, name_ar: null, page_id: null, parameter_type, default_value: null, lookup_entity: null, ...part };
}

const answer = (page_id: string, ...widgets: string[]): PageDataResponse => ({
  page_id, definition_source: 'published', published_version_number: 1, widgets: widgets.map(widget_id => ({ widget_id })), reads: 0, over_query_budget: false,
});

interface Options {
  pages?: EntityRecord[];
  parameters?: DashboardParameter[];
  state?: PublishedState;
  draft?: string;
  embedded?: boolean;
  /** Widgets on the first page. */
  widgets?: EntityRecord[];
  allowed?: string[];
  pageData?: ReturnType<typeof vi.fn>;
}

function stubs(options: Options) {
  const pages = options.pages ?? [page('p1', 'Overview')];
  const section = record('dashboard_section', 's1', { page_id: pages.at(0)?.id });
  const tree: DashboardTree = {
    dashboard: record('attome_dashboard', 'd1', { name: 'Sales overview', description: 'How sales are doing' }),
    pages, sections: options.widgets ? [section] : [], widgetsBySection: new Map([['s1', options.widgets ?? []]]),
  };
  const state = options.state ?? 'published';
  const asked = {
    loadTree: vi.fn(() => of(tree)),
    loadPublished: vi.fn(() => of({
      state, versionId: 'ver-1', versionNumber: 1, tree: state === 'none' ? null : tree, parameters: options.parameters ?? [],
    })),
    pageData: options.pageData ?? vi.fn((_: string, id: string) => of(answer(id))),
    list: vi.fn(() => of({
      data: (options.parameters ?? []).map(({ id, ...data }) => record('dashboard_parameter', id, { ...data })), meta: { total: 0, limit: 100, offset: 0 },
    })),
  };
  const getSchema = (entity: string) => of({
    id: entity, name: entity, plural_name: entity, relationships: [], allowed_actions: options.allowed ?? ['read'],
    fields: entity === 'deal' ? [testChoice('stage', ['won', 'lost'])] : [],
  });
  const providers = [
    ...pageProviders({}),
    { provide: EntityService, useValue: { list: asked.list, getSchema } },
    { provide: DashboardService, useValue: asked },
  ];
  return { asked, providers };
}

function setup(options: Options = {}) {
  const { asked, providers } = stubs(options);
  TestBed.configureTestingModule({ imports: [DashboardViewerComponent], providers });
  const fixture: ComponentFixture<DashboardViewerComponent> = TestBed.createComponent(DashboardViewerComponent);
  fixture.componentRef.setInput('id', 'd1');
  if (options.draft !== undefined) fixture.componentRef.setInput('draft', options.draft);
  if (options.embedded) fixture.componentRef.setInput('embedded', true);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return { asked, fixture, host, viewer: fixture.componentInstance, mark: (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
}

/** The viewer at an address of its own. */
async function visit(url: string, options: Options = {}) {
  const { asked, providers } = stubs(options);
  TestBed.configureTestingModule({
    providers: [...providers, provideRouter([
      { path: 'xrm/dashboard/view', component: DashboardViewerComponent },
      { path: '**', component: ElsewhereComponent },
    ], withComponentInputBinding())],
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  return {
    asked, harness, router: TestBed.inject(Router),
    viewer: harness.routeDebugElement?.componentInstance as DashboardViewerComponent,
  };
}

const sent = (pageData: ReturnType<typeof vi.fn>) => pageData.mock.lastCall?.[2] as { parameters: Record<string, unknown>; preview: boolean };

describe('DashboardViewerComponent', () => {
  describe('its pages', () => {
    // regression: a page somebody had hidden was shown to everybody.
    it('leaves out the ones that are hidden', () => {
      const { viewer, asked } = setup({ pages: [record('dashboard_page', 'p1', { name: 'Not ready', is_visible: false }), page('p2', 'Overview'), page('p3', 'Team')] });
      expect(viewer.pages().map(({ id }) => id)).toEqual(['p2', 'p3']);
      expect(asked.pageData.mock.lastCall![1]).toBe('p2');
    });

    it('has a tab for each page, and opens the first', () => {
      const { mark, viewer } = setup({ pages: [page('p1', 'Overview'), page('p2', 'Details')] });

      const tabs = [...mark('dashboard-pages')!.querySelectorAll('[role="tab"]')];
      expect(tabs.map(tab => tab.textContent?.trim())).toEqual(['Overview', 'Details']);
      expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(['true', 'false']);
      expect(viewer.selectedPageId()).toBe('p1');
    });

    it('needs no tabs for a single page', () => {
      expect(setup().mark('dashboard-pages')).toBeNull();
    });

    it('asks for the numbers of a page when it is opened', () => {
      const { mark, fixture, asked } = setup({ pages: [page('p1', 'Overview'), page('p2', 'Details')] });

      mark('dashboard-pages')!.querySelectorAll<HTMLElement>('[role="tab"]')[1].click();
      fixture.detectChanges();

      expect(mark('dashboard-pages')!.querySelector('[aria-selected="true"]')?.textContent?.trim()).toBe('Details');
      expect(asked.pageData).toHaveBeenLastCalledWith('d1', 'p2', { parameters: {}, cross_filters: {}, preview: false });
    });

    it('says when there is nothing on it yet, and offers the designer to who may change it', () => {
      const { mark } = setup({ pages: [], allowed: ['read', 'update'] });

      expect(mark('dashboard-empty')?.textContent).toContain('dashboard.viewer.noPagesYet');
      expect(mark('dashboard-empty')?.querySelector('[data-empty-action="design"]')?.getAttribute('href')).toBe('/xrm/dashboard/d1/design');
    });

    it('offers no change to who may only read', () => {
      const { mark } = setup({ pages: [] });

      expect(mark('dashboard-empty')?.querySelector('a')).toBeNull();
      expect(mark('edit-dashboard')).toBeNull();
    });
  });

  describe('what is published (D-521)', () => {
    it('shows the published version, never the draft, with one request for all widgets of the page', () => {
      const { asked } = setup();

      expect(asked.loadPublished).toHaveBeenCalledWith('d1');
      expect(asked.loadTree).not.toHaveBeenCalled();
      expect(asked.pageData).toHaveBeenCalledTimes(1);
      expect(asked.pageData).toHaveBeenCalledWith('d1', 'p1', { parameters: {}, cross_filters: {}, preview: false });
    });

    it('says so when nothing is published, under its own name', () => {
      const { host, mark } = setup({ state: 'none' });

      expect(host.textContent).toContain('dashboard.viewer.notPublished');
      expect(host.querySelector('h1')?.textContent).toContain('name of d1');
      expect(mark('dashboard-pages')).toBeNull();
    });

    it('shows the draft on request, with its filters, and says that it is one', () => {
      const { mark, asked } = setup({ draft: '1', parameters: [parameter('region')] });

      expect(asked.loadTree).toHaveBeenCalledWith('d1');
      expect(asked.loadPublished).not.toHaveBeenCalled();
      expect(sent(asked.pageData).preview).toBe(true);
      expect(mark('draft-notice')).not.toBeNull();
      expect(mark('dashboard-filters')?.querySelector('[data-filter="region"]')).not.toBeNull();
    });

    it('can try again when it could not be read', () => {
      const { asked, providers } = stubs({});
      asked.loadPublished.mockReturnValueOnce(throwError(() => ({ status: 503 })) as never);
      TestBed.configureTestingModule({ imports: [DashboardViewerComponent], providers });
      const fixture = TestBed.createComponent(DashboardViewerComponent);
      fixture.componentRef.setInput('id', 'd1');
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      expect(host.textContent).toContain('words for the error');

      host.querySelector<HTMLButtonElement>('base-message button')!.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.pages()).toHaveLength(1);
    });
  });

  describe('its filters', () => {
    it('stand above the widgets, each with the kind of field it needs', () => {
      const { mark } = setup({ parameters: [parameter('region'), parameter('amount', 'number'), parameter('period', 'date_range')] });
      const bar = mark('dashboard-filters')!;

      expect(bar.querySelectorAll('[data-filter]')).toHaveLength(3);
      expect(bar.querySelectorAll('[data-filter="amount"] input[type="number"]')).toHaveLength(1);
      expect(bar.querySelectorAll('[data-filter="period"] input[type="date"]')).toHaveLength(2);
    });

    it('are not there when the page has none', () => {
      expect(setup().mark('dashboard-filters')).toBeNull();
    });

    it('send values, never conditions, and a stretch of days only once both days are known', () => {
      const region = parameter('region');
      const period = parameter('period', 'date_range');
      const { viewer, asked } = setup({ parameters: [region, period] });

      viewer.setFilterValue(region, 'North');
      expect(sent(asked.pageData).parameters).toEqual({ region: 'North' });
      expect(asked.pageData).toHaveBeenCalledTimes(2);

      viewer.setFilterValue(period, '2026-01-01..');
      expect(asked.pageData).toHaveBeenCalledTimes(2);

      viewer.setFilterValue(period, '2026-01-01..2026-01-31');
      expect(sent(asked.pageData).parameters).toEqual({ region: 'North', period: { start: '2026-01-01', end: '2026-01-31' } });
    });

    it('show what they start with, can be emptied, and all put back at once', () => {
      const region = parameter('region', 'text', { default_value: 'North' });
      const { viewer, mark, fixture, asked } = setup({ parameters: [region] });
      const field = () => mark('dashboard-filters')!.querySelector<HTMLInputElement>('input')!;
      expect(field().value).toBe('North');
      expect(mark('reset-filters')).toBeNull();

      viewer.setFilterValue(region, '');
      fixture.detectChanges();
      expect(sent(asked.pageData).parameters).toEqual({ region: '' });

      mark('reset-filters')!.click();
      fixture.detectChanges();
      expect(field().value).toBe('North');
      expect(sent(asked.pageData).parameters).toEqual({ region: 'North' });
      expect(mark('reset-filters')).toBeNull();
    });

    it('of one page stand on that page alone', () => {
      const { viewer, mark, fixture } = setup({
        pages: [page('p1', 'Overview'), page('p2', 'Details')], parameters: [parameter('stage', 'text', { page_id: 'p2' })],
      });
      expect(mark('dashboard-filters')).toBeNull();

      viewer.selectPage('p2');
      fixture.detectChanges();
      expect(mark('dashboard-filters')?.querySelector('[data-filter="stage"]')).not.toBeNull();
    });

    it('offer the choices of the field they narrow', () => {
      const config = { data: { source: 'deal', bindings: [{ source: 'parameter', name: 'where_is_it', field: 'stage', op: 'eq' }] } };
      const { mark } = setup({
        parameters: [parameter('where_is_it', 'choice')],
        widgets: [record('dashboard_widget', 'w1', { widget_type: 'bar_chart', section_id: 's1', config: JSON.stringify(config) })],
      });

      expect([...mark('dashboard-filters')!.querySelectorAll('option')].map(option => option.value)).toEqual(['', 'won', 'lost']);
    });

    it('a slow answer to an older question never replaces a newer one', () => {
      const answers: Subject<PageDataResponse>[] = [];
      const region = parameter('region');
      const { viewer } = setup({ parameters: [region], pageData: vi.fn(() => { answers.push(new Subject()); return answers.at(-1)!; }) });

      viewer.setFilterValue(region, 'North');
      answers[1].next(answer('p1', 'w-new'));
      answers[0].next(answer('p1', 'w-old'));

      expect([...viewer.results()!.keys()]).toEqual(['w-new']);
    });
  });

  it('shows what was chosen in a widget, and takes it back', () => {
    const { fixture, mark } = setup();
    const bus = fixture.debugElement.injector.get(DashboardVariableBusService);
    bus.emit('stage', 'won', 'w1', { name: 'Stage', text: 'Won' });
    fixture.detectChanges();
    expect(mark('dashboard-choices')?.textContent).toContain('Stage: Won');

    mark('dashboard-choices')!.querySelector('button')!.click();
    fixture.detectChanges();
    expect(mark('dashboard-choices')).toBeNull();
    expect(bus.values().size).toBe(0);
  });

  describe('its address', () => {
    const pages = [page('p1', 'Overview'), page('p2', 'Details')];
    const parameters = [parameter('region'), parameter('period', 'date_range')];

    it('names the page and the filters to open with', async () => {
      const { viewer, asked } = await visit('/xrm/dashboard/view?id=d1&page=p2&region=North&period=2026-01-01..2026-01-31', { pages, parameters });

      expect(viewer.selectedPageId()).toBe('p2');
      expect(asked.pageData).toHaveBeenCalledTimes(1);
      expect(asked.pageData.mock.lastCall![1]).toBe('p2');
      expect(sent(asked.pageData).parameters).toEqual({ region: 'North', period: { start: '2026-01-01', end: '2026-01-31' } });
    });

    it('follows what is changed on the page, and holds nothing that is as it starts', async () => {
      const { viewer, harness, router } = await visit('/xrm/dashboard/view?id=d1', { pages, parameters });

      viewer.selectPage('p2');
      viewer.setFilterValue(parameters[0], 'North');
      await harness.fixture.whenStable();
      expect(router.parseUrl(router.url).queryParams).toEqual({ id: 'd1', page: 'p2', region: 'North' });

      viewer.selectPage('p1');
      viewer.resetFilters();
      await harness.fixture.whenStable();
      expect(router.parseUrl(router.url).queryParams).toEqual({ id: 'd1' });
    });

    // regression: a click in one dashboard that led to another page of the same one changed nothing.
    it('opened again with another page and filters, shows those', async () => {
      const { viewer, harness, asked } = await visit('/xrm/dashboard/view?id=d1', { pages, parameters });
      await harness.navigateByUrl('/xrm/dashboard/view?id=d1&page=p2&region=South');

      expect(viewer.selectedPageId()).toBe('p2');
      expect(viewer.filterValues()['region']).toBe('South');
      expect(asked.loadPublished).toHaveBeenCalledTimes(1);
      expect(asked.pageData).toHaveBeenCalledTimes(2);
    });

    it('without a dashboard leads to the list of them', async () => {
      const { router } = await visit('/xrm/dashboard/view');

      await vi.waitFor(() => expect(router.url).toBe('/xrm/entity/attome_dashboard/list'));
    });

    it('stays as it is when the dashboard is part of another page', async () => {
      const { viewer } = setup({ pages, embedded: true });
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
      viewer.selectPage('p2');

      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe('how fresh it is', () => {
    afterEach(() => vi.useRealTimers());

    it('reads how often a page is renewed from its settings, and takes nothing else for a number', () => {
      expect(refreshIntervalMinutes(page('p', 'P', { refresh_interval_minutes: 5 }))).toBe(5);
      expect(refreshIntervalMinutes(page('p', 'P', { refresh_interval_minutes: 0 }))).toBe(0);
      expect(refreshIntervalMinutes(page('p', 'P'))).toBe(0);
      expect(refreshIntervalMinutes({ ...page('p', 'P'), data: { settings: '{not json' } })).toBe(0);
    });

    it('renews the numbers in time and keeps the present ones meanwhile', () => {
      vi.useFakeTimers();
      const answers: Subject<PageDataResponse>[] = [];
      const pageData = vi.fn(() => { answers.push(new Subject()); return answers.at(-1)!; });
      const { viewer } = setup({ pages: [page('p1', 'Overview', { refresh_interval_minutes: 5 })], pageData });
      answers[0].next(answer('p1', 'w1'));
      expect(viewer.loadedAt()).not.toBeNull();

      TestBed.tick();
      vi.advanceTimersByTime(5 * 60_000);
      expect(pageData).toHaveBeenCalledTimes(2);
      expect(viewer.refreshing()).toBe(true);
      expect([...viewer.results()!.keys()]).toEqual(['w1']);
    });

    it('keeps the numbers when newer ones cannot be had, and says so', () => {
      vi.useFakeTimers();
      let call = 0;
      const pageData = vi.fn((_: string, id: string) => (call++ === 0 ? of(answer(id, 'w1')) : throwError(() => ({ status: 503 }))));
      const { viewer, mark, fixture } = setup({ pages: [page('p1', 'Overview', { refresh_interval_minutes: 1 })], pageData });
      expect(mark('freshness')?.hasAttribute('data-stale')).toBe(false);

      viewer.refresh();
      fixture.detectChanges();
      expect(viewer.dataError()).toBeNull();
      expect([...viewer.results()!.keys()]).toEqual(['w1']);
      expect(mark('freshness')?.textContent).toContain('dashboard.viewer.refreshFailed');
      expect(mark('freshness')?.hasAttribute('data-stale')).toBe(true);

      expect(viewer.stale()).toBe(false);
      viewer.now.set(Date.now() + 3 * 60_000);
      expect(viewer.stale()).toBe(true);
    });

    it('renews only by hand when the page names no time', () => {
      vi.useFakeTimers();
      const { asked, mark, viewer } = setup();
      TestBed.tick();
      vi.advanceTimersByTime(60 * 60_000);
      expect(asked.pageData).toHaveBeenCalledTimes(1);

      mark('refresh')!.click();
      expect(asked.pageData).toHaveBeenCalledTimes(2);
      expect(viewer.stale()).toBe(false);
    });
  });
});
