import type { WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { NEVER, Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { EntityService } from '@attome/xrm/core/entity/data';
import { DashboardService, DashboardVariableBusService, PageWidgetResult, StructuredData, WidgetDataResponse } from '@attome/xrm/dashboard/data';
import { testChoice, testColumn, testField, testLink } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { DashboardWidgetViewComponent } from './dashboard-widget-view.component';

type Part = Partial<Record<keyof WidgetDataResponse, unknown>>;

const count: StructuredData['measures'][number] = { aggregation: 'count' };
const won = { kind: 'value', value: 'won' };

/** What the server counted, now; `part` is what a test changes about it. */
function answer(part: Part = {}): WidgetDataResponse {
  return {
    widget_id: 'w1', widget_type: 'bar_chart', render_kind: 'chart_bar', data_class: 'structured', drillability: 'exact', definition_source: 'published',
    published_version_number: 3, as_of: new Date().toISOString(), timezone: 'UTC', timezone_source: 'utc', definition_fingerprint: 'fp', applied_filters: [],
    structured: counted(), ...part,
  } as WidgetDataResponse;
}

function counted(part: Partial<Record<keyof StructuredData, unknown>> = {}): StructuredData {
  return {
    measures: [count], group: { field: 'status' }, truncated: false, currencies: [null], mixed_currencies: false,
    buckets: [{ key: { kind: 'value', value: 'open' }, label: 'open', values: [117] }, { key: { kind: 'null' }, label: null, values: [4] }], ...part,
  } as StructuredData;
}

/** The rows of a stored query. */
const rows = (records: object[], columns: object[], part: Part = {}): WidgetDataResponse => answer({
  render_kind: 'table', data_class: 'query', drillability: 'none', structured: undefined,
  query: { metadata: { query_id: 'q1', view_id: null, record_no: null, entity_logical_name: 'deal', can_edit_query: false }, data: { columns, records } }, ...part,
});

interface Options { result?: PageWidgetResult | null; data?: WidgetDataResponse; response?: () => Observable<WidgetDataResponse>; preview?: boolean }

function setup(data: Record<string, unknown> = {}, options: Options = {}) {
  const widgetData = vi.fn((_dashboard: string, _widget: string, _inputs: object) => (options.response ?? (() => of(answer())))());
  const fields = [testChoice('status', ['open', 'won']), testField('amount', 'currency'), testField('name'), testLink('owner', 'user_account')];
  TestBed.configureTestingModule({
    imports: [DashboardWidgetViewComponent],
    providers: [
      ...pageProviders({}),
      { provide: DashboardService, useValue: { widgetData, widgetRecords: () => NEVER, widgetExplain: () => NEVER } },
      { provide: EntityService, useValue: { getSchema: () => of({ id: 'e1', name: 'Deal', plural_name: 'Deals', fields, relationships: [] }) } },
      DashboardVariableBusService,
    ],
  });
  const fixture = TestBed.createComponent(DashboardWidgetViewComponent);
  const config = { data: { source: 'deal', group: { field: 'status' } }, ...(data['config'] as object | undefined) };
  fixture.componentRef.setInput('widget', {
    id: 'w1', entity_id: 'dashboard_widget', created_at: '', updated_at: '', row_version: 0, data: { widget_type: 'bar_chart', name: 'Deals by status', ...data, config: JSON.stringify(config) },
  });
  fixture.componentRef.setInput('dashboardId', 'd1');
  if (options.preview) fixture.componentRef.setInput('preview', true);
  if (options.data) fixture.componentRef.setInput('result', { widget_id: 'w1', data: options.data });
  else if (options.result !== undefined) fixture.componentRef.setInput('result', options.result);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  return {
    fixture, host, widgetData, view: fixture.componentInstance, bus: TestBed.inject(DashboardVariableBusService),
    text: () => host.textContent ?? '', click: (selector: string) => { host.querySelector<HTMLElement>(selector)!.click(); fixture.detectChanges(); },
  };
}

describe('DashboardWidgetViewComponent', () => {
  describe('what it draws', () => {
    // regression: groups stood there by their code, `open` and `null`.
    it('draws the values the server counted, with the words of the record type', () => {
      const { view, host } = setup();

      expect(view.buckets().map(({ label, value, key }) => ({ label, value, key }))).toEqual([
        { label: 'Open', value: 117, key: { kind: 'value', value: 'open' } }, { label: 'dashboard.viewer.emptyBucket', value: 4, key: { kind: 'null' } },
      ]);
      expect(host.querySelector('attome-dashboard-chart [role]')?.getAttribute('aria-label')).toContain('117');
    });

    it('takes the answer of the page, and asks for nothing itself', () => {
      const { view, widgetData } = setup({}, { data: answer() });

      expect(widgetData).not.toHaveBeenCalled();
      expect(view.buckets()).toHaveLength(2);
    });

    it('says what is wrong with this one widget, and tries again by itself', () => {
      const { host, click, widgetData } = setup({}, { result: { widget_id: 'w1', error: { status: 422, code: 'validation_error', message: 'bad field' } } });
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
      expect(host.textContent).not.toContain('bad field');

      click('[data-retry]');
      expect(widgetData).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[role="alert"]')).toBeNull();
    });

    it('says when groups are missing, unless "Other" stands for them', () => {
      expect(setup({}, { data: answer({ structured: counted({ truncated: true }) }) }).text()).toContain('dashboard.viewer.truncated');
      TestBed.resetTestingModule();
      const other = { key: { kind: 'other' }, label: null, values: [9] };
      const { view, text } = setup({}, { data: answer({ structured: counted({ truncated: true, other }) }) });
      expect(text()).not.toContain('dashboard.viewer.truncated');
      expect(view.chartCategories().at(-1)).toEqual(expect.objectContaining({ label: 'dashboard.viewer.chartOtherBucket', rest: true }));
    });

    it('says when its numbers are from only when they are old', () => {
      expect(setup().host.querySelector('[data-as-of]')).toBeNull();
      TestBed.resetTestingModule();
      expect(setup({}, { data: answer({ as_of: '2026-09-17T10:00:00Z' }) }).host.querySelector('[data-as-of]')?.textContent).toContain('17 Sept 2026');
    });

    // regression: riyals and dollars were added up, and nobody was told.
    it('writes amounts with their currency, and warns when several were added up', () => {
      const amounts = { measures: [{ aggregation: 'sum', field: 'amount' }], buckets: [{ key: { kind: 'total' }, label: null, values: [5000] }], group: null };
      const { host } = setup({}, { data: answer({ render_kind: 'scalar', structured: counted({ ...amounts, currencies: ['SAR'] }) }) });
      expect(host.querySelector('.widget-number')?.textContent?.replace(/\u00a0/g, ' ')).toBe('SAR 5,000');
      expect(host.querySelector('[data-mixed]')).toBeNull();

      TestBed.resetTestingModule();
      expect(setup({}, { data: answer({ render_kind: 'scalar', structured: counted({ ...amounts, mixed_currencies: true }) }) }).host.querySelector('[data-mixed]')).not.toBeNull();
    });

    it('says so when it cannot draw a kind of widget', () => {
      expect(setup({}, { data: answer({ render_kind: 'unsupported', data_class: 'none', structured: undefined }) }).text()).toContain('dashboard.viewer.unsupportedWidget');
    });

    it('shows the values of metrics with their unit and state, and why one has none', () => {
      const current = { snapshot_id: 's1', period_start: '2026-09-01', actual: 42, status: 'on_track', computed_at: '2026-09-17T00:00:00Z' };
      const metrics = [
        { metric_id: 'm1', name: 'Win rate', unit: '%', period: 'month', status: 'ok', history: [], current },
        { metric_id: 'm2', name: 'Churn', status: 'definition_changed', history: [], current: null },
      ];
      const { host, text } = setup({ widget_type: 'scorecard' }, {
        data: answer({ render_kind: 'kpi_scorecard', data_class: 'kpi', drillability: 'explain_only', structured: undefined, kpi: { service_scoped: true, metrics } }),
      });

      const [win, churn] = [...host.querySelectorAll('li')].map(li => li.textContent);
      expect(win).toContain('42%');
      expect(win).toContain('metricViews.status.on_track');
      expect(churn).toContain('dashboard.viewer.kpiDefinitionChanged');
      expect(text()).toContain('dashboard.viewer.kpiServiceScoped');
    });

    // regression: a table showed the id of each record, and codes.
    it('shows the rows of a query as a table, in words and with a link to each record', () => {
      const { host } = setup({ widget_type: 'entity_data_grid' }, {
        data: rows([{ id: 'r1', name: 'Pump', status: 'won' }], [testColumn('id'), testColumn('name'), testColumn('status')]),
      });

      expect([...host.querySelectorAll('th')].map(th => th.textContent)).toEqual(['name', 'status']);
      expect(host.querySelector('tbody')?.textContent).toContain('Won');
      expect(host.querySelector('tbody a')?.getAttribute('href')).toContain('id=r1');
    });

    it('draws the rows of a query as a chart too: the name, and the first number', () => {
      const { view } = setup({}, {
        data: rows([{ id: 'r1', status: 'won', amount: 7 }], [testColumn('id'), testColumn('status'), testColumn('amount', 'number')], { render_kind: 'chart_bar' }),
      });

      expect(view.buckets()).toEqual([{ trackKey: 'row-0', label: 'Won', value: 7, key: null }]);
    });

    it('shows a text in the language of the reader, and one that has only one to everybody', () => {
      const text = { render_kind: 'text', data_class: 'none', structured: undefined };
      const { host, fixture } = setup({ config: { content: 'Read this first', content_ar: 'اقرأ هذا أولًا' } }, { data: answer(text) });
      expect(host.textContent).toContain('Read this first');
      (TestBed.inject(LangService) as unknown as { current: WritableSignal<string> }).current.set('ar');
      fixture.detectChanges();
      expect(host.textContent).toContain('اقرأ هذا أولًا');
      TestBed.resetTestingModule();
      expect(setup({ config: { content_ar: 'اقرأ' } }, { data: answer(text) }).host.textContent).toContain('اقرأ');
    });

    it('shows text as it was written, never as a page', () => {
      const { host, text } = setup({ config: { content: '<b>bold</b>' } }, { data: answer({ render_kind: 'text', data_class: 'none', structured: undefined }) });

      expect(host.querySelector('b')).toBeNull();
      expect(text()).toContain('<b>bold</b>');
      // There is nothing to explain about a text.
      expect(host.querySelector('[data-explain]')).toBeNull();
    });
  });

  describe('its own request, in the designer', () => {
    it('sends the filters and choices, and asks for the draft', () => {
      const { widgetData } = setup({}, { preview: true });

      expect(widgetData).toHaveBeenCalledTimes(1);
      expect(widgetData).toHaveBeenCalledWith('d1', 'w1', { parameters: {}, cross_filters: {}, preview: true });
    });

    it('never lets a slow answer replace a newer one', () => {
      const answers = [new Subject<WidgetDataResponse>(), new Subject<WidgetDataResponse>()];
      const waiting = [...answers];
      const { fixture, view } = setup({}, { response: () => waiting.shift()! });
      fixture.componentRef.setInput('parameters', { stage: 'won' });
      fixture.detectChanges();

      const only = (value: string) => answer({ structured: counted({ buckets: [{ key: { kind: 'value', value }, label: value, values: [9] }] }) });
      answers[1].next(only('won'));
      answers[0].next(only('open'));
      fixture.detectChanges();
      expect(view.buckets().map(bucket => bucket.label)).toEqual(['Won']);
    });

    it('says what went wrong', () => {
      expect(setup({}, { response: () => throwError(() => ({ status: 500 })) }).view.error()).toBe('words for the error');
    });
  });

  describe('a click on a value', () => {
    const emits = { emits: '["status"]' };

    it('opens the records it was counted from, with the filters of that moment', () => {
      const { view, host, fixture } = setup(emits);
      view.onBucketClick(view.buckets()[1]);
      fixture.detectChanges();

      expect(view.drill()).toEqual({ bucket: { kind: 'null' }, series: null, label: 'dashboard.viewer.emptyBucket', inputs: { parameters: {}, cross_filters: {}, preview: false } });
      expect(host.querySelector('xrm-widget-records-drawer')).not.toBeNull();
    });

    it('names the group and the series', () => {
      const buckets = [{ key: won, label: 'won', series_key: { kind: 'value', value: 't1' }, series_label: 'North', values: [3] }];
      const { view } = setup({}, { data: answer({ structured: counted({ series: 'owner', buckets }) }) });
      view.onBucketClick(view.chartSeries()[0].points[0]!);

      expect(view.drill()).toEqual(expect.objectContaining({ bucket: won, series: { kind: 'value', value: 't1' }, label: 'Won · North' }));
    });

    it('filters the dashboard from there by what is stored, and says it in words', () => {
      const { view, bus } = setup(emits);
      const emit = vi.spyOn(bus, 'emit');
      view.onBucketClick(view.buckets()[0]);
      view.crossFilterFromDrill();

      expect(emit).toHaveBeenCalledWith('status', 'open', 'w1', { name: 'status', text: 'Open' });
      expect(view.drill()).toBeNull();
    });

    // regression: what was filtered could only be undone by loading the page again.
    it('filters right away where there are no records to open, and a second click takes it back', () => {
      const { view, bus } = setup(emits, { data: answer({ drillability: 'none' }) });
      view.onBucketClick(view.buckets()[0]);
      expect(bus.values().get('status')).toBe('open');
      expect(view.drill()).toBeNull();

      view.onBucketClick(view.buckets()[0]);
      expect(bus.values().get('status') ?? null).toBeNull();

      // An empty group has no value to filter by.
      view.onBucketClick(view.buckets()[1]);
      expect(bus.values().get('status') ?? null).toBeNull();
    });

    // negative: a widget that shows totals only never offers the records behind them.
    it('opens nothing when the widget shows totals only', () => {
      const { view } = setup({ config: { aggregate_only: true } });
      view.onBucketClick(view.buckets()[0]);

      expect(view.interactive()).toBe(false);
      expect(view.drill()).toBeNull();
    });

    it('explains how the number came about', () => {
      const { host, click } = setup();
      expect(host.querySelector('[data-explain]')?.getAttribute('aria-label')).toContain('Deals by status');
      click('[data-explain]');

      expect(host.querySelector('xrm-widget-explain-panel')).not.toBeNull();
    });
  });

  describe('what other widgets chose', () => {
    it('counts again for a choice it follows, and for no other', () => {
      const { widgetData, bus } = setup({ listens: '["region"]' });
      bus.emit('country', 'AE', 'w2');
      expect(widgetData).toHaveBeenCalledTimes(1);

      bus.emit('region', 'North', 'w2');
      expect(widgetData).toHaveBeenCalledTimes(2);
      expect(widgetData.mock.lastCall![2]).toEqual({ parameters: {}, cross_filters: { region: 'North' }, preview: false });
    });

    it('follows nothing when its settings cannot be read', () => {
      const { view } = setup({ emits: 'not-json' });

      expect(view.emittedVariables()).toEqual([]);
      expect(view.canCrossFilter()).toBe(false);
    });
  });
});
