import type { EntityRecord } from '@attome/xrm';
import type { DashboardParameter } from '@attome/xrm/dashboard/data';
import { widgetConfig } from '../dashboard-widget-view/widget-config';

/**
 * What the filters of a dashboard hold: one text for each, by the filter's
 * name, the way an address carries it. Days are "2026-03-01..2026-03-31".
 */
export type FilterValues = Readonly<Record<string, string>>;

export interface Days { from: string; to: string }

/** What an address says about the page itself; no filter can go by these names there. */
const OWN: ReadonlySet<string> = new Set(['id', 'page', 'draft']);

export function daysOf(value: string | undefined): Days {
  const [from = '', to = ''] = (value ?? '').split('..');
  return { from, to };
}

/** Both days as one text; the one that was not just `chosen` moves when they would cross. */
export function daysText({ from, to }: Days, chosen: keyof Days = 'to'): string {
  if (!from && !to) return '';
  if (from && to && from > to) return chosen === 'from' ? `${from}..${from}` : `${to}..${to}`;
  return `${from}..${to}`;
}

/** Only one day of a filter for days is known, so there is nothing to ask yet. */
export function isHalf({ parameter_type }: Pick<DashboardParameter, 'parameter_type'>, value: string | undefined): boolean {
  const { from, to } = daysOf(value);
  return parameter_type === 'date_range' && !from !== !to;
}

/** What a filter holds before anyone touches it. */
export function startingValue({ parameter_type, default_value }: Pick<DashboardParameter, 'parameter_type' | 'default_value'>): string {
  if (!default_value || parameter_type !== 'date_range') return default_value ?? '';
  try {
    const { start, end } = JSON.parse(default_value) as { start?: string; end?: string };
    return start && end ? `${start}..${end}` : '';
  } catch {
    return '';
  }
}

/** What every filter holds, given what an address says about them. */
export function valuesAt(parameters: readonly DashboardParameter[], address: { get(name: string): string | null } | null): FilterValues {
  return Object.fromEntries(parameters.map(one => [one.name, (OWN.has(one.name) ? null : address?.get(one.name)) ?? startingValue(one)]));
}

/** The filters for an address; null for one that holds what it starts with. */
export function addressOf(parameters: readonly DashboardParameter[], values: FilterValues): Record<string, string | null> {
  return Object.fromEntries(parameters.filter(({ name }) => !OWN.has(name)).map(one => [one.name, values[one.name] === startingValue(one) ? null : values[one.name] ?? '']));
}

/**
 * The filters for the server. An empty one is left out, unless it starts with
 * something: then the server has to hear that it was emptied.
 */
export function parametersOf(parameters: readonly DashboardParameter[], values: FilterValues): Record<string, unknown> {
  return Object.fromEntries(parameters.flatMap((one): [string, unknown][] => {
    const value = values[one.name] ?? '';
    if (!value) return one.default_value ? [[one.name, '']] : [];
    if (one.parameter_type !== 'date_range') return [[one.name, value]];
    const { from: start, to: end } = daysOf(value);
    return start && end ? [[one.name, { start, end }]] : [];
  }));
}

/** The field a filter narrows. */
export interface NarrowedField { entity: string; field: string }

/** The first field one of the widgets ties a filter to: the words for its choices come from there. */
export function narrowedField(name: string, widgets: readonly EntityRecord[]): NarrowedField | null {
  for (const widget of widgets) {
    const data = widgetConfig(widget.data['config'])?.data;
    const field = data?.bindings?.find(one => one.source === 'parameter' && one.name === name)?.field;
    if (data?.source && field) return { entity: data.source, field };
  }
  return null;
}
