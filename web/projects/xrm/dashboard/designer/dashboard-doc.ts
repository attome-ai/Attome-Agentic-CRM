import { newId } from '@attome/base';
import type { EntityRecord } from '@attome/xrm';
import type { QueryFilter } from '@attome/xrm/core/query/data';
import { variableNames, widgetConfig } from '@attome/xrm/dashboard';
import type { DashboardParameter, DashboardTree, DateBucket, MeasureFn } from '@attome/xrm/dashboard/data';

import { type GridShape, type Place, USUAL_GRID } from './layout';
import { type WidgetKind, kindOf, lacking } from './widget-kinds';

// ── What a widget says ───────────────────────────────────────────

/** One number: how it is worked out, and from which field. */
export interface Measure { aggregation: MeasureFn; field?: string; paired_field?: string; label?: string }

/** What the numbers are grouped by; a day by a stretch of time, an amount in bands. */
export interface Group { field: string; bucket?: DateBucket; bin_width?: number }

export type SortOrder = 'value_desc' | 'value_asc' | 'key_asc' | 'key_desc';

/** How the groups are laid out and what is worked out from them (`Presentation` on the server). */
export interface Look {
  sort?: SortOrder;
  limit?: number;
  other_bucket?: boolean;
  cumulative?: boolean;
  percent_of_total?: boolean;
  moving_average_window?: number;
  threshold?: number;
}

/** What a chart or a figure counts (`config.data`), without what narrows it. */
export interface Numbers {
  source: string;
  measures: Measure[];
  group?: Group;
  series?: string;
  filters?: QueryFilter[];
  presentation?: Look;
  cache?: { refresh?: 'on_change' | 'scheduled'; max_age_seconds: number };
}

/** One further field the groups can be taken apart by. */
export interface Level { attribute: string; grain?: DateBucket }

/** Where a click on a value leads (`DrillThrough` on the server). */
export interface Leads { target_kind: 'dashboard' | 'route'; target_dashboard_id?: string; target_page_id?: string; route?: string; param_map?: Record<string, string> }

/** A widget's settings as they are stored, without what narrows it. */
export interface Settings extends Record<string, unknown> {
  data?: Numbers;
  content?: string;
  content_ar?: string;
  metric_ref?: string;
  metric_refs?: string[];
  aggregate_only?: boolean;
  drill_levels?: Level[];
  drill_through?: Leads;
}

export type BindingOp = 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in' | 'range';

/**
 * What narrows a widget from outside: a filter of the dashboard, a click on
 * another widget, or who is looking. While it is designed a filter and a
 * widget go by their ids, so that both can be renamed; the names stand in
 * what is stored.
 */
export interface Binding { source: 'parameter' | 'variable' | 'builtin'; name: string; field: string; op: BindingOp }

// ── The dashboard while it is designed ───────────────────────────

export interface WidgetProps extends Record<string, unknown> {
  kind: string;
  name: string;
  name_ar: string;
  at: Place;
  config: Settings;
  bindings: Binding[];
  view: string | null;
  query: string | null;
  /** The name others know a click on it by, once there is one. */
  variable: string | null;
}

export interface BoardWidget extends Record<string, unknown> { id: string; type: 'widget'; props: WidgetProps }

export interface PageProps extends Record<string, unknown> {
  name: string;
  name_ar: string;
  is_visible: boolean;
  settings: Record<string, unknown>;
  grid: GridShape;
}

export interface BoardPage extends Record<string, unknown> { id: string; type: 'page'; props: PageProps; children: BoardWidget[] }

/** A filter people can set at the top of a page. */
export interface BoardFilter {
  id: string;
  name: string;
  name_ar: string;
  kind: DashboardParameter['parameter_type'];
  /** What it holds before anyone touches it, as it is stored. */
  start: string;
  /** The record type one of whose records it asks for. */
  of: string;
  /** The one page it is for; null for every page. */
  page: string | null;
}

export interface Board extends Record<string, unknown> {
  root: { id: string; type: 'dashboard'; children: BoardPage[] };
  filters: BoardFilter[];
}

export const newWidget = (kind: WidgetKind, props: Partial<WidgetProps> = {}): BoardWidget => ({
  id: newId(), type: 'widget',
  props: {
    kind: kind.type, name: '', name_ar: '', at: { col: 0, row: 0, w: kind.size[0], h: kind.size[1] },
    config: {}, bindings: [], view: null, query: null, variable: null, ...props,
  },
});

export const newPage = (name: Pick<PageProps, 'name' | 'name_ar'>): BoardPage => ({
  id: newId(), type: 'page', props: { ...name, is_visible: true, settings: {}, grid: USUAL_GRID }, children: [],
});

/** The filters there are; one that was made for a page goes with the page. */
export function allFilters(board: Board | null): BoardFilter[] {
  const pages = new Set(board?.root.children.map(({ id }) => id));
  return (board?.filters ?? []).filter(({ page }) => !page || pages.has(page));
}

/** The filters of one page: its own, and those of every page. */
export function filtersOf(board: Board | null, page: BoardPage | null): BoardFilter[] {
  return allFilters(board).filter(filter => !filter.page || filter.page === page?.id);
}

/** Widgets on one page can follow each other's clicks; who follows this one. */
export function followersOf(page: BoardPage, id: string): BoardWidget[] {
  return page.children.filter(widget => widget.props.bindings.some(binding => binding.source === 'variable' && binding.name === id));
}

/** A widget narrowed by something, through `field`; without a field no longer. */
export function narrowed(bindings: readonly Binding[], by: Pick<Binding, 'source' | 'name'>, to: Pick<Binding, 'field' | 'op'> | null): Binding[] {
  const others = bindings.filter(one => one.source !== by.source || one.name !== by.name);
  if (!to?.field) return others;
  const next: Binding = { source: by.source, name: by.name, field: to.field, op: to.op };
  const at = bindings.findIndex(one => one.source === by.source && one.name === by.name);
  return at < 0 ? [...others, next] : bindings.map((one, n) => (n === at ? next : one));
}

/** The same without some of its members. */
export function without<T extends object>(from: T, ...keys: (keyof T)[]): T {
  return Object.fromEntries(Object.entries(from).filter(([key]) => !keys.includes(key as keyof T))) as T;
}

// ── From what is stored ──────────────────────────────────────────

function parsed(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const whole = (value: unknown, usual: number): number => { const n = Number(value ?? usual); return Number.isFinite(n) ? Math.trunc(n) : usual; };

/** The section whose widgets a page shows. */
export function rootSection(tree: DashboardTree, page: string): EntityRecord | null {
  const sections = tree.sections.filter(section => section.data['page_id'] === page);
  return sections.find(section => !section.data['parent_section_id']) ?? sections.at(0) ?? null;
}

export function boardOf(tree: DashboardTree, parameters: readonly DashboardParameter[]): Board {
  return {
    root: { id: tree.dashboard.id, type: 'dashboard', children: tree.pages.map(page => pageOf(page, tree, parameters)) },
    filters: parameters.map(one => ({
      id: one.id, name: one.name, name_ar: one.name_ar ?? '', kind: one.parameter_type, start: one.default_value ?? '', of: one.lookup_entity ?? '', page: one.page_id,
    })),
  };
}

function pageOf(page: EntityRecord, tree: DashboardTree, parameters: readonly DashboardParameter[]): BoardPage {
  const section = rootSection(tree, page.id);
  const records = section ? tree.widgetsBySection.get(section.id) ?? [] : [];
  const grid = parsed(section?.data['grid_config']);
  // Who tells the others which value was clicked, by the name it goes by.
  const told = new Map(records.flatMap(record => variableNames(record.data['emits']).slice(0, 1).map(name => [name, record.id] as const)));
  const known = new Map(parameters.filter(one => !one.page_id || one.page_id === page.id).map(one => [one.name, one.id]));
  return {
    id: page.id, type: 'page',
    props: {
      name: text(page.data['name']), name_ar: text(page.data['name_ar']), is_visible: page.data['is_visible'] !== false, settings: parsed(page.data['settings']),
      grid: {
        columns: Math.max(1, whole(grid['columns'], USUAL_GRID.columns)), row_height: Math.max(20, whole(grid['row_height'], USUAL_GRID.row_height)),
        gap: Math.max(0, whole(grid['gap'], USUAL_GRID.gap)),
      },
    },
    children: records.map(record => widgetOf(record, { told, known })),
  };
}

function widgetOf({ id, data }: EntityRecord, { told, known }: { told: ReadonlyMap<string, string>; known: ReadonlyMap<string, string> }): BoardWidget {
  const { data: numbers, bindings, ...rest } = (widgetConfig(data['config']) ?? {}) as Record<string, unknown> & { data?: Numbers & { bindings?: Binding[] }; bindings?: Binding[] };
  const narrowing = [...(numbers?.bindings ?? []), ...(Array.isArray(bindings) ? bindings : [])];
  return {
    id, type: 'widget',
    props: {
      kind: text(data['widget_type']), name: text(data['name']), name_ar: text(data['name_ar']),
      at: { col: Math.max(0, whole(data['grid_col'], 0)), row: Math.max(0, whole(data['grid_row'], 0)), w: Math.max(1, whole(data['grid_col_span'], 1)), h: Math.max(1, whole(data['grid_row_span'], 1)) },
      config: { ...rest, ...(numbers ? { data: without(numbers, 'bindings') } : {}) },
      // One that names nothing that is there narrows nothing.
      bindings: narrowing.flatMap((one): Binding[] => {
        const name = one.source === 'builtin' ? one.name : (one.source === 'variable' ? told : known).get(one.name);
        return name ? [{ ...one, name }] : [];
      }),
      view: text(data['view_id']) || null, query: text(data['query_id']) || null,
      variable: variableNames(data['emits']).at(0) ?? null,
    },
  };
}

// ── To what is stored ────────────────────────────────────────────

/** The name others know a click on a widget by. */
const variableOf = ({ id, props }: BoardWidget): string => props.variable ?? `picked_${id.replace(/-/g, '').slice(-8)}`;

/** A widget's settings and what it hears and tells, by the names the filters go by; one without a name is left out. */
export function spoken(widget: BoardWidget, page: BoardPage, nameOf: (filter: string) => string | null): { config: Settings; emits: string[]; listens: string[] } {
  const tellers = new Map(page.children.map(one => [one.id, one]));
  const bindings = widget.props.bindings.flatMap((one): Binding[] => {
    if (one.source === 'builtin') return [one];
    const teller = tellers.get(one.name);
    const name = one.source === 'variable' ? (teller ? variableOf(teller) : null) : nameOf(one.name);
    return name ? [{ ...one, name }] : [];
  });
  const { data, ...rest } = widget.props.config;
  const own = bindings.length ? { bindings } : {};
  return {
    config: data ? { ...rest, data: { ...data, ...own } } : { ...rest, ...(kindOf(widget.props.kind)?.shows === 'numbers' ? {} : own) },
    emits: followersOf(page, widget.id).length ? [variableOf(widget)] : [],
    listens: [...new Set(bindings.filter(one => one.source === 'variable').map(one => one.name))],
  };
}

const list = (names: readonly string[]): string | null => (names.length ? JSON.stringify(names) : null);

/** The `dashboard_widget` record of a widget. */
export function widgetData(widget: BoardWidget, page: BoardPage, section: string, nameOf: (filter: string) => string | null): Record<string, unknown> {
  const { kind, name, name_ar, at, view, query } = widget.props;
  const { config, emits, listens } = spoken(widget, page, nameOf);
  return {
    section_id: section, widget_type: kind, name: name || null, name_ar: name_ar || null,
    grid_col: at.col, grid_row: at.row, grid_col_span: at.w, grid_row_span: at.h,
    config: Object.keys(config).length ? JSON.stringify(config) : null, view_id: view, query_id: query, emits: list(emits), listens: list(listens),
  };
}

/** The `dashboard_page` record of a page, but for its place among the others. */
export function pageData({ props }: BoardPage): Record<string, unknown> {
  return {
    name: props.name, name_ar: props.name_ar || null, is_visible: props.is_visible,
    settings: Object.keys(props.settings).length ? JSON.stringify(props.settings) : null,
  };
}

/** The `dashboard_parameter` record of a filter; `page` is the record of the page it is for. */
export function filterData(filter: BoardFilter, dashboard: string, page: string | null): Record<string, unknown> {
  return {
    dashboard_id: dashboard, page_id: page, name: filter.name, name_ar: filter.name_ar || null, parameter_type: filter.kind,
    default_value: filter.start || null, lookup_entity_logicalname: filter.kind === 'entity_lookup' ? filter.of || null : null,
  };
}

/** A number for each page that puts them in this order, changing as few of the stored ones as it takes. */
export function sequences(stored: readonly (number | null)[]): number[] {
  let last = 0;
  return stored.map(one => (last = one !== null && one > last ? one : last + 10));
}

/** A filter as the control for it takes it. */
export const asParameter = (filter: BoardFilter): DashboardParameter => ({
  id: filter.id, name: filter.name, name_ar: filter.name_ar || null, parameter_type: filter.kind, default_value: filter.start || null, lookup_entity: filter.of || null, page_id: filter.page,
});

/** A name nothing else goes by: "Period", then "Period 2". */
export function freeName(name: string, taken: readonly string[]): string {
  let free = name;
  for (let n = 2; taken.includes(free); n++) free = `${name} ${n}`;
  return free;
}

// ── What is left to look at ──────────────────────────────────────

/** What is missing in a dashboard, and where. An `error` is something the server would not store. */
export interface BoardFault { key: string; level: 'error' | 'warning'; page?: BoardPage; widget?: BoardWidget; filter?: BoardFilter }

export function faultsOf(board: Board): BoardFault[] {
  const filters = allFilters(board);
  const names = filters.map(({ name }) => name.trim());
  return [
    ...board.root.children.flatMap((page): BoardFault[] => [
      ...(page.props.name.trim() ? [] : [{ key: 'pageName', level: 'error', page } as const]),
      ...page.children.flatMap((widget): BoardFault[] => {
        const key = lacking(widget.props);
        return key ? [{ key, level: key === 'number' ? 'error' : 'warning', page, widget }] : [];
      }),
    ]),
    ...filters.flatMap((filter): BoardFault[] => {
      const name = filter.name.trim();
      if (!name) return [{ key: 'filterName', level: 'error', filter }];
      if (names.indexOf(name) !== names.lastIndexOf(name)) return [{ key: 'filterTwice', level: 'error', filter }];
      if (filter.kind === 'entity_lookup' && !filter.of) return [{ key: 'filterType', level: 'warning', filter }];
      const used = board.root.children.some(page => (!filter.page || filter.page === page.id)
        && page.children.some(({ props }) => props.bindings.some(one => one.source === 'parameter' && one.name === filter.id)));
      return used ? [] : [{ key: 'filterUnused', level: 'warning', filter }];
    }),
  ];
}
