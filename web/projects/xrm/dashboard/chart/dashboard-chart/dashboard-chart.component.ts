import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, viewChild,
} from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { BucketKey } from '@attome/xrm/dashboard/data';
import { CHART_REGISTRY, ChartOption, EChartKind, isEChartKind } from '../registry/chart-registry';
import { EChartSurfaceComponent } from '../registry/echart-surface.component';
import { REST_COLOR, chartColor } from './chart-colors';
import {
  PlotArea, ValueAxis, areaAttr, bandCenter, barPath, barRects, donutPaths, plotArea, pointsAttr, scale, valueAxis,
} from './chart-geometry';

/** One drawable value. `trackKey` is the bucket's typed key (plus its series),
 * never its display label, so two groups that render the same text never
 * collide in an `@for` (the NG0955 duplicate-key warning). */
export interface ChartBucket {
  trackKey: string;
  label:    string;
  value:    number;
  /** The server's typed key; `null` for a row-mapped legacy query chart. */
  key:      BucketKey | null;
  /** The bucket's series key, when the definition has a series. */
  seriesKey?: BucketKey | null;
  /** The series' display name, for a drill's heading. */
  seriesLabel?: string;
  /** The currency of an amount. */
  currency?: string | null;
}

/** A category on the x axis (or a slice, or a funnel stage). */
export interface ChartCategory {
  trackKey: string;
  label: string;
  /** Its name on an axis, where that is shorter. */
  short?: string;
  /** The category's local date (`YYYY-MM-DD`) when it is one, for a calendar. */
  date?: string;
  /** It stands on a scale (a month, a band of amounts), so a crowded axis may leave its name out. */
  scale?: boolean;
  /** What the other categories leave over: grey, like nothing that has a name. */
  rest?: boolean;
}

/** One series: a value (or `null` for no value) per category, in category order. */
export interface ChartSeries {
  trackKey: string;
  name:     string;
  color:    string;
  points:   (ChartBucket | null)[];
  /** P6-T1: the two fields a `corr` measure correlates, for a correlation matrix. */
  pair?:    [string, string];
}

export type SvgChartKind = 'bar' | 'line' | 'area' | 'donut' | 'funnel';
export type ChartKind = SvgChartKind | EChartKind;

const DEFAULT_WIDTH = 320;
const DEFAULT_HEIGHT = 180;
/** About how wide one letter of an axis is. */
const LETTER = 6.4;
/** As long as there are no more bars than this, each one carries its value. */
const LABELLED_BARS = 12;
/** A line of more points shows its dot only at the pointer. */
const DOTS_UP_TO = 24;
/** From here on an axis writes its numbers in few letters: 20K. */
const LARGE = 10_000;

/**
 * The product's one chart: bars, lines, areas, rings and funnels drawn as
 * SVG, with an axis, the values at the pointer, and the same values as a
 * table behind a button.
 *
 * It draws numbers the server computed and nothing else (D-522) — see
 * `chart-geometry.ts` for the placement rules and `chart-colors.ts` for the
 * colours. Bars whose names do not fit side by side get a row each, so a name
 * is never cut in half or left out.
 *
 * **Accessibility.** A non-interactive chart is one `role="img"` whose label
 * summarises the data; its marks are hidden from assistive technology. An
 * interactive chart (its values drill or cross-filter) is a `role="group"`
 * with a button over each value, larger than the mark, operable with Enter
 * and Space. Either way the table gives the same values as text, and in an
 * interactive chart the table's values are buttons too.
 *
 * **Size.** The SVG is drawn in pixels at the size of its container
 * (a `ResizeObserver`), so axis text is never stretched; without one it
 * falls back to 320×180.
 *
 * **The other kinds.** P6's chart types are drawn by ECharts through
 * `registry/chart-registry.ts`, loaded on first use, so a dashboard of these
 * five kinds never downloads it. Their marks are not focusable: the chart is
 * one image, a table beside it gives screen readers the values, and the table
 * button offers the same values as buttons when the chart is interactive.
 */
@Component({
  selector:   'attome-dashboard-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [EChartSurfaceComponent, NgTemplateOutlet, TranslatePipe],
  styleUrls:  ['./dashboard-chart.component.css'],
  templateUrl: './dashboard-chart.component.html',
})
export class DashboardChartComponent {
  private readonly lang = inject(LangService);
  private readonly local = inject(LocalFormat);

  readonly kind        = input.required<ChartKind>();
  readonly title       = input('');
  readonly categories  = input.required<ChartCategory[]>();
  readonly series      = input.required<ChartSeries[]>();
  readonly threshold   = input<number | null>(null);
  /** What its values are measured in, by the name `Intl` has for it: `percent` (0 to 100), `second`. */
  readonly unit        = input<string | null>(null);
  /** Whether a value responds to click and keyboard (drill or cross-filter). */
  readonly interactive = input(false);

  /** A value was activated by click, Enter or Space. */
  readonly selected = output<ChartBucket>();

  readonly showTable = signal(false);
  /** The category (or the part of a ring) the pointer or the keyboard is on. */
  readonly at = signal<number | null>(null);
  readonly width  = signal(DEFAULT_WIDTH);
  readonly height = signal(DEFAULT_HEIGHT);

  private readonly surface = viewChild<ElementRef<HTMLElement>>('surface');

  constructor() {
    // Re-attached whenever the surface is recreated (the table button removes it).
    effect(onCleanup => {
      const element = this.surface()?.nativeElement;
      if (!element || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(entries => {
        const box = entries[0]?.contentRect;
        if (!box || box.width < 40 || box.height < 40) return;
        this.width.set(Math.round(box.width));
        this.height.set(Math.round(box.height));
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
  }

  readonly rtl = computed(() => this.lang.isRtl());

  /** Every drawn value, for the summary and the value axis. */
  private readonly allBuckets = computed(() =>
    this.series().flatMap(s => s.points.filter((p): p is ChartBucket => p !== null)));

  readonly axis = computed<ValueAxis>(() => {
    const values = this.allBuckets().map(b => b.value);
    const threshold = this.threshold();
    return valueAxis(threshold === null ? values : [...values, threshold]);
  });

  private readonly large = computed(() => Math.max(-this.axis().min, this.axis().max) >= LARGE);

  private readonly tickLabels = computed(() => this.axis().ticks.map(t => ({ value: t, label: this.short(t) })));

  /** One bar per name, few enough for each to carry its value. */
  private readonly labelled = computed(() =>
    this.kind() === 'bar' && this.series().length === 1 && this.categories().length <= LABELLED_BARS);

  readonly area = computed<PlotArea>(() => {
    const widest = Math.max(...this.tickLabels().map(t => t.label.length), 1);
    return plotArea(this.width(), this.height(), widest * LETTER, this.rtl(), this.labelled() ? 20 : 10);
  });

  /** The room of one category. */
  private readonly band = computed(() => this.area().width / Math.max(1, this.categories().length));

  /** The y of each tick and its label's anchor side. */
  readonly ticks = computed(() => {
    const area = this.area();
    const axis = this.axis();
    return this.tickLabels().map(t => ({
      ...t,
      y: scale(t.value, axis, area.top + area.height, area.top),
      labelX: this.rtl() ? area.left + area.width + 6 : area.left - 6,
    }));
  });

  readonly labelAnchor = computed(() => this.rtl() ? 'start' : 'end');
  readonly right = computed(() => this.area().left + this.area().width);
  readonly bottom = computed(() => this.area().top + this.area().height);

  /** The names under the plot: as many as fit, each as long as its room. */
  readonly categoryLabels = computed(() => {
    const categories = this.categories();
    const names = categories.map(c => c.short ?? c.label);
    const longest = Math.max(0, ...names.map(n => n.length)) * LETTER + 10;
    const every = Math.max(1, Math.ceil(Math.min(Math.max(longest, 36), 96) / this.band()));
    const letters = Math.max(3, Math.floor((this.band() * every - 8) / LETTER));
    return categories
      .map((c, i) => ({
        trackKey: c.trackKey,
        full: c.label,
        text: names[i].length > letters ? `${names[i].slice(0, letters - 1).trimEnd()}…` : names[i],
        x: bandCenter(i, categories.length, this.area(), this.rtl()),
        index: i,
      }))
      .filter(l => l.index % every === 0);
  });

  /** The limit a value is held against, with its name and number at the end of the line. */
  readonly limit = computed(() => {
    const value = this.threshold();
    if (value === null) return null;
    return {
      y: scale(value, this.axis(), this.bottom(), this.area().top),
      share: (value / this.most()) * 100,
      text: this.lang.translate('dashboard.chart.limit', { value: this.format(value, this.allBuckets()[0]?.currency) }),
    };
  });

  /** The largest amount a row can show, which its bar is measured against. */
  private readonly most = computed(() =>
    Math.max(...this.allBuckets().map(b => Math.abs(b.value)), Math.abs(this.threshold() ?? 0)) || 1);

  /** A row per bar: always for a funnel, and for bars whose names do not fit side by side. */
  readonly asRows = computed(() => {
    const categories = this.categories();
    if (this.kind() === 'funnel') return true;
    if (this.kind() !== 'bar' || this.series().length !== 1 || categories.some(c => c.scale)) return false;
    const longest = Math.max(0, ...categories.map(c => c.label.length));
    return longest * LETTER + 8 > this.band() && this.allBuckets().every(b => b.value >= 0);
  });

  readonly rows = computed(() => {
    const first = this.series().at(0);
    return (first?.points ?? []).flatMap((bucket, index) => bucket && first ? [{
      bucket, percent: (Math.abs(bucket.value) / this.most()) * 100, color: this.partColor(first, index),
    }] : []);
  });

  readonly bars = computed(() => {
    const series = this.series();
    const values = series.map(s => s.points.map(p => p?.value ?? 0));
    return barRects(values, this.axis(), this.area(), this.rtl()).flatMap(bar => {
      const bucket = series[bar.series].points[bar.category];
      if (!bucket) return [];
      const below = bucket.value < 0;
      const text = this.labelled() ? this.short(bucket.value) : '';
      return [{
        bucket,
        index: bar.category,
        trackKey: `${bucket.trackKey}|${bar.series}`,
        name: series[bar.series].name,
        color: series.length > 1 ? series[bar.series].color : this.partColor(series[0], bar.category),
        path: barPath(bar, below),
        x: bar.x - 1,
        width: bar.width + 2,
        text: text.length * LETTER <= this.band() ? text : '',
        textX: bar.x + bar.width / 2,
        textY: below ? bar.y + bar.height + 13 : bar.y - 6,
      }];
    });
  });

  readonly lines = computed(() => {
    const categories = this.categories().length;
    const axis = this.axis();
    const area = this.area();
    return this.series().map(s => {
      const dots = s.points.flatMap((bucket, index) => bucket ? [{
        bucket, index,
        x: bandCenter(index, categories, area, this.rtl()),
        y: scale(bucket.value, axis, area.top + area.height, area.top),
      }] : []);
      return { trackKey: s.trackKey, name: s.name, color: s.color, points: pointsAttr(dots), area: areaAttr(dots, axis, area), dots };
    });
  });

  /** Whether a line shows all its dots, or only the ones at the pointer. */
  readonly everyDot = computed(() => this.categories().length <= DOTS_UP_TO);

  /** The value a single line ends on. */
  readonly ending = computed(() => {
    const lines = this.lines();
    const last = lines.length === 1 && lines[0].dots.length > 1 ? lines[0].dots.at(-1) : undefined;
    return last ? { x: last.x, y: last.y - 10, text: this.short(last.bucket.value) } : null;
  });

  /** The place the pointer is on, with every value that stands there. */
  readonly pointed = computed(() => {
    const index = this.at();
    const category = index === null ? undefined : this.categories().at(index);
    if (index === null || !category) return null;
    const x = bandCenter(index, this.categories().length, this.area(), this.rtl());
    return {
      index, x,
      label: category.label,
      band: { x: x - this.band() / 2, width: this.band() },
      before: x > this.width() / 2,
      values: this.series().flatMap(s => {
        const bucket = s.points[index];
        return bucket ? [{ trackKey: s.trackKey, name: s.name, color: s.color, text: this.format(bucket.value, bucket.currency) }] : [];
      }),
    };
  });

  /** Whether the names of a ring's parts stand beside it rather than below. */
  readonly beside = computed(() => this.width() >= 280);

  readonly donutSize = computed(() => this.beside()
    ? Math.max(64, Math.min(this.height(), this.width() * 0.45))
    : Math.max(64, Math.min(this.height() * 0.55, this.width() * 0.7)));

  readonly slices = computed(() => {
    const first = this.series().at(0);
    if (!first) return [];
    const middle = this.donutSize() / 2;
    const values = first.points.map(p => p?.value ?? 0);
    const paths = donutPaths(values, middle, middle, middle, middle * 0.64);
    const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
    return first.points.flatMap((bucket, index) => bucket ? [{
      bucket, index,
      path: paths[index],
      color: this.categories().at(index)?.rest ? REST_COLOR : chartColor(index),
      share: total > 0 && bucket.value > 0 ? this.part(bucket.value / total) : '',
    }] : []);
  });

  /** What the ring says in its middle: the part at the pointer, else the whole. */
  readonly middle = computed(() => {
    const part = this.slices().find(s => s.index === this.at());
    if (part) return { value: part.share, name: part.bucket.label };
    const total = this.slices().reduce((sum, s) => sum + Math.max(0, s.bucket.value), 0);
    return { value: this.short(total), name: this.lang.translate('dashboard.chart.total') };
  });

  /** The text alternative's one-line summary (also the image's label). */
  readonly summary = computed(() => {
    const buckets = this.allBuckets();
    if (buckets.length === 0) return this.title();
    const max = buckets.reduce((a, b) => (b.value > a.value ? b : a));
    const min = buckets.reduce((a, b) => (b.value < a.value ? b : a));
    return this.lang.translate('dashboard.chart.summary', {
      title: this.title(),
      count: buckets.length,
      n: this.local.number(buckets.length),
      maxLabel: max.label || this.title(),
      maxValue: this.format(max.value, max.currency),
      minLabel: min.label || this.title(),
      minValue: this.format(min.value, min.currency),
    });
  });

  /** The table alternative: one row per category, one column per series. */
  readonly tableRows = computed(() => {
    const series = this.series();
    return this.categories().map((c, i) => ({
      category: c, cells: series.map(s => ({ trackKey: s.trackKey, name: s.name, bucket: s.points[i] ?? null })),
    }));
  });

  readonly legend = computed(() => {
    const kind = this.kind();
    const named = isEChartKind(kind) ? CHART_REGISTRY[kind].legend : kind === 'bar' || kind === 'line' || kind === 'area';
    return this.series().length > 1 && named;
  });

  /** Whether ECharts draws this kind. */
  readonly drawnByLibrary = computed(() => isEChartKind(this.kind()));

  readonly option = computed<ChartOption | null>(() => {
    const kind = this.kind();
    // A kind that needs more series than there are says so instead of drawing half.
    if (!isEChartKind(kind) || CHART_REGISTRY[kind].minSeries > this.series().length) return null;
    return CHART_REGISTRY[kind].option({
      categories: this.categories(),
      series: this.series(),
      threshold: this.threshold(),
      rtl: this.rtl(),
      // The SVG inherits the text colour of the page.
      textColor: 'currentColor',
      locale: this.lang.intlLocale(),
      labels: {
        cumulativeShare: this.lang.translate('dashboard.chart.cumulativeShare'),
        mean: this.lang.translate('dashboard.chart.mean'),
        upperLimit: this.lang.translate('dashboard.chart.upperLimit'),
        lowerLimit: this.lang.translate('dashboard.chart.lowerLimit'),
        limit: this.limit()?.text ?? '',
      },
      format: (value, currency) => this.format(value, currency),
      compact: value => this.short(value),
    });
  });

  toggleTable(): void {
    this.showTable.update(v => !v);
    this.at.set(null);
  }

  /** The category nearest to the pointer. */
  point(event: PointerEvent): void {
    const count = this.categories().length;
    if (!count) return;
    const x = event.clientX - (event.currentTarget as Element).getBoundingClientRect().left;
    const slot = Math.min(count - 1, Math.max(0, Math.floor((x - this.area().left) / this.band())));
    this.at.set(this.rtl() ? count - 1 - slot : slot);
  }

  activate(bucket: ChartBucket, event?: Event): void {
    event?.preventDefault();
    if (this.interactive()) this.selected.emit(bucket);
  }

  markLabel(bucket: ChartBucket, seriesName: string): string {
    const name = [bucket.label, seriesName].filter(Boolean).join(' · ');
    return `${name}: ${this.format(bucket.value, bucket.currency)}`;
  }

  /** A value in full, with its currency when it is an amount. */
  format(value: number | null | undefined, currency?: string | null): string {
    if (value === null || value === undefined) return '—';
    if (this.unit()) return this.measured(value);
    return currency ? this.local.money(value, currency) : this.local.number(value);
  }

  /** A value on an axis or a bar: 1,284, and 12.9K once the chart goes that far. */
  private short(value: number): string {
    if (this.unit()) return this.measured(value);
    return this.large() ? this.local.compact(value) : this.local.number(value);
  }

  private measured(value: number): string {
    return this.local.number(value, { style: 'unit', unit: this.unit() ?? undefined, unitDisplay: 'short', maximumFractionDigits: 1 });
  }

  /** How much of the whole a part is. */
  private part(share: number): string {
    return this.local.percent(share, share < 0.01 ? 1 : 0);
  }

  /** The bars of one series share its colour; what is left over is grey. */
  private partColor(series: ChartSeries, index: number): string {
    return this.categories().at(index)?.rest ? REST_COLOR : series.color;
  }
}
