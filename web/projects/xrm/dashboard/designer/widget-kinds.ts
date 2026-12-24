import type { ToolPicture } from '@attome/xrm/canvas';
import type { MeasureFn } from '@attome/xrm/dashboard/data';

import type { Group, Level, Measure, Numbers, WidgetProps } from './dashboard-doc';

/** What the palette calls its groups, in this order. */
export const GROUPS = ['numbers', 'charts', 'more', 'lists', 'text'] as const;

/** One kind of widget: what it looks like, how large a new one is, and what it needs to be told. */
export interface WidgetKind {
  /** How it is stored (`dashboard_widget.widget_type`), and what its name is found by. */
  readonly type: string;
  /** Other stored types that are drawn just the same. */
  readonly same?: readonly string[];
  readonly group: (typeof GROUPS)[number];
  readonly picture: ToolPicture;
  /** Cells across and down. */
  readonly size: readonly [number, number];
  readonly shows: 'numbers' | 'rows' | 'metrics' | 'text' | 'rules' | 'nothing';
  /** What its numbers are grouped by: any field, days on a calendar, stretches of time, bands of an amount. */
  readonly by?: 'field' | 'day' | 'time' | 'band';
  /** A second field takes each group apart: it may, or has to. */
  readonly split?: 'may' | 'must';
  /** The fewest and the most numbers side by side. */
  readonly numbers?: readonly [number, number];
  /** The numbers it always shows, all of the same field. */
  readonly fixed?: readonly MeasureFn[];
  /** It has an axis of values, so a line can stand for a target. */
  readonly line?: true;
}

const ONE = [1, 1] as const;

/** Small drawings on a field of 48 by 28. */
const DRAWN: Readonly<Record<string, ToolPicture>> = {
  metric: { line: 'M12 8l5-4v20M25 9c0-7 12-7 12 0 0 6-12 9-12 15h13' },
  scorecard: { soft: 'M4 4h40v4H4zM4 12h40v4H4zM4 20h40v4H4z', solid: 'M4 4h30v4H4zM4 12h18v4H4zM4 20h36v4H4z' },
  trendline: { line: 'M3 22l9-4 9 2 9-9 9 1 5-6', solid: 'M41 6a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0z' },
  bar_chart: { solid: 'M6 28V14h7v14zM17 28V5h7v23zM28 28V18h7v10zM39 28V10h5v18z' },
  line_chart: { line: 'M3 22l10-9 9 5 11-12 12 6' },
  area_chart: { soft: 'M3 28V20l10-8 9 5 11-12 12 6v17z', line: 'M3 20l10-8 9 5 11-12 12 6' },
  donut_chart: {
    soft: 'M24 2a12 12 0 1 1 0 24a12 12 0 1 1 0-24zm0 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12z',
    solid: 'M24 2a12 12 0 0 1 10.39 18l-5.2-3a6 6 0 0 0-5.19-9z',
  },
  stacked_bar_chart: { solid: 'M6 28V18h8v10zM20 28V14h8v14zM34 28V20h8v8z', soft: 'M6 17V9h8v8zM20 13V3h8v10zM34 19V8h8v11z' },
  combo_chart: { soft: 'M6 28V16h8v12zM20 28V11h8v17zM34 28V18h8v10z', line: 'M4 10l14 4 14-9 12 3' },
  funnel_chart: { solid: 'M4 2h40l-5 6H9zM10 10h28l-5 6H15zM16 18h16l-4 6h-8z' },
  waterfall_chart: { solid: 'M3 28V16h7v12zM12 16V8h7v8zM30 14V4h7v10zM39 28V4h6v24z', soft: 'M21 14V8h7v6z' },
  treemap: { solid: 'M3 2h22v24H3z', soft: 'M27 2h18v13H27zM27 17h9v9h-9zM38 17h7v9h-7z' },
  sunburst_chart: {
    soft: 'M24 2a12 12 0 1 1 0 24a12 12 0 1 1 0-24zm0 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16z',
    solid: 'M24 8a6 6 0 1 1 0 12a6 6 0 1 1 0-12zm0 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4z',
  },
  sankey_diagram: { soft: 'M8 3c14 0 18 5 32 5v6c-14 0-18-4-32-4zM8 14c14 0 18 4 32 4v6c-14 0-18-2-32-2z', solid: 'M4 3h4v7H4zM4 14h4v8H4zM40 8h4v6h-4zM40 18h4v6h-4z' },
  radar_chart: { line: 'M24 2l11 6v12l-11 6-11-6V8z', soft: 'M24 6l7 5-1 8-6 3-7-4 1-7z' },
  polar_chart: { solid: 'M24 14V2a12 12 0 0 1 12 12z', soft: 'M24 14h9a9 9 0 0 1-9 9zM24 14v7a7 7 0 0 1-7-7zM24 14H14a10 10 0 0 1 10-10z' },
  heatmap: {
    solid: 'M4 2h9v7H4zM26 2h9v7h-9zM15 11h9v7h-9zM37 11h7v7h-7zM26 20h9v6h-9z',
    soft: 'M15 2h9v7h-9zM37 2h7v7h-7zM4 11h9v7H4zM26 11h9v7h-9zM4 20h9v6H4zM15 20h9v6h-9zM37 20h7v6h-7z',
  },
  calendar_heatmap: {
    solid: 'M4 8h5v5H4zM16 2h5v5h-5zM22 14h5v5h-5zM34 8h5v5h-5zM40 20h5v5h-5zM10 20h5v5h-5z',
    soft: 'M4 14h5v5H4zM4 20h5v5H4zM10 2h5v5h-5zM10 8h5v5h-5zM10 14h5v5h-5zM16 8h5v5h-5zM16 14h5v5h-5zM16 20h5v5h-5zM22 2h5v5h-5zM22 8h5v5h-5zM22 20h5v5h-5zM28 2h5v5h-5zM28 8h5v5h-5zM28 14h5v5h-5zM28 20h5v5h-5zM34 2h5v5h-5zM34 14h5v5h-5zM34 20h5v5h-5zM40 2h5v5h-5zM40 8h5v5h-5zM40 14h5v5h-5z',
  },
  pareto_chart: { soft: 'M4 28V7h8v21zM15 28V15h8v13zM26 28V20h8v8zM37 28V24h7v4z', line: 'M5 8c8-3 20-5 39-5' },
  control_chart: { line: 'M3 15l7-5 7 8 7-5 7 4 7-8 7 5', soft: 'M3 3h42v1.5H3zM3 23h42v1.5H3z' },
  scatter_plot: { solid: 'M8 20a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0zM16 13a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0zM24 17a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0zM29 8a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0zM38 5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0z' },
  bubble_chart: { soft: 'M20 11a8 8 0 1 0 16 0a8 8 0 1 0-16 0z', solid: 'M6 18a5 5 0 1 0 10 0a5 5 0 1 0-10 0zM35 21a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0z' },
  range_area_chart: { soft: 'M3 15l10-6 10 4 11-9 11 5v9l-11-4-11 8-10-3-10 5z' },
  box_plot: { solid: 'M8 10h8v10H8zM32 6h8v11h-8z', line: 'M12 4v6M12 20v5M36 2v4M36 17v7M9 4h6M9 25h6M33 2h6M33 24h6' },
  candlestick_chart: { solid: 'M7 9h6v11H7zM21 5h6v9h-6zM35 12h6v10h-6z', line: 'M10 4v5M10 20v4M24 2v3M24 14v6M38 7v5M38 22v4' },
  correlation_matrix: { solid: 'M12 2h7v7h-7zM21 11h7v7h-7zM30 20h7v6h-7z', soft: 'M21 2h7v7h-7zM30 2h7v7h-7zM12 11h7v7h-7zM30 11h7v7h-7zM12 20h7v6h-7zM21 20h7v6h-7z' },
  histogram: { solid: 'M5 28V20h7v8zM13 28V12h7v16zM21 28V4h7v24zM29 28V10h7v18zM37 28V19h7v9z' },
  table: { solid: 'M4 3h40v4H4z', soft: 'M4 10h40v3H4zM4 16h40v3H4zM4 22h40v3H4z' },
  timeline: { solid: 'M4 4h16v4H4zM14 12h20v4H14zM28 20h16v4H28z' },
  cohort: { solid: 'M4 3h8v6H4zM4 11h8v6H4zM4 19h8v6H4z', soft: 'M14 3h8v6h-8zM24 3h8v6h-8zM34 3h8v6h-8zM14 11h8v6h-8zM24 11h8v6h-8zM14 19h8v6h-8z' },
  declarative_widget: { solid: 'M4 3h40v4H4zM32 10h12v3H32zM32 22h12v3H32z', soft: 'M4 10h26v3H4zM4 16h40v3H4zM4 22h26v3H4z' },
  rich_text: { solid: 'M4 4h24v3H4z', soft: 'M4 11h40v2H4zM4 16h40v2H4zM4 21h28v2H4z' },
  divider: { solid: 'M4 13h40v2H4z' },
};

const drawn = (type: string, kind: Omit<WidgetKind, 'type' | 'picture'>): WidgetKind => ({ type, picture: DRAWN[type], ...kind });
const chart = (type: string, group: 'charts' | 'more', more: Partial<WidgetKind> = {}): WidgetKind =>
  drawn(type, { group, size: [4, 3], shows: 'numbers', by: 'field', numbers: ONE, ...more });

/**
 * Everything that can be put on a dashboard, in the order it is offered.
 * Types that are drawn just the same are offered once.
 */
export const KINDS: readonly WidgetKind[] = [
  drawn('metric', { group: 'numbers', size: [3, 1], shows: 'numbers', numbers: ONE }),
  drawn('trendline', { group: 'numbers', size: [4, 2], shows: 'metrics' }),
  drawn('scorecard', { group: 'numbers', size: [6, 3], shows: 'metrics' }),
  chart('bar_chart', 'charts', { same: ['column_chart'], line: true }),
  chart('line_chart', 'charts', { split: 'may', line: true }),
  chart('area_chart', 'charts', { split: 'may', line: true }),
  chart('donut_chart', 'charts', { same: ['pie_chart', 'donut'] }),
  chart('stacked_bar_chart', 'charts', { split: 'must', line: true }),
  chart('combo_chart', 'charts', { numbers: [2, 5], line: true }),
  chart('funnel_chart', 'more'),
  chart('waterfall_chart', 'more'),
  chart('pareto_chart', 'more', { line: true }),
  chart('treemap', 'more', { split: 'may' }),
  chart('sunburst_chart', 'more', { split: 'must' }),
  chart('sankey_diagram', 'more', { split: 'must', size: [6, 4] }),
  chart('heatmap', 'more', { split: 'must', size: [6, 3] }),
  chart('calendar_heatmap', 'more', { by: 'day', size: [8, 2] }),
  chart('radar_chart', 'more', { split: 'may' }),
  chart('polar_chart', 'more', { split: 'may' }),
  chart('scatter_plot', 'more', { numbers: [2, 2] }),
  chart('bubble_chart', 'more', { numbers: [3, 3] }),
  chart('range_area_chart', 'more', { numbers: [2, 2] }),
  chart('histogram', 'more', { same: ['distribution_chart'], by: 'band' }),
  chart('box_plot', 'more', { fixed: ['min', 'q1', 'median', 'q3', 'max'] }),
  chart('candlestick_chart', 'more', { by: 'time', fixed: ['first', 'last', 'min', 'max'] }),
  chart('control_chart', 'more', { by: 'time' }),
  chart('correlation_matrix', 'more', { by: undefined, numbers: [1, 3] }),
  drawn('table', {
    group: 'lists', size: [6, 3], shows: 'rows',
    same: [
      'entity_data_grid', 'list', 'task_queue', 'approval_queue', 'ticket_queue', 'sla_monitor', 'escalation_monitor', 'recent_activities_feed', 'calendar_deadlines',
      'notification_feed', 'assignment_queue', 'exception_queue', 'work_queue_board',
    ],
  }),
  drawn('timeline', { group: 'lists', size: [8, 3], shows: 'rows', same: ['gantt_chart'] }),
  drawn('cohort', { group: 'lists', size: [6, 3], shows: 'rows', same: ['cohort_chart'] }),
  drawn('declarative_widget', { group: 'lists', size: [6, 3], shows: 'rules' }),
  drawn('rich_text', { group: 'text', size: [4, 1], shows: 'text', same: ['text'] }),
  drawn('divider', { group: 'text', size: [12, 1], shows: 'nothing' }),
];

const BY_TYPE = new Map(KINDS.flatMap(kind => [kind.type, ...(kind.same ?? [])].map(type => [type, kind] as const)));

/** What a stored type is; null for one that nothing draws. */
export function kindOf(type: string): WidgetKind | null { return BY_TYPE.get(type) ?? null; }

/** Whether a number is worked out from a field's amounts, not from the records themselves. */
export function ofAField(how: MeasureFn): boolean { return how !== 'count'; }

const COUNT: Measure = { aggregation: 'count' };
/** A number nobody has said the field of yet. */
const OPEN: Measure = { aggregation: 'sum' };

/** Fills up to `least` numbers: the records are counted once, then each further number has to be chosen. */
function filledUp(measures: readonly Measure[], least: number): Measure[] {
  const all = [...measures];
  while (all.length < least) all.push(all.some(({ aggregation }) => aggregation === 'count') ? OPEN : COUNT);
  return all;
}

/** The numbers a new chart begins with. */
export function firstNumbers({ type, fixed, numbers = ONE }: WidgetKind): Measure[] {
  return fixed || type === 'correlation_matrix' ? [] : filledUp([], numbers[0]);
}

/** The pairs of these fields, each once. */
export function pairs(fields: readonly string[]): Measure[] {
  return fields.flatMap((field, at) => fields.slice(at + 1).map((paired_field): Measure => ({ aggregation: 'corr', field, paired_field })));
}

/** The fields a matrix compares, in the order they were chosen. */
export function comparedFields(measures: readonly Measure[]): string[] {
  return [...new Set(measures.flatMap(({ field, paired_field }) => [field, paired_field]))].filter((name): name is string => !!name);
}

/** What a chart says, kept as far as another kind of chart can say it too. */
export function drawnAs(kind: WidgetKind, { measures, group, series, presentation, ...rest }: Numbers): Numbers {
  const field = measures.find(one => one.field && ofAField(one.aggregation) && one.aggregation !== 'count_distinct')?.field;
  const [fewest, most] = kind.numbers ?? ONE;
  // Those that belong together mean nothing without each other.
  const free = measures.some(({ aggregation }) => aggregation === 'corr' || aggregation === 'first' || aggregation === 'q1')
    ? [field ? { aggregation: 'sum', field } satisfies Measure : COUNT] : measures;
  const shown: Measure[] = kind.fixed ? (field ? kind.fixed.map(aggregation => ({ aggregation, field })) : [])
    : kind.type === 'correlation_matrix' ? measures.filter(({ aggregation }) => aggregation === 'corr')
    : filledUp(free, fewest).slice(0, most);
  const kept = groupFor(kind, group);
  return sayable(kind, {
    ...rest, measures: shown, ...(kept ? { group: kept } : {}), ...(kept && kind.split && series ? { series } : {}),
    ...(presentation ? { presentation } : {}),
  });
}

function groupFor({ by }: WidgetKind, group: Group | undefined): Group | null {
  if (!by || !group) return null;
  if (by === 'day') return group.bucket ? { field: group.field, bucket: 'day' } : null;
  if (by === 'time') return group.bucket ? { field: group.field, bucket: group.bucket } : null;
  return by === 'band' ? (group.bin_width ? group : null) : group;
}

/** Whether its groups are stretches of time or bands of an amount, which have an order of their own. */
export const isScale = (group: Group | undefined): boolean => !!group?.bucket || !!group?.bin_width;

/** The same numbers without what the server would refuse or nobody would see. */
export function sayable(kind: WidgetKind, { presentation, ...numbers }: Numbers): Numbers {
  const { group, series } = numbers;
  const scale = isScale(group);
  const refused: ReadonlySet<string> = new Set([
    ...(!group || scale ? ['sort', 'limit', 'other_bucket'] : []),
    ...(series ? ['limit', 'other_bucket'] : []),
    ...(presentation?.limit ? [] : ['other_bucket']),
    ...(scale ? [] : ['cumulative', 'moving_average_window']),
    ...(group ? [] : ['percent_of_total']),
    ...(kind.line ? [] : ['threshold']),
  ]);
  const kept = Object.entries(presentation ?? {}).filter(([key, value]) => !refused.has(key) && value !== undefined && value !== null && value !== false);
  return { ...numbers, ...(kept.length ? { presentation: Object.fromEntries(kept) } : {}) };
}

/** The fields groups are taken apart by, the group itself first; none when nothing follows it. */
export function levelsFrom(group: Group | undefined, levels: readonly Level[] | undefined): Level[] | undefined {
  if (!group || !levels?.length || group.bin_width) return undefined;
  const first: Level = { attribute: group.field, ...(group.bucket ? { grain: group.bucket } : {}) };
  const rest = levels.slice(1).filter(one => one.attribute !== first.attribute || one.grain !== first.grain);
  return rest.length ? [first, ...rest] : undefined;
}

/** What is still missing before a widget can show anything (a word under `dashboardDesigner.lacks`); null when nothing is. */
export function lacking({ kind, config, view, query }: WidgetProps): string | null {
  const is = kindOf(kind);
  if (!is) return 'kind';
  switch (is.shows) {
    case 'numbers': return lackingNumbers(is, config.data);
    case 'rows':
      if (!view && !query) return 'list';
      if (is.type === 'timeline') return config['label_field'] && config['start_field'] ? null : 'dates';
      return is.type === 'cohort' && !(config['cohort_key_field'] && config['period_field'] && config['value_field']) ? 'cohort' : null;
    case 'metrics': return is.type === 'scorecard' ? (config.metric_refs?.length ? null : 'metrics') : config.metric_ref ? null : 'metric';
    case 'text': return config.content || config.content_ar ? null : 'text';
    case 'rules': return Object.keys(config).length ? null : 'rules';
    case 'nothing': return null;
  }
}

function lackingNumbers(kind: WidgetKind, data: Numbers | undefined): string | null {
  if (!data?.source) return 'type';
  if (!data.measures.length || data.measures.some(({ aggregation, field }) => ofAField(aggregation) && !field)) return 'number';
  if (kind.by && !data.group) return { field: 'group', day: 'time', time: 'time', band: 'band' }[kind.by];
  return kind.split === 'must' && !data.series ? 'split' : null;
}
