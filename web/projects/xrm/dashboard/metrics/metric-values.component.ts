import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Observable, map } from 'rxjs';
import { ApiError, LangService, LocalFormat, Page, TranslatePipe } from '@attome/base';
import { DataColumn, DataTableComponent, MessageComponent, ModalComponent } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { actionAllowed } from '@attome/xrm/core/entity/kit';
import { RecordNameComponent, ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { ChartCategory, ChartSeries, DashboardChartComponent, REST_COLOR, chartColor } from '@attome/xrm/dashboard/chart';
import { MetricService, MetricValue } from '@attome/xrm/dashboard/data';
import { DashboardWords, metricTone } from '../viewer/words/dashboard-words';

export const METRIC = 'dashboard_metric_definition';
/** So many periods are drawn, and listed on one page. */
const SHOWN = 24;

/** What a metric's record says about it. */
interface Definition {
  name?: string; description?: string; source_kind?: string; period?: string; calendar_kind?: string; unit?: string; direction?: string; steward_ref?: string;
}

/** What became of asking for a value. */
interface Outcome { how: 'done' | 'kept' | 'nothing' | 'failed'; why?: string }

/** One value per period, the corrected one where there are two, oldest first. Pure. */
export function currentValues(values: readonly MetricValue[]): MetricValue[] {
  const seen = new Set<string>();
  return values.filter(({ period_start }) => !seen.has(period_start) && seen.add(period_start)).reverse();
}

/**
 * What one metric was worth, period by period, as a line and as a list. Whoever
 * may change metrics can have the present period worked out, or enter the value
 * of a metric that nothing works out.
 */
@Component({
  selector: 'xrm-metric-values',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DashboardChartComponent, DataTableComponent, MessageComponent, ModalComponent, RecordNameComponent, RouterLink, ShippedNamePipe, TranslatePipe],
  template: `
    <base-modal [open]="true" side wide testId="metric-values" [heading]="(definition()?.name ?? name()) | shippedName" [lead]="definition()?.description" (closed)="closed.emit()">
      <div class="panel">
        @if (fault(); as text) {
          <div class="notice" data-tone="danger" role="alert">
            <i class="las la-exclamation-circle" aria-hidden="true"></i><p>{{ text }}</p>
            <button type="button" class="btn btn-sm" (click)="load()">{{ 'ui.tryAgain' | translate }}</button>
          </div>
        }
        @if (definition(); as metric) {
          @if (latest(); as now) {
            <div class="figures">
              <div class="figure" data-testid="latest">
                <span class="figure-name">{{ periodOf(now) }}</span>
                <span class="figure-value">{{ words.metric(now.actual, metric.unit) }}</span>
                @if (stateOf(now); as state) {
                  <span class="figure-note"><span class="badge" [attr.data-tone]="tone(state)">{{ 'metricViews.status.' + state | translate }}</span></span>
                }
              </div>
              @if (targetOf(now); as target) {
                <div class="figure" data-testid="latest-target">
                  <span class="figure-name">{{ 'metricViews.scorecard.target' | translate }}</span>
                  <span class="figure-value">{{ words.metric(target, metric.unit) }}</span>
                </div>
              }
            </div>
          }
          @if (outcome(); as end) {
            <div class="notice" role="status" data-testid="outcome" [attr.data-tone]="end.how === 'failed' ? 'danger' : end.how === 'done' ? 'good' : 'info'">
              <i [class]="end.how === 'failed' ? 'las la-exclamation-circle' : end.how === 'done' ? 'las la-check-circle' : 'las la-info-circle'" aria-hidden="true"></i>
              <p>{{ 'metricViews.values.' + end.how | translate }} @if (end.why) { <span dir="auto">{{ end.why }}</span> }</p>
              @if (end.how === 'kept' && metric.source_kind !== 'formula') {
                <button type="button" class="btn btn-sm" data-testid="work-out-again" [disabled]="busy()" (click)="workOut(true)">{{ 'metricViews.values.again' | translate }}</button>
              }
            </div>
          }
          @if (metric.source_kind === 'manual') {
            @if (mayEnter()) {
              <form class="form-row-3" (submit)="$event.preventDefault(); enter(amount.valueAsNumber, day.value)">
                <label class="field"><span>{{ 'metricViews.values.enter' | translate }}</span>
                  <input #amount type="number" step="any" required data-testid="value-entered" />
                </label>
                <label class="field"><span>{{ 'metricViews.values.forDay' | translate }}</span>
                  <input #day type="date" [max]="format.today()" />
                  <span class="hint">{{ 'metricViews.values.forDayHint' | translate }}</span>
                </label>
                <div class="field"><span class="field-label" aria-hidden="true">&nbsp;</span>
                  <button type="submit" class="btn" [disabled]="busy()">{{ 'metricViews.values.keep' | translate }}</button>
                </div>
              </form>
            }
          } @else if (mayChange()) {
            <div>
              <button type="button" class="btn" data-testid="work-out" [disabled]="busy()" (click)="workOut()">
                <i [class]="busy() ? 'las la-circle-notch spin' : 'las la-sync'" aria-hidden="true"></i>{{ 'metricViews.values.workOut' | translate }}
              </button>
            </div>
          }
          @if (line(); as drawn) {
            <attome-dashboard-chart kind="line" [title]="(metric.name ?? '') | shippedName" [categories]="drawn.categories" [series]="drawn.series" [unit]="metric.unit === '%' ? 'percent' : null" />
          }
          <base-data-table testId="metric-value-list" [label]="'metricViews.values.list' | translate" [columns]="columns()" [rows]="page()?.items"
                           [total]="page()?.total ?? 0" [at]="page()?.page ?? 1" [pageSize]="size" (turned)="turn($event)"
                           [emptyHeading]="'metricViews.values.none' | translate"
                           [emptyText]="(metric.source_kind === 'manual' ? 'metricViews.values.noneManual' : 'metricViews.values.noneText') | translate" />
          <dl class="facts">
            @if (metric.source_kind; as how) { <dt>{{ 'dashboard.explain.how' | translate }}</dt><dd>{{ 'dashboard.explain.source.' + how | translate }}</dd> }
            @if (metric.period; as every) { <dt>{{ 'metricViews.catalogue.period' | translate }}</dt><dd>{{ 'metricViews.every.' + every | translate }}</dd> }
            @if (metric.direction; as good) { <dt>{{ 'metricViews.values.good' | translate }}</dt><dd>{{ 'metricViews.direction.' + good | translate }}</dd> }
            @if (metric.steward_ref; as person) { <dt>{{ 'metricViews.catalogue.steward' | translate }}</dt><dd><xrm-record-name [id]="person" avatar /></dd> }
          </dl>
        } @else if (!fault()) { <base-message kind="loading" /> }
      </div>
      <ng-container modalActions>
        <a class="btn" [routerLink]="['/xrm/entity', entity, 'form']" [queryParams]="{ id: metricId() }">{{ 'metricViews.values.open' | translate }}</a>
      </ng-container>
    </base-modal>
  `,
  styles: `
    .panel { display: grid; gap: 1rem; }
    attome-dashboard-chart { block-size: 14rem; }
    p { margin: 0; }
  `,
})
export class MetricValuesComponent implements OnInit {
  private readonly metrics = inject(MetricService);
  private readonly entities = inject(EntityService);
  private readonly access = inject(AccessService);
  private readonly lang = inject(LangService);
  private readonly destroyed = inject(DestroyRef);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(DashboardWords);

  readonly metricId = input.required<string>();
  /** Its name, where the page knows it already. */
  readonly name = input('');
  readonly closed = output<void>();
  /** It has a new value. */
  readonly changed = output<void>();

  protected readonly entity = METRIC;
  protected readonly size = SHOWN;
  protected readonly tone = metricTone;
  protected readonly fault = signal('');
  protected readonly busy = signal(false);
  protected readonly outcome = signal<Outcome | null>(null);
  protected readonly mayChange = signal(false);
  protected readonly mayEnter = signal(false);
  readonly definition = signal<Definition | null>(null);
  readonly page = signal<Page<MetricValue> | null>(null);
  /** The newest periods, whatever page of the list is open. */
  private readonly newest = signal<readonly MetricValue[]>([]);
  /** What was aimed at, by the first day of its period. */
  private readonly targets = signal<ReadonlyMap<string, number>>(new Map());

  protected readonly latest = computed(() => this.newest().at(0));
  protected readonly line = computed<{ categories: ChartCategory[]; series: ChartSeries[] } | null>(() => {
    const values = currentValues(this.newest()).filter(value => value.actual !== null && value.actual !== undefined);
    if (values.length < 2) return null;
    const unit = this.definition()?.unit ?? '';
    const currency = /^[A-Z]{3}$/.test(unit) ? unit : null;
    const categories = values.map(value => ({ trackKey: value.id, label: this.periodOf(value), scale: true }));
    const drawn = (key: string, name: string, color: string, of: (value: MetricValue) => number | null | undefined): ChartSeries => ({
      trackKey: key, name, color, points: values.map((value, at) => {
        const amount = of(value);
        return amount === null || amount === undefined ? null : { trackKey: value.id, label: categories[at].label, value: amount, key: null, currency };
      }),
    });
    const aims = values.some(value => this.targetOf(value) !== undefined);
    return { categories, series: [
      drawn('values', aims ? this.lang.translate('metricViews.scorecard.value') : '', chartColor(0), value => value.actual),
      ...(aims ? [drawn('targets', this.lang.translate('metricViews.scorecard.target'), REST_COLOR, value => this.targetOf(value))] : []),
    ] };
  });
  protected readonly columns = computed<DataColumn<MetricValue>[]>(() => {
    const replaced = new Set((this.page()?.items ?? []).map(value => value.superseded_ref).filter(Boolean));
    const unit = this.definition()?.unit;
    return [
      { key: 'period_start', label: this.lang.translate('metricViews.catalogue.period'), value: value => this.periodOf(value),
        note: value => (replaced.has(value.id) ? this.lang.translate('metricViews.values.replaced') : '') },
      { key: 'actual', label: this.lang.translate('metricViews.scorecard.value'), kind: 'number', value: value => value.actual, written: value => this.words.metric(value.actual, unit),
        note: value => (this.mayChange() ? value.error_message : '') },
      ...(this.targets().size ? [{
        key: 'target', label: this.lang.translate('metricViews.scorecard.target'), kind: 'number' as const, value: (value: MetricValue) => this.targetOf(value), written: (value: MetricValue) => this.words.metric(this.targetOf(value), unit),
      }] : []),
      { key: 'status', label: this.lang.translate('metricViews.scorecard.state'), kind: 'status', tone: value => metricTone(this.stateOf(value)) ?? 'neutral',
        value: value => (this.stateOf(value) ? this.lang.translate(`metricViews.status.${this.stateOf(value)}`) : '') },
      { key: 'computed_at', label: this.lang.translate('dashboard.explain.computed'), kind: 'moment', wideOnly: true },
    ];
  });

  ngOnInit(): void {
    this.load();
    this.entities.getSchema(METRIC).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: schema => {
        const change = actionAllowed(schema.allowed_actions, 'update');
        this.mayChange.set(change);
        if (change) this.access.ready().pipe(takeUntilDestroyed(this.destroyed)).subscribe(() => this.mayEnter.set(this.access.hasPrivilege('attome_metric.enter_value')));
      },
      error: () => this.mayChange.set(false),
    });
  }

  protected load(): void {
    this.fault.set('');
    this.entities.get(METRIC, this.metricId()).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: record => this.definition.set(record.data as Definition),
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
    this.entities.list('dashboard_metric_target', {
      filters: [{ field: 'metric_ref', op: 'eq', value: this.metricId() }, { field: 'dimension_attribute', op: 'is_null' }], limit: 200,
      sorts: [{ field: 'period_start', dir: 'desc' }],
    }).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: found => this.targets.set(new Map(found.data.map(({ data }) => [String(data['period_start']).slice(0, 10), Number(data['target_value'])]))),
      // Without the right to read them the values stand alone.
      error: () => this.targets.set(new Map()),
    });
    this.turn(1);
  }

  protected targetOf(value: MetricValue): number | undefined { return this.targets().get(value.period_start.slice(0, 10)); }

  /** How the value is doing: only against a target, or that there is none. */
  protected stateOf(value: MetricValue): string {
    return value.status === 'failed' || value.status === 'no_data' || this.targetOf(value) !== undefined ? value.status : '';
  }

  protected turn(page: number): void {
    this.metrics.values(this.metricId(), page, SHOWN).pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: answer => {
        this.page.set(answer);
        if (page === 1) this.newest.set(answer.items);
      },
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }

  protected periodOf({ period_start }: MetricValue): string {
    return this.words.period({ period_start, period: this.definition()?.period, calendar_kind: this.definition()?.calendar_kind });
  }

  /** `again` replaces the value the period has already. */
  workOut(again = false): void {
    const id = this.metricId();
    this.ask(this.definition()?.source_kind === 'formula'
      // What it is made of comes first, or it would be made of old values.
      ? this.metrics.computeTree(id).pipe(map(({ metrics }): Outcome => {
        const own = metrics.find(one => one.metric_id === id);
        switch (own?.outcome) {
          case 'failed': return { how: 'failed', why: own.error ?? '' };
          case 'no_data': return { how: 'nothing' };
          case 'skipped': return { how: 'kept' };
          default: return { how: 'done' };
        }
      }))
      : this.metrics.compute(id, { force: again }).pipe(map(outcomeOf)));
  }

  /** `day` is any day of the period the value is for; without one it is the present period. */
  enter(amount: number, day: string): void {
    if (Number.isFinite(amount)) this.ask(this.metrics.compute(this.metricId(), { actual: amount, period_start: day || null, force: true }).pipe(map(outcomeOf)));
  }

  private ask(request: Observable<Outcome>): void {
    this.busy.set(true);
    this.outcome.set(null);
    request.pipe(takeUntilDestroyed(this.destroyed)).subscribe({
      next: outcome => {
        this.busy.set(false);
        this.outcome.set(outcome);
        if (outcome.how === 'kept') return;
        this.turn(1);
        this.changed.emit();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.outcome.set({ how: 'failed', why: this.lang.errorText(e) });
      },
    });
  }
}

function outcomeOf({ skipped, snapshot }: { skipped: boolean; snapshot: MetricValue }): Outcome {
  if (snapshot.status === 'failed') return { how: 'failed', why: snapshot.error_message ?? '' };
  if (snapshot.status === 'no_data') return { how: 'nothing' };
  return { how: skipped ? 'kept' : 'done' };
}
