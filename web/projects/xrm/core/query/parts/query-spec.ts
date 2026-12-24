import type { FieldSchema } from '@attome/xrm';
import { type DayClock, type ListCondition, isComplete, savedFiltersOf, viewConditions } from '@attome/xrm/core/entity/shared';

/**
 * A14-T3: a query as a page holds it, and the QuerySpec it makes
 * (`attome_records::query_spec`, run through `POST /api/v1/query/run`). Pure.
 */

/** How a group's figure is worked out. */
export const BUILDER_FUNCS = ['count', 'sum', 'avg', 'min', 'max', 'count_distinct'] as const;
export type BuilderFunc = (typeof BUILDER_FUNCS)[number];

/** What dates can be grouped by. */
export const DATE_BUCKETS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];

/** The comparisons that have words on the page; a condition that compares another way is kept as it came. */
const WORDED = new Set([
  'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'contains_any', 'contains_all', 'starts_with', 'ends_with', 'is_null', 'is_not_null',
  'under', 'above',
]);

export interface BuilderGroup {
  field: string;
  /** What a date is grouped by; empty for the value itself. */
  bucket: DateBucket | '';
}

export interface BuilderAggregate {
  func: BuilderFunc;
  /** Empty for the number of records. */
  field: string;
  /** What the figure is called in the answer, when it was saved with a name of its own. */
  alias?: string;
}

export interface BuilderState {
  entity: string;
  /** Columns: fields of the record type, or of a linked record by its path (`account_ref.industry`). */
  select: readonly string[];
  conditions: readonly ListCondition[];
  /** Conditions the page cannot show (with `or`, `not` or another comparison): kept as they came, and they hold too. */
  extraWhere: Record<string, unknown> | null;
  groups: readonly BuilderGroup[];
  aggregates: readonly BuilderAggregate[];
  sortField: string;
  sortDesc: boolean;
  pageSize: number;
}

export function emptyState(entity = ''): BuilderState {
  return {
    entity, select: [], conditions: [], extraWhere: null, groups: [], aggregates: [],
    sortField: '', sortDesc: false, pageSize: 50,
  };
}

/** What each figure is called in the answer: `sum_amount`, and `sum_amount_2` for a second one like it. */
export function aliasesOf(aggregates: readonly BuilderAggregate[]): string[] {
  const used = new Set(aggregates.flatMap(({ alias }) => alias ?? []));
  return aggregates.map(({ func, field, alias }) => {
    if (alias) return alias;
    const base = field ? `${func}_${field.replaceAll('.', '_')}` : func;
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    return name;
  });
}

/** The groups and figures that are filled in. */
export function totalsOf(state: BuilderState): { groups: readonly BuilderGroup[]; aggregates: readonly BuilderAggregate[] } {
  return { groups: state.groups.filter(group => group.field), aggregates: state.aggregates.filter(one => one.field || one.func === 'count') };
}

/** The QuerySpec the state describes; what is not filled in yet is left out. */
export function buildSpec(state: BuilderState, fieldOf: (name: string) => FieldSchema | undefined, clock: DayClock): Record<string, unknown> {
  const spec: Record<string, unknown> = { entity: state.entity };
  const parts: Record<string, unknown>[] = state.conditions.filter(isComplete)
    .flatMap(condition => savedFiltersOf(condition, fieldOf(condition.field), clock))
    .map(({ field, op, value }) => ({ kind: 'compare', field, op, ...(value === undefined ? {} : { value }) }));
  if (state.extraWhere) parts.push(state.extraWhere);
  if (parts.length) spec['where'] = parts.length === 1 ? parts[0] : { kind: 'and', all: parts };
  const { groups, aggregates } = totalsOf(state);
  if (groups.length || aggregates.length) {
    const aliases = aliasesOf(aggregates);
    spec['group_by'] = groups.map(({ field, bucket }) => (bucket ? { field, bucket } : { field }));
    spec['aggregates'] = aggregates.map(({ func, field }, i) => ({ func, ...(field ? { field } : {}), alias: aliases[i] }));
  } else {
    if (state.select.length) spec['select'] = [...state.select];
    spec['page_size'] = state.pageSize;
  }
  if (state.sortField) spec['sort'] = [{ field: state.sortField, desc: state.sortDesc }];
  return spec;
}

/** A condition tree as rows of the page, with the rest that has no words there. */
function readWhere(where: unknown): Pick<BuilderState, 'conditions' | 'extraWhere'> {
  const tree = where as Record<string, unknown> | null | undefined;
  if (!tree) return { conditions: [], extraWhere: null };
  const nodes = tree['kind'] === 'and' && Array.isArray(tree['all']) ? (tree['all'] as Record<string, unknown>[]) : [tree];
  const worded = nodes.filter(({ kind, field, op }) => kind === 'compare' && typeof field === 'string' && WORDED.has(String(op)));
  const rest = nodes.filter(node => !worded.includes(node));
  const filters = worded.map(({ field, op, value }) => ({ field, op, value: Array.isArray(value) ? value.map(String) : value }));
  return {
    conditions: viewConditions({ filters }),
    extraWhere: rest.length > 1 ? { kind: 'and', all: rest } : rest[0] ?? null,
  };
}

/** The state a sentence was read as (`{entity, where}` from `search.parse_filter`). */
export function stateFromFilter(filter: { entity: string; where?: unknown }): BuilderState {
  return { ...emptyState(filter.entity), ...readWhere(filter.where) };
}

/** The parts of a QuerySpec this page has a place for. */
const SHOWN = new Set(['entity', 'select', 'where', 'sort', 'page_size', 'group_by', 'aggregates']);

/** A saved QuerySpec as the page shows it; null for one that says more than the page has a place for. */
export function stateFromSpec(spec: Record<string, unknown>): BuilderState | null {
  const filled = Object.entries(spec).filter(([, value]) => value !== null && value !== false && !(typeof value === 'object' && !Object.keys(value ?? {}).length));
  const aggregates = (spec['aggregates'] ?? []) as (BuilderAggregate & { filter?: unknown; since?: unknown })[];
  const sort = (spec['sort'] ?? []) as { field: string; desc?: boolean }[];
  if (filled.some(([key]) => !SHOWN.has(key)) || sort.length > 1 || aggregates.some(one => one.filter || one.since)) return null;
  return {
    ...emptyState(String(spec['entity'] ?? '')),
    ...readWhere(spec['where']),
    select: (spec['select'] ?? []) as string[],
    groups: ((spec['group_by'] ?? []) as { field: string; bucket?: DateBucket | null }[]).map(({ field, bucket }) => ({ field, bucket: bucket ?? '' })),
    aggregates: aggregates.map(({ func, field, alias }) => ({ func, field: field ?? '', alias })),
    sortField: sort[0]?.field ?? '',
    sortDesc: !!sort[0]?.desc,
    pageSize: Number(spec['page_size']) || 50,
  };
}
