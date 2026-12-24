import type { ChartKind, TimeStretch } from '@attome/xrm/dashboard/chart';
import type { RenderKind } from '@attome/xrm/dashboard/data';

/** Where a widget takes a filter's value from, and the field it narrows. */
export interface WidgetBinding { source?: string; name?: string; field?: string; op?: string }

/** What a widget's `config` says, as far as its picture depends on it. */
export interface WidgetConfig {
  content?: unknown;
  content_ar?: unknown;
  aggregate_only?: unknown;
  drill_levels?: unknown;
  data?: {
    source?: string;
    group?: { field?: string; bucket?: string | null } | null;
    bindings?: readonly WidgetBinding[] | null;
    presentation?: { percent_of_total?: boolean } | null;
  } | null;
  [key: string]: unknown;
}

/** One field a chart's groups are taken apart by, and for a day the stretch of time. */
export interface DrillLevel { attribute: string; grain?: TimeStretch | null }

function parsed(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** The names in an `emits` or `listens` column; none when it cannot be read. */
export function variableNames(raw: unknown): string[] {
  const names = parsed(raw);
  return Array.isArray(names) ? names.filter((one): one is string => typeof one === 'string' && one.length > 0) : [];
}

/** A widget's settings, or null when they cannot be read. */
export function widgetConfig(raw: unknown): WidgetConfig | null {
  const config = parsed(raw);
  return config && typeof config === 'object' && !Array.isArray(config) ? config as WidgetConfig : null;
}

/**
 * The fields the chart's groups are taken apart by, its own group first. A
 * list that begins with another field has no place for the clicked group, so
 * it counts as none.
 */
export function drillLevels(config: WidgetConfig | null, group: { field?: string | null; bucket?: string | null } | null | undefined): readonly DrillLevel[] {
  const raw = config?.drill_levels;
  const levels = Array.isArray(raw) ? raw.filter((one): one is DrillLevel => typeof one?.attribute === 'string') : [];
  const first = levels.at(0);
  return first && first.attribute === group?.field && (first.grain ?? null) === (group?.bucket ?? null) ? levels : [];
}

const CHARTS: ReadonlySet<string> = new Set<ChartKind>([
  'bar', 'line', 'area', 'donut', 'funnel', 'stacked_bar', 'combo', 'waterfall', 'treemap', 'sunburst', 'sankey', 'radar', 'polar',
  'heatmap', 'calendar_heatmap', 'pareto', 'control', 'scatter', 'bubble', 'range_area', 'box_plot', 'candlestick', 'correlation',
]);

/** The chart the server chose, or null when the widget is something else. */
export function chartKindOf(kind: RenderKind | null): ChartKind | null {
  const name = kind?.startsWith('chart_') ? kind.slice('chart_'.length) : '';
  return CHARTS.has(name) ? name as ChartKind : null;
}
