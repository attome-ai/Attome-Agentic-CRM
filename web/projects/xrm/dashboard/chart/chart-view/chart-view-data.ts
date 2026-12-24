import { addDays } from '@attome/base';
import type { ChartAggregation, ChartDateBucket, ChartViewMetadata } from '@attome/xrm/core/query/data';
import { chartColor } from '../dashboard-chart/chart-colors';
import type { ChartBucket, ChartCategory, ChartKind, ChartSeries } from '../dashboard-chart/dashboard-chart.component';
import type { TimeName } from '../words/time-names';

/**
 * Turns the rows a `kind = chart` view's own query returned
 * (`POST /api/v1/query/execute` with the view's id — the same privilege- and
 * record-security-gated feed every other view kind renders over, D-429) into
 * what `DashboardChartComponent` draws, following the view's
 * `ChartViewMetadata` (`chart_view_metadata.rs`).
 *
 * The chart view has no server-side aggregation route of its own: the view
 * is bound to a stored query, and only that query's rows are the rows the
 * view may show. So the grouping happens here, over the fetched rows. The
 * caller fetches a bounded number of rows and says so when it had to stop
 * (`ChartViewComponent.truncated`).
 *
 * `x_field`/`y_fields[].field` are shape-checked by the backend, never
 * checked against the query's columns: a field the rows do not carry reads
 * as empty, never as a crash (same posture as that module's doc comment).
 * `show_legend` and `number_format` are advisory presentation hints the
 * dashboard chart does not implement; they are kept on the view and ignored
 * here. `stacked` draws a bar or column view as a stacked bar.
 */

/** The category key used for rows whose x value is empty. */
export const EMPTY_KEY = '';
/** The category key of the "Other" bucket (`other_bucket`). */
export const OTHER_KEY = '\u0000other';

export interface ChartViewData {
  kind:       ChartKind;
  categories: ChartCategory[];
  series:     ChartSeries[];
  threshold:  number | null;
}

export interface ChartViewLabels {
  /** Label for the `other_bucket` category. */
  other: string;
  /** Label for rows whose x (or group) value is empty. */
  empty: string;
  /** Use `label_ar` when a series has one. */
  arabic: boolean;
  /** The day a stored date falls on for the viewer, `YYYY-MM-DD`; null when it is no date. */
  day: (value: unknown) => string | null;
  /** What a stretch of time that begins on `day` is called. */
  time: (day: string, stretch: ChartDateBucket) => TimeName;
  /** A stored value in words: a choice by its label, a record by its name. */
  value: (field: string, value: unknown, row: Record<string, unknown>) => string;
  /** The values a field knows, in the order its builder gave them. */
  order: (field: string) => readonly string[];
}

/** The view's metadata is configured enough to draw: an x field and at least one series. */
export function isChartConfigured(meta: Partial<ChartViewMetadata> | null | undefined): boolean {
  return !!meta && typeof meta.x_field === 'string' && meta.x_field !== ''
    && Array.isArray(meta.y_fields) && meta.y_fields.length > 0;
}

export function chartKindFor(type: ChartViewMetadata['chart_type'] | undefined, stacked = false): ChartKind {
  switch (type) {
    case 'area':   return 'area';
    case 'bar':
    case 'column': return stacked ? 'stacked_bar' : 'bar';
    case 'donut':
    case 'pie':    return 'donut';
    case 'funnel': return 'funnel';
    case 'line':
    case undefined: return 'line';
    default:       return type;
  }
}

const UMM_AL_QURA = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', month: 'numeric', day: 'numeric' });

/** The first day of the Hijri month `day` falls in, and the month's number. */
function hijriMonth(day: string): { first: string; month: number } {
  const parts = UMM_AL_QURA.formatToParts(new Date(`${day}T00:00:00Z`));
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 1);
  return { first: addDays(day, 1 - part('day')), month: part('month') };
}

/** The first day of the stretch of time `day` falls in (all `YYYY-MM-DD`). Pure. */
export function stretchStart(day: string, stretch: ChartDateBucket): string {
  switch (stretch) {
    case 'day': return day;
    // From Monday on, as the server counts weeks.
    case 'week': return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
    case 'month': return `${day.slice(0, 7)}-01`;
    case 'quarter': {
      const month = Number(day.slice(5, 7));
      return `${day.slice(0, 5)}${String(month - ((month - 1) % 3)).padStart(2, '0')}-01`;
    }
    case 'year': return `${day.slice(0, 4)}-01-01`;
    case 'hijri_month': return hijriMonth(day).first;
    case 'hijri_year': {
      let at = hijriMonth(day);
      while (at.month > 1) at = hijriMonth(addDays(at.first, -1));
      return at.first;
    }
  }
}

function lookupName(row: Record<string, unknown>, field: string): string | null {
  const lookups = row['__lookups'];
  if (!lookups || typeof lookups !== 'object') return null;
  const meta = (lookups as Record<string, { name?: unknown } | undefined>)[field];
  return meta && typeof meta.name === 'string' && meta.name !== '' ? meta.name : null;
}

interface Keyed { key: string; label: string; short?: string; scale?: boolean }

function keyOf(row: Record<string, unknown>, field: string, bucket: ChartDateBucket | null | undefined, labels: ChartViewLabels): Keyed {
  const raw = row[field];
  if (raw === null || raw === undefined || raw === '') return { key: EMPTY_KEY, label: labels.empty };
  const day = bucket ? labels.day(raw) : null;
  if (bucket && day) {
    const first = stretchStart(day, bucket);
    return { key: first, scale: true, ...labels.time(first, bucket) };
  }
  const key = Array.isArray(raw) ? raw.map(String).join(', ') : String(raw);
  return { key, label: lookupName(row, field) ?? (labels.value(field, raw, row) || key) };
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** One aggregation over the values a (series, category) cell collected.
 * Mirrors SQL: `count` counts non-null values, the numeric functions ignore
 * values that are not numbers, and an empty set is `null` except for the
 * counts (0). */
export function aggregate(values: readonly unknown[], fn: ChartAggregation): number | null {
  const present = values.filter(v => v !== null && v !== undefined && v !== '');
  if (fn === 'count') return present.length;
  if (fn === 'count_distinct') return new Set(present.map(v => (typeof v === 'object' ? JSON.stringify(v) : String(v)))).size;
  const numbers = present.map(toNumber).filter((n): n is number => n !== null);
  if (numbers.length === 0) return null;
  switch (fn) {
    case 'sum': return numbers.reduce((a, b) => a + b, 0);
    case 'avg': return numbers.reduce((a, b) => a + b, 0) / numbers.length;
    case 'min': return Math.min(...numbers);
    case 'max': return Math.max(...numbers);
    case 'median': {
      const sorted = [...numbers].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The one currency a money field's rows are in; amounts of several currencies have none. */
function currencyOf(rows: readonly Record<string, unknown>[], field: string, fn: ChartAggregation): string | null {
  if (fn === 'count' || fn === 'count_distinct') return null;
  const codes = new Set(rows.filter(r => toNumber(r[field]) !== null).map(r => r[`${field}_currency`]));
  const [code] = codes;
  return codes.size === 1 && typeof code === 'string' && code !== '' ? code : null;
}

interface SeriesSpec { trackKey: string; name: string; color: string; field: string; fn: ChartAggregation; groupKey: string | null; currency: string | null }

/**
 * Builds the chart for `rows` under `meta`. Returns `null` when the view is
 * not configured yet (no x field or no series).
 */
export function buildChartViewData(
  rows: readonly Record<string, unknown>[],
  meta: Partial<ChartViewMetadata>,
  labels: ChartViewLabels,
): ChartViewData | null {
  if (!isChartConfigured(meta)) return null;
  const xField = meta.x_field!;
  const yFields = meta.y_fields!;
  const groupField = meta.group_by_field || null;

  // Categories and group values, first-seen order.
  const names = new Map<string, Keyed>();
  const groups = new Map<string, string>();
  const rowCategory: string[] = [];
  const rowGroup: (string | null)[] = [];
  for (const row of rows) {
    const x = keyOf(row, xField, meta.x_bucket, labels);
    if (!names.has(x.key)) names.set(x.key, x);
    rowCategory.push(x.key);
    if (groupField) {
      const g = keyOf(row, groupField, null, labels);
      if (!groups.has(g.key)) groups.set(g.key, g.label);
      rowGroup.push(g.key);
    } else {
      rowGroup.push(null);
    }
  }

  // One series per y field, or per (y field, group value).
  const specs: SeriesSpec[] = [];
  yFields.forEach((y, yi) => {
    const yName = (labels.arabic && y.label_ar) ? y.label_ar : y.label;
    const currency = meta.percent_of_total ? null : currencyOf(rows, y.field, y.aggregation);
    if (!groupField) {
      specs.push({ trackKey: `y${yi}`, name: yName, color: y.color || chartColor(yi), field: y.field, fn: y.aggregation, groupKey: null, currency });
      return;
    }
    for (const [gKey, gLabel] of groups) {
      const i = specs.length;
      specs.push({
        trackKey: `y${yi}|${gKey}`,
        name: yFields.length > 1 ? `${yName} · ${gLabel}` : gLabel,
        color: chartColor(i),
        field: y.field, fn: y.aggregation, groupKey: gKey, currency,
      });
    }
  });

  const compute = (categoryOf: (rowIndex: number) => string, categories: string[]): (number | null)[][] => {
    const index = new Map(categories.map((c, i) => [c, i]));
    return specs.map(spec => {
      const cells: unknown[][] = categories.map(() => []);
      rows.forEach((row, r) => {
        if (spec.groupKey !== null && rowGroup[r] !== spec.groupKey) return;
        const c = index.get(categoryOf(r));
        if (c !== undefined) cells[c].push(row[spec.field]);
      });
      return cells.map(values => aggregate(values, spec.fn));
    });
  };

  // Sort the categories.
  let categories = [...names.keys()];
  let values = compute(r => rowCategory[r], categories);
  const sort = meta.sort ?? 'x_asc';
  const total = (i: number) => values.reduce((sum, s) => sum + (s[i] ?? 0), 0);
  const order = categories.map((key, i) => ({ key, i }));
  // Time by its key; stages in their own order; everything else by the name a reader sees.
  const known = new Map(labels.order(xField).map((value, i) => [value, i]));
  const rank = (key: string) => known.get(key) ?? (key === EMPTY_KEY ? -1 : known.size);
  const nameOf = (key: string) => names.get(key)?.label ?? key;
  const byName = (a: string, b: string) => meta.x_bucket
    ? collator.compare(a, b)
    : rank(a) - rank(b) || collator.compare(nameOf(a), nameOf(b));
  order.sort((a, b) => {
    switch (sort) {
      case 'x_desc':     return byName(b.key, a.key);
      case 'value_asc':  return total(a.i) - total(b.i) || byName(a.key, b.key);
      case 'value_desc': return total(b.i) - total(a.i) || byName(a.key, b.key);
      default:           return byName(a.key, b.key);
    }
  });
  categories = order.map(o => o.key);

  // `limit`, folding the rest into "Other" when asked.
  const limit = meta.limit ?? null;
  if (limit !== null && categories.length > limit) {
    const kept = categories.slice(0, limit);
    if (meta.other_bucket) {
      const keptSet = new Set(kept);
      categories = [...kept, OTHER_KEY];
      values = compute(r => (keptSet.has(rowCategory[r]) ? rowCategory[r] : OTHER_KEY), categories);
    } else {
      categories = kept;
      values = compute(r => rowCategory[r], categories);
    }
  } else {
    values = compute(r => rowCategory[r], categories);
  }

  // Calculation modifiers, in the order the chart settings name them.
  values = values.map(series => {
    let out = series;
    if (meta.percent_of_total) {
      const sum = out.reduce<number>((a, v) => a + (v ?? 0), 0);
      out = out.map(v => (v === null ? null : sum === 0 ? 0 : (v / sum) * 100));
    }
    if (meta.cumulative) {
      let running = 0;
      out = out.map(v => { if (v === null) return null; running += v; return running; });
    }
    const window = meta.moving_average_window ?? null;
    if (window !== null && window >= 2) {
      out = out.map((v, i) => {
        if (v === null) return null;
        const span = out.slice(Math.max(0, i - window + 1), i + 1).filter((p): p is number => p !== null);
        return span.reduce((a, b) => a + b, 0) / span.length;
      });
    }
    return out;
  });

  const chartCategories: ChartCategory[] = categories.map(key => {
    if (key === OTHER_KEY) return { trackKey: 'other', label: labels.other, rest: true };
    const name = names.get(key);
    return {
      trackKey: `c:${key}`,
      label: name?.label ?? key,
      short: name?.short,
      scale: name?.scale,
      date: meta.x_bucket === 'day' && key !== EMPTY_KEY ? key : undefined,
    };
  });
  const series: ChartSeries[] = specs.map((spec, s) => ({
    trackKey: spec.trackKey,
    name: spec.name,
    color: spec.color,
    points: values[s].map((value, c): ChartBucket | null => value === null ? null : {
      trackKey: `${chartCategories[c].trackKey}|${spec.trackKey}`,
      label: chartCategories[c].label,
      value,
      key: null,
      seriesLabel: spec.name,
      currency: spec.currency,
    }),
  }));

  return {
    kind: chartKindFor(meta.chart_type, meta.stacked),
    categories: chartCategories,
    series,
    threshold: typeof meta.threshold?.value === 'number' ? meta.threshold.value : null,
  };
}
