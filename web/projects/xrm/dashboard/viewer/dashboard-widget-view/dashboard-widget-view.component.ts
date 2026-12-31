import { ChangeDetectionStrategy, Component, DestroyRef, OnChanges, OnDestroy, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, Subscription, catchError, map, of, switchMap } from 'rxjs';
import { ApiError, LangService, LocalFormat, TranslatePipe, apiErrorOf } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { listRecord } from '@attome/xrm/core/entity/data';
import { CellText, ListCellComponent, isTechnical, listColumns } from '@attome/xrm/core/entity/list';
import type { QueryExecResponse } from '@attome/xrm/core/query/data';
import { ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { ChartBucket, ChartCategory, ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';
import {
  BucketKey, DashboardService, DashboardVariableBusService, KpiMetric, PageWidgetResult, RenderKind, StructuredBucket, WidgetDataResponse, WidgetInputs,
} from '@attome/xrm/dashboard/data';
import { DeclarativeWidgetRendererComponent } from '../../widget/declarative-widget-renderer/declarative-widget-renderer.component';
import type { DeclarativeWidgetConfig } from '../../widget/declarative-widget-renderer/declarative-widget.types';
import { WidgetExplainPanelComponent } from '../widget-explain-panel/widget-explain-panel.component';
import { WidgetRecordsDrawerComponent } from '../widget-records-drawer/widget-records-drawer.component';
import { DashboardWords, metricTone, nameIn } from '../words/dashboard-words';
import { TypeWords } from '../words/type-words';
import { cohortGrid } from './cohort-grid';
import { ChartWords, Measure, bucketsOf, categoriesOf, seriesOf } from './structured-chart';
import { TimelineBar, timelineBars } from './timeline-bars';
import { chartKindOf, drillLevels, variableNames, widgetConfig } from './widget-config';

export type { ChartBucket } from '@attome/xrm/dashboard/chart';

/** An answer this much older than the moment it arrived says when it is from. */
const OLD_MS = 5 * 60_000;

/**
 * One widget of a dashboard, drawn from numbers the server computed (D-522).
 * It never adds, groups or sorts: a chart's groups, a metric's value and a
 * table's rows arrive finished, and what is drawn follows the server's
 * `render_kind`. What it does add are the words: the names of choices, months
 * and records, and the currency of an amount.
 *
 * The viewer passes `result`, one answer of its request for the whole page.
 * Without it (the designer) the widget asks for its own data, with `preview`
 * for the draft. Every request goes through one `switchMap`, so a newer one
 * cancels an older one and a slow answer never replaces a newer number.
 */
@Component({
  selector:   'attome-dashboard-widget-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DashboardChartComponent, DeclarativeWidgetRendererComponent, ListCellComponent, MessageComponent, ShippedNamePipe, TranslatePipe,
    WidgetExplainPanelComponent, WidgetRecordsDrawerComponent,
  ],
  styleUrl: './dashboard-widget-view.component.css',
  templateUrl: './dashboard-widget-view.component.html',
})
export class DashboardWidgetViewComponent implements OnChanges, OnInit, OnDestroy {
  private readonly dashboardApi = inject(DashboardService);
  private readonly lang         = inject(LangService);
  private readonly cells        = inject(CellText);
  protected readonly format     = inject(LocalFormat);
  protected readonly words      = inject(DashboardWords);
  /** Provided by the dashboard viewer and the page editor; absent elsewhere. */
  private readonly bus          = inject(DashboardVariableBusService, { optional: true });

  readonly widget      = input.required<EntityRecord>();
  readonly dashboardId = input<string | null>(null);
  /** Show the draft (the viewer must be allowed to change the dashboard). */
  readonly preview     = input(false);
  /** This widget's part of the page's answer. `undefined`: it asks for its own;
   * `null`: the page's request is still on its way. */
  readonly result      = input<PageWidgetResult | null | undefined>(undefined);
  /** The filters' values, for a request of its own. */
  readonly parameters  = input<Record<string, unknown>>({});

  readonly loading = signal(false);
  readonly error   = signal<string | null>(null);
  readonly data    = signal<WidgetDataResponse | null>(null);

  private readonly requests = new Subject<WidgetInputs>();
  private busSub?: Subscription;
  private registeredWidgetId: string | null = null;
  private lastKey: string | null = null;

  readonly renderKind = computed<RenderKind | null>(() => this.data()?.render_kind ?? null);
  readonly chartKind  = computed(() => chartKindOf(this.renderKind()));
  readonly config     = computed(() => widgetConfig(this.widget().data['config']));
  readonly widgetName = computed(() => nameIn(this.widget().data, this.lang.current()));
  readonly emittedVariables  = computed(() => variableNames(this.widget().data['emits']));
  readonly listenedVariables = computed(() => variableNames(this.widget().data['listens']));
  readonly canCrossFilter    = computed(() => this.emittedVariables().length > 0);

  /** A value opens its records, unless the widget shows totals only (the server refuses those too). */
  readonly canDrill = computed(() =>
    this.data()?.drillability === 'exact' && !!this.dashboardId() && this.config()?.aggregate_only !== true);
  /** The fields its groups can be taken apart by. */
  readonly levels = computed(() => drillLevels(this.config(), this.structured()?.group));
  /** A chart over time compares two periods. */
  readonly canCompare = computed(() => !!this.config()?.data?.group?.bucket);
  /** Whether a value answers a click and the keyboard at all. */
  readonly interactive = computed(() => this.canDrill() || this.canCrossFilter());
  /** Every widget with data can say how it was calculated. */
  readonly canExplain = computed(() => !!this.dashboardId() && !!this.data() && this.data()?.data_class !== 'none');

  /** The value whose records are open, with the filters and choices it was counted with. */
  readonly drill = signal<{ bucket: BucketKey | null; series: BucketKey | null; label: string; inputs: WidgetInputs } | null>(null);
  /** The filters and choices of the number being explained. */
  readonly explained = signal<WidgetInputs | null>(null);

  private readonly structured = computed(() => this.data()?.structured ?? null);
  private readonly query = computed(() => (this.data()?.query ?? null) as QueryExecResponse | null);

  /** The record type the numbers come from. */
  protected readonly entity = computed(() =>
    this.query()?.metadata.entity_logical_name ?? (this.structured() ? this.config()?.data?.source ?? null : null));
  private readonly type = new TypeWords(() => this.entity());
  /** There is nothing to show yet, or no words for it. */
  protected readonly waiting = computed(() => this.data() ? this.type.schema() === undefined : this.loading());

  readonly declarativeConfig = computed(() =>
    this.widget().data['widget_type'] === 'declarative_widget' ? this.config() as unknown as DeclarativeWidgetConfig | null : null);
  /** The text in the reader's language; what is written in one language only is shown to everybody. */
  readonly textContent = computed(() => nameIn({ name: this.config()?.content, name_ar: this.config()?.content_ar }, this.lang.current()));

  /** More groups exist than are drawn, and nothing stands for the others. */
  readonly truncated = computed(() => !!this.structured()?.truncated && !this.structured()?.other);
  /** Amounts of several currencies were added up as they stand. */
  readonly mixed = computed(() => !!this.structured()?.mixed_currencies);
  /** Its values are shares of the whole, in per cent. */
  readonly percent = computed(() => this.config()?.data?.presentation?.percent_of_total === true);
  /** When a kept answer is from; the page says when a fresh one was loaded. */
  readonly asOf = signal('');

  private readonly chartWords = computed<ChartWords>(() => {
    const answer = this.structured();
    const zone = this.data()?.timezone;
    const group = answer?.group;
    const type = this.type;
    return {
      group: (bucket: StructuredBucket) => this.words.group(bucket.key, bucket.label, { field: type.shape(group?.field), stretch: group?.bucket, timeZone: zone }),
      series: (bucket: StructuredBucket) =>
        bucket.series_key ? this.words.group(bucket.series_key, bucket.series_label, { field: type.shape(answer?.series), timeZone: zone }).label : '',
      measure: (measure: Measure) => measure.label || this.words.measure(measure.aggregation, type.label(measure.field), type.label(measure.paired_field)),
    };
  });

  readonly buckets = computed<ChartBucket[]>(() => {
    const answer = this.structured();
    return answer ? bucketsOf(answer, this.chartWords()) : this.rowBuckets();
  });
  readonly chartCategories = computed<ChartCategory[]>(() => {
    const answer = this.structured();
    return answer ? categoriesOf(answer, this.chartWords()) : this.rowBuckets().map(({ trackKey, label }) => ({ trackKey, label }));
  });
  readonly chartSeries = computed<ChartSeries[]>(() => {
    const answer = this.structured();
    if (answer) return seriesOf(answer, this.chartKind(), this.chartWords());
    const points = this.rowBuckets();
    return points.length ? [{ trackKey: 'rows', name: '', color: chartColor(0), points }] : [];
  });
  readonly threshold = computed(() => this.structured()?.threshold ?? null);

  readonly rows = computed<Record<string, unknown>[]>(() => this.query()?.data.records ?? []);
  readonly records = computed(() => this.rows().map(listRecord));
  private readonly allColumns = computed(() => listColumns(this.query()?.data.columns ?? [], this.type.schema() ?? null, this.lang));
  /** The columns a person reads: no ids, and none the query hides. */
  readonly columns = computed(() => this.allColumns().filter(column => column.shown && !isTechnical(column.name)));

  /** A chart over a stored query: each row is a group already, its first number the value. */
  private readonly rowBuckets = computed<ChartBucket[]>(() => {
    const amount = this.allColumns().find(column => column.name !== 'id' && column.figure);
    const name = this.allColumns().find(column => column.name !== 'id' && column !== amount);
    if (!amount || !name) return [];
    return this.records().map((record, at) => ({
      trackKey: `row-${at}`, label: this.cells.of(record, name), value: Number(record.data[amount.name]) || 0, key: null,
    }));
  });

  /** One number: the only value of a sum over everything, or of a query with one row and one column. */
  readonly scalar = computed(() => {
    const answer = this.structured();
    if (answer) {
      const value = answer.buckets.at(0)?.values.at(0);
      return this.percent() ? this.format.percent((value ?? 0) / 100, 1) : this.words.amount(value, answer.currencies.at(0));
    }
    const columns = this.allColumns().filter(column => column.name !== 'id');
    const records = this.records();
    return records.length === 1 && columns.length === 1 ? this.cells.of(records[0], columns[0]) || '\u2014' : '\u2014';
  });

  readonly timeline = computed(() => timelineBars(this.rows(), this.config()));
  readonly cohort = computed(() => cohortGrid(this.rows(), this.config()));

  readonly kpiMetrics = computed<KpiMetric[]>(() => this.data()?.kpi?.metrics ?? []);
  /** Each metric's past values as a line, oldest first. */
  readonly kpiTrends = computed(() => new Map(this.kpiMetrics().map(metric => [metric.metric_id, this.kpiTrend(metric)])));
  protected readonly tone = metricTone;

  constructor() {
    this.requests.pipe(
      switchMap(inputs => {
        const dashboardId = this.dashboardId();
        if (!dashboardId) return of({ data: null, error: this.lang.translate('dashboard.viewer.noDataSource') });
        return this.dashboardApi.widgetData(dashboardId, this.widget().id, inputs).pipe(
          map(data => ({ data, error: null })),
          catchError((e: ApiError) => of({ data: null, error: this.lang.errorText(e) })),
        );
      }),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(answer => this.show(answer.data, answer.error));
  }

  ngOnInit(): void {
    const id = this.widget().id;
    const emits = this.emittedVariables();
    const listens = this.listenedVariables();
    if (!this.bus || (emits.length === 0 && listens.length === 0)) return;
    this.registeredWidgetId = id;
    this.bus.register({ widgetId: id, emits, listens });
    this.busSub = this.bus.changes$().subscribe(notification => {
      if (notification.widgetIds.includes(id)) this.fetch();
    });
  }

  ngOnDestroy(): void {
    if (this.registeredWidgetId) this.bus?.unregister(this.registeredWidgetId);
    this.busSub?.unsubscribe();
  }

  ngOnChanges(): void {
    const result = this.result();
    if (result !== undefined) {
      this.lastKey = null;
      if (result === null) this.loading.set(true);
      else this.show(result.data ?? null, result.error ? this.fault(result.error) : null);
      return;
    }
    const w = this.widget();
    const key = JSON.stringify([this.dashboardId(), w.id, w.row_version, w.data['config'], this.preview(), this.parameters()]);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.fetch();
  }

  private show(data: WidgetDataResponse | null, error: string | null): void {
    this.loading.set(false);
    this.error.set(error);
    this.data.set(data);
    const at = data?.data_class === 'none' ? null : data?.as_of;
    this.asOf.set(at && Date.now() - Date.parse(at) > OLD_MS ? this.format.moment(at) : '');
  }

  /** What went wrong with this one widget, in the words any failed request gets. */
  private fault({ status, code, message }: NonNullable<PageWidgetResult['error']>): string {
    return this.lang.errorText(apiErrorOf(status, { error: code, message }, null));
  }

  /** Asks for this widget's data with the filters and choices as they are now. */
  protected fetch(): void {
    this.loading.set(true);
    this.requests.next(this.inputs());
  }

  /** The filters and choices as they are now. */
  private inputs(): WidgetInputs {
    return { parameters: this.parameters(), cross_filters: this.crossFilters(), preview: this.preview() };
  }

  /** What other widgets chose, for the variables this one listens to. */
  crossFilters(): Record<string, unknown> {
    const values = this.bus?.values();
    const out: Record<string, unknown> = {};
    if (!values) return out;
    for (const name of this.listenedVariables()) {
      const value = values.get(name);
      if (value !== undefined && value !== null) out[name] = String(value);
    }
    return out;
  }

  /**
   * A click on a value opens the records behind it (which offer to filter the
   * dashboard by it); where there are none to open it filters right away, by
   * the stored value and never by its label. A second click takes that back.
   */
  onBucketClick(bucket: ChartBucket): void {
    if (this.canDrill() && bucket.key) {
      const label = [bucket.label, bucket.seriesLabel].filter(Boolean).join(' · ');
      this.drill.set({ bucket: bucket.key.kind === 'total' ? null : bucket.key, series: bucket.seriesKey ?? null, label, inputs: this.inputs() });
      return;
    }
    const variable = this.emittedVariables().at(0);
    if (variable && bucket.key?.kind === 'value' && this.bus?.values().get(variable) === bucket.key.value) this.bus.clear(variable);
    else this.narrow(bucket.key, bucket.label);
  }

  onScalarClick(): void {
    if (this.canDrill()) this.drill.set({ bucket: null, series: null, label: '', inputs: this.inputs() });
  }

  /** "Filter the dashboard by this" from the list of records. */
  crossFilterFromDrill(): void {
    const open = this.drill();
    if (open) this.narrow(open.bucket, open.label);
    this.drill.set(null);
  }

  /** The widgets that follow this one show only this group from now on. */
  private narrow(key: BucketKey | null, text: string): void {
    const variable = this.emittedVariables().at(0);
    if (!variable || !this.bus || key?.kind !== 'value') return;
    this.bus.emit(variable, key.value, this.widget().id, { name: this.type.label(this.structured()?.group?.field) || this.widgetName(), text });
  }

  protected explain(): void { this.explained.set(this.inputs()); }

  /** What the values tell, and the currency they are in when it is one. */
  protected readonly measure = computed(() => {
    const first = this.structured()?.measures.at(0);
    return first ? this.chartWords().measure(first) : '';
  });
  protected readonly currency = computed(() => this.structured()?.currencies?.at(0) ?? null);

  protected barName({ row }: TimelineBar): string {
    const column = this.allColumns().find(one => one.name === this.config()?.['label_field']);
    return column ? this.cells.of(listRecord(row), column) : String(row[String(this.config()?.['label_field'])] ?? '');
  }

  protected barDays({ start, end }: Pick<TimelineBar, 'start' | 'end'>): string {
    return this.format.days(this.format.dayOf(start), this.format.dayOf(end));
  }

  /** A cohort or the time since it began: a day as a day, anything else as it is. */
  protected cohortKey(key: string): string {
    return /^\d{4}-\d{2}-\d{2}/.test(key) ? this.format.day(key.slice(0, 10)) : key;
  }

  /** A light wash, so the number on it stays readable in both looks. */
  protected cohortShade(share: number): string {
    return `color-mix(in srgb, var(--chart-high) ${Math.round(share * 0.45)}%, transparent)`;
  }

  /** Why a metric shows no value. */
  protected kpiMissing({ status }: KpiMetric): string {
    switch (status) {
      case 'no_snapshot':        return this.lang.translate('dashboard.viewer.kpiNoSnapshot');
      case 'definition_changed': return this.lang.translate('dashboard.viewer.kpiDefinitionChanged');
      case 'missing':            return this.lang.translate('dashboard.viewer.kpiMissing');
      default:                   return '';
    }
  }

  private kpiTrend(metric: KpiMetric): { categories: ChartCategory[]; series: ChartSeries[]; percent: boolean } {
    const history = [...metric.history].reverse();
    const categories = history.map(point => ({ trackKey: point.snapshot_id, scale: true, label: this.words.period({ ...metric, period_start: point.period_start }) }));
    const currency = /^[A-Z]{3}$/.test(metric.unit ?? '') ? metric.unit : null;
    const points = history.map((point, at) => ({ trackKey: point.snapshot_id, label: categories[at].label, value: point.actual ?? 0, key: null, currency }));
    return { categories, series: [{ trackKey: metric.metric_id, name: '', color: chartColor(0), points }], percent: metric.unit === '%' };
  }
}
