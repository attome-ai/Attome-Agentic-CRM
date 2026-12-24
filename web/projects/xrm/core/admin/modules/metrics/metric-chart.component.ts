import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';
import { type Observable, forkJoin, map } from 'rxjs';

/** `metrics_catalogue::MetricInfo` (U4-T2). */
export interface MetricInfo {
  name: string;
  kind: 'counter' | 'gauge' | 'histogram';
  unit: string;
  en: string;
  ar: string;
}

/** `system_health::MetricPoint`: how much a counter rose, a histogram's average or a gauge's value in one step. */
interface MetricPoint {
  at: string;
  value: number;
}

/** A stretch of time and the seconds one point of it stands for. */
export const RANGES = [
  { key: 'hour', hours: 1, step: 60 },
  { key: 'day', hours: 24, step: 600 },
  { key: 'week', hours: 168, step: 3600 },
  { key: 'month', hours: 720, step: 21_600 },
] as const;
export type MetricRange = typeof RANGES[number];

/** The metrics with a reading in the last hour, in the order of the catalogue. */
export function recordedMetrics(sdk: SdkService): Observable<MetricInfo[]> {
  return forkJoin([
    sdk.get<{ items: MetricInfo[] }>('/api/v1/admin/ops/metrics/catalogue'),
    sdk.get<{ items: string[] }>('/api/v1/admin/ops/metrics/names'),
  ]).pipe(map(([catalogue, names]) => catalogue.items.filter(metric => names.items.includes(metric.name))));
}

/** What a metric tells, without the ways it can be split: a chart shows them together. */
export function metricName(metric: MetricInfo, lang: string): string {
  return lang === 'ar' ? metric.ar.replace(/،? (?:بحسب|حسب) .*$|\.$/, '') : metric.en.replace(/, by .*$|\.$/, '');
}

type Unit = readonly [name: string, size: number];
const TIME: readonly Unit[] = [['millisecond', 1], ['second', 1000], ['minute', 60_000], ['hour', 3_600_000], ['day', 86_400_000]];
const SIZE: readonly Unit[] = [['byte', 1], ['kilobyte', 1e3], ['megabyte', 1e6], ['gigabyte', 1e9], ['terabyte', 1e12]];
/** What the server counts in: how many of the smallest unit one is, and the units to write it in. */
const MEASURED: Readonly<Record<string, readonly [size: number, units: readonly Unit[]]>> = {
  milliseconds: [1, TIME], seconds: [1000, TIME], bytes: [1, SIZE],
};

/** The unit that suits an amount and what turns the server's number into it; a plain count has none. */
export function unitFor(measure: string, amount: number): { name: string; by: number } | null {
  if (!Object.hasOwn(MEASURED, measure)) return null;
  const [size, units] = MEASURED[measure];
  const [name, whole] = [...units].reverse().find(([, least]) => least <= amount * size) ?? units[0];
  return { name, by: size / whole };
}

/** One metric over a stretch of time: what it came to in words, and its line. */
@Component({
  selector: 'xrm-metric-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DashboardChartComponent, MessageComponent, RouterLink, TranslatePipe],
  template: `
    <article class="card" [attr.data-metric]="metric().name">
      <h2>@if (full()) { {{ name() }} } @else { <a routerLink="/xrm/admin/ops/metrics" [queryParams]="{ metric: metric().name }">{{ name() }}</a> }</h2>
      @if (full()) { <p class="row-note"><code dir="ltr">{{ metric().name }}</code></p> }
      @if (answer.problem()) {
        <base-message kind="error" [text]="answer.error()" (retry)="turn.set(turn() + 1)" />
      } @else if (figure(); as now) {
        <p><strong class="now" data-testid="metric-now">{{ now }}</strong>&ngsp;<span class="row-note">{{ note() | translate }}</span></p>
        @if (line(); as drawn) {
          <attome-dashboard-chart kind="line" [title]="name()" [unit]="drawn.unit" [categories]="drawn.categories" [series]="drawn.series" />
        }
      } @else if (answer.value()) {
        <p class="muted">{{ 'metricsPage.nothing' | translate }}</p>
      } @else { <base-message kind="loading" [rows]="3" /> }
    </article>
  `,
  styles: `
    :host { display: block; }
    article { block-size: 100%; }
    p { margin: 0; }
    .now { font-size: var(--text-figure); font-variant-numeric: tabular-nums; }
    attome-dashboard-chart { display: block; block-size: 10rem; }
    :host([full]) attome-dashboard-chart { block-size: 20rem; }
  `,
})
export class MetricChartComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly metric = input.required<MetricInfo>();
  readonly range = input<MetricRange>(RANGES[0]);
  /** It is the page's only chart: larger, with the code a monitoring tool knows it by. */
  readonly full = input(false, { transform: booleanAttribute });

  protected readonly turn = signal(0);
  protected readonly answer = answerTo(() => ({ name: this.metric().name, range: this.range(), turn: this.turn() }), ({ name, range }) => {
    const to = Date.now();
    const from = to - range.hours * 3_600_000;
    return this.sdk.get<{ items: MetricPoint[] }>('/api/v1/admin/ops/metrics/query', {
      query: { name, from: new Date(from).toISOString(), to: new Date(to).toISOString(), step: range.step },
    }).pipe(map(page => ({ from, range, points: page.items })));
  });

  protected readonly name = computed(() => metricName(this.metric(), this.lang.current()));

  /** The total of a counter, the latest reading of anything else. */
  protected readonly figure = computed(() => {
    const values = (this.answer.value()?.points ?? []).map(point => point.value);
    const { kind, unit } = this.metric();
    if (!values.length) return null;
    const value = kind === 'counter' ? values.reduce((sum, rise) => sum + rise, 0) : values[values.length - 1];
    if (unit === 'flag' && Number.isInteger(value)) return this.lang.translate(value ? 'ui.yes' : 'ui.no');
    if (unit === 'unix seconds') return this.format.day(value * 1000);
    const written = unitFor(unit, value);
    return written
      ? this.format.number(value * written.by, { style: 'unit', unit: written.name, unitDisplay: 'short', maximumFractionDigits: 1 })
      : this.format.number(value);
  });

  protected readonly note = computed(() => {
    const { kind } = this.metric();
    return kind === 'counter' ? `metricsPage.in.${this.answer.value()?.range.key ?? 'hour'}` : `metricsPage.${kind}`;
  });

  protected readonly line = computed<{ unit: string | null; categories: ChartCategory[]; series: ChartSeries[] } | null>(() => {
    const answer = this.answer.value();
    const metric = this.metric();
    if (!answer || metric.unit === 'unix seconds') return null;
    const { from, range: { hours, step }, points } = answer;
    const unit = unitFor(metric.unit, Math.max(0, ...points.map(point => point.value)));
    const values = new Map(points.map(point => [Math.round((Date.parse(point.at) - from) / 1000 / step), point.value * (unit?.by ?? 1)]));
    const categories = Array.from({ length: hours * 3600 / step }, (_, index) => {
      const at = from + index * step * 1000;
      return { trackKey: String(index), label: this.format.moment(at), short: hours > 24 ? this.format.shortDay(at) : this.format.time(at), scale: true };
    });
    return {
      unit: unit?.name ?? null,
      categories,
      series: [{ trackKey: metric.name, name: '', color: chartColor(0), points: categories.map(({ trackKey, label }, index) => {
        const value = values.get(index);
        return value === undefined ? null : { trackKey, label, value, key: null };
      }) }],
    };
  });
}
