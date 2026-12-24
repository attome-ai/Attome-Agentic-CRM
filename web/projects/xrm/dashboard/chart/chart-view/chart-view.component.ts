import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { EMPTY, Subscription, catchError } from 'rxjs';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { ChoiceOptions, FieldSchema, dayOf } from '@attome/xrm';
import { EntityService, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { AvailableView, ChartViewMetadata, QueryService } from '@attome/xrm/core/query/data';
import { DashboardChartComponent } from '../dashboard-chart/dashboard-chart.component';
import { TimeNames } from '../words/time-names';
import { buildChartViewData, isChartConfigured } from './chart-view-data';

/** Rows per `query/execute` page — the platform's `MAX_PAGE_SIZE`. */
export const CHART_VIEW_PAGE_SIZE = 200;
/** The most rows a chart view reads before it stops and says so. */
export const CHART_VIEW_MAX_ROWS = 2000;

/**
 * `kind = chart` on the entity list page (Basic Units P1 follow-up): the
 * dashboard's own chart primitive drawn over the view's bound query.
 *
 * The rows come from `POST /api/v1/query/execute` with the view's id — the
 * same privilege- and record-security-gated feed the list, kanban, calendar
 * and timeline kinds use (D-429), so a chart can never count a row its viewer
 * could not list. The grouping the view's `ChartViewMetadata` asks for is
 * done over those rows (`buildChartViewData`); at most `CHART_VIEW_MAX_ROWS`
 * are read, and the chart says when it stopped short.
 *
 * Lives in `@attome/xrm/dashboard/chart` and is loaded by the list page with a
 * dynamic `import()` only when a chart view is selected, so neither the list
 * page nor the shared entity chunk carries the chart code.
 */
@Component({
  selector:   'xrm-chart-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DashboardChartComponent, MessageComponent, TranslatePipe],
  templateUrl: './chart-view.component.html',
  styles: `
    .card { display: flex; flex-direction: column; gap: .75rem; block-size: clamp(20rem, 60dvh, 40rem); }
  `,
})
export class ChartViewComponent {
  /** The selected `kind = chart` view (from `GET /api/v1/views?entity=`). */
  readonly view = input.required<AvailableView>();

  private readonly querySvc = inject(QueryService);
  private readonly lang     = inject(LangService);
  private readonly entities = inject(EntityService);
  private readonly words    = inject(FieldText);
  private readonly times    = inject(TimeNames);
  protected readonly format = inject(LocalFormat);

  readonly loading   = signal(false);
  readonly error     = signal<string | null>(null);
  readonly rows      = signal<Record<string, unknown>[]>([]);
  /** The query's total, when more rows exist than were read. */
  readonly truncatedTotal = signal<number | null>(null);

  /** The fields of the records drawn, for their values in words. */
  private readonly fields = signal<ReadonlyMap<string, FieldSchema>>(new Map());

  private loadSub: Subscription | null = null;

  readonly metadata = computed(() => (this.view().view_metadata ?? {}) as Partial<ChartViewMetadata>);
  readonly configured = computed(() => isChartConfigured(this.metadata()));

  readonly chart = computed(() => buildChartViewData(this.rows(), this.metadata(), {
    other:  this.lang.translate('entityViews.chart.other'),
    empty:  this.lang.translate('entityViews.chart.emptyValue'),
    arabic: this.lang.isRtl(),
    day:    value => typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(Date.parse(value))
      ? null : dayOf(value) ?? this.format.dayOf(value),
    time:   (day, stretch) => this.times.of(day, stretch),
    value:  (name, value, row) => {
      const field = this.fields().get(name);
      return this.words.of(value, field ? fieldShape(field) : { name }, row);
    },
    order:  name => (this.fields().get(name)?.options as Partial<ChoiceOptions> | null | undefined)?.choices ?? [],
  }));

  constructor() {
    effect(onCleanup => {
      this.view();
      untracked(() => this.reload());
      onCleanup(() => this.loadSub?.unsubscribe());
    });
  }

  protected reload(): void {
    this.rows.set([]);
    this.truncatedTotal.set(null);
    this.error.set(null);
    if (this.configured()) this.load(this.view().id, 1, []);
  }

  /** Without the fields the chart still draws, with the values as they are stored. */
  private learn(entity: string | null | undefined): void {
    if (!entity) return;
    this.entities.getSchema(entity).pipe(catchError(() => EMPTY))
      .subscribe(schema => this.fields.set(new Map(schema.fields.map(f => [f.name, f]))));
  }

  private load(viewId: string, page: number, acc: Record<string, unknown>[]): void {
    this.loading.set(true);
    this.loadSub = this.querySvc.execute({
      view_id: viewId, page, page_size: CHART_VIEW_PAGE_SIZE, include_total: true,
    }).subscribe({
      next: res => {
        if (page === 1) this.learn(res.metadata.entity_logical_name);
        const rows = [...acc, ...res.data.records];
        const total = res.data.total ?? rows.length;
        const more = res.data.records.length === CHART_VIEW_PAGE_SIZE && rows.length < total;
        if (more && rows.length < CHART_VIEW_MAX_ROWS) {
          this.load(viewId, page + 1, rows);
          return;
        }
        this.rows.set(rows);
        this.truncatedTotal.set(more ? total : null);
        this.loading.set(false);
      },
      error: (e: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }
}
