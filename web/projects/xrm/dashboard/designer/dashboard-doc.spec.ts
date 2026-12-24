import type { DashboardParameter, DashboardTree } from '@attome/xrm/dashboard/data';
import { describe, expect, it } from 'vitest';

import { type Board, allFilters, boardOf, faultsOf, filterData, filtersOf, followersOf, freeName, narrowed, pageData, sequences, spoken, widgetData } from './dashboard-doc';
import { filterNames } from './dashboard-store';

const rec = (id: string, data: Record<string, unknown>) => ({ id, entity_id: '', data, row_version: 1, created_at: '', updated_at: '' });
const filter = (id: string, name: string, more: Partial<DashboardParameter> = {}): DashboardParameter =>
  ({ id, name, name_ar: null, page_id: null, parameter_type: 'date_range', default_value: null, lookup_entity: null, ...more });

const STAGES = { data: { source: 'deal', measures: [{ aggregation: 'count' }], group: { field: 'stage' }, bindings: [{ source: 'parameter', name: 'Period', field: 'closed_on', op: 'range' }] } };
const OWNERS = {
  data: {
    source: 'deal', measures: [{ aggregation: 'sum', field: 'worth' }], group: { field: 'owner_ref' },
    bindings: [{ source: 'variable', name: 'stage_clicked', field: 'stage', op: 'eq' }, { source: 'builtin', name: '@current_user', field: 'owner_ref', op: 'eq' }],
  },
};
const LIST = { bindings: [{ source: 'parameter', name: 'Gone', field: 'x', op: 'eq' }, { source: 'parameter', name: 'Period', field: 'due_on', op: 'range' }] };

const TREE = {
  dashboard: rec('d1', { name: 'Sales' }),
  pages: [rec('p1', { name: 'Overview', name_ar: 'نظرة عامة', settings: '{"timezone":"Asia/Riyadh"}' }), rec('p2', { name: 'Old', is_visible: false })],
  sections: [rec('s1', { page_id: 'p1', grid_config: '{"columns":6,"row_height":80,"gap":8}' }), rec('s2', { page_id: 'p1', parent_section_id: 's1' })],
  widgetsBySection: new Map([
    ['s1', [
      rec('w1', { widget_type: 'bar_chart', name: 'By stage', grid_col: 0, grid_row: 0, grid_col_span: 3, grid_row_span: 2, config: JSON.stringify(STAGES), emits: '["stage_clicked"]' }),
      rec('w2', { widget_type: 'donut_chart', name: 'By owner', grid_col: 3, grid_row: 0, grid_col_span: 3, grid_row_span: 2, config: JSON.stringify(OWNERS), listens: '["stage_clicked"]' }),
      rec('w3', { widget_type: 'table', name: 'Due', grid_col: 0, grid_row: 2, grid_col_span: 6, grid_row_span: 2, view_id: 'v1', config: JSON.stringify(LIST) }),
    ]],
    ['s2', [rec('w4', { widget_type: 'metric' })]],
  ]),
} as unknown as DashboardTree;
const FILTERS = [filter('f1', 'Period', { name_ar: 'الفترة', default_value: '{"start":"2026-01-01","end":"2026-01-31"}' }), filter('f2', 'Region', { page_id: 'p2', parameter_type: 'text' })];

describe('a dashboard as it is designed, and as it is stored', () => {
  const board = (): Board => boardOf(TREE, FILTERS);

  it('reads its pages, the grid of each, its widgets and its filters', () => {
    const [first, second] = board().root.children;
    expect(first.props).toEqual({ name: 'Overview', name_ar: 'نظرة عامة', is_visible: true, settings: { timezone: 'Asia/Riyadh' }, grid: { columns: 6, row_height: 80, gap: 8 } });
    // The widgets of a section inside another were never shown.
    expect(first.children.map(({ id }) => id)).toEqual(['w1', 'w2', 'w3']);
    expect(first.children[0].props.at).toEqual({ col: 0, row: 0, w: 3, h: 2 });
    expect(second.props.is_visible).toBe(false);
    expect(board().filters[0]).toEqual({ id: 'f1', name: 'Period', name_ar: 'الفترة', kind: 'date_range', start: '{"start":"2026-01-01","end":"2026-01-31"}', of: '', page: null });
  });

  it('keeps what narrows a widget by id, so a filter and a widget can be renamed', () => {
    const [first] = board().root.children;
    const [stages, owners, list] = first.children;
    expect(stages.props.bindings).toEqual([{ source: 'parameter', name: 'f1', field: 'closed_on', op: 'range' }]);
    expect(owners.props.bindings).toEqual([{ source: 'variable', name: 'w1', field: 'stage', op: 'eq' }, { source: 'builtin', name: '@current_user', field: 'owner_ref', op: 'eq' }]);
    // A filter that is not there narrows nothing.
    expect(list.props.bindings).toEqual([{ source: 'parameter', name: 'f1', field: 'due_on', op: 'range' }]);
    expect(followersOf(first, 'w1').map(({ id }) => id)).toEqual(['w2']);

    const renamed = board();
    renamed.filters[0].name = 'Closed in';
    const page = renamed.root.children[0];
    expect(spoken(page.children[0], page, filterNames(renamed, page))).toMatchObject({
      config: { data: { bindings: [{ source: 'parameter', name: 'Closed in', field: 'closed_on', op: 'range' }] } }, emits: ['stage_clicked'], listens: [],
    });
  });

  it('writes back just what it read', () => {
    const now = board();
    const [page, hidden] = now.root.children;
    const [stages, owners, list] = page.children.map(widget => widgetData(widget, page, 's1', filterNames(now, page)));
    expect(stages).toMatchObject({ section_id: 's1', widget_type: 'bar_chart', name: 'By stage', grid_col: 0, grid_col_span: 3, emits: '["stage_clicked"]', listens: null, view_id: null });
    expect(JSON.parse(String(stages['config']))).toEqual(STAGES);
    expect(owners).toMatchObject({ emits: null, listens: '["stage_clicked"]' });
    expect(JSON.parse(String(owners['config']))).toEqual(OWNERS);
    expect(list).toMatchObject({ view_id: 'v1' });
    expect(JSON.parse(String(list['config']))).toEqual({ bindings: [LIST.bindings[1]] });
    expect(pageData(hidden)).toEqual({ name: 'Old', name_ar: null, is_visible: false, settings: null });
    expect(filterData(now.filters[1], 'd1', 'p2')).toEqual({ dashboard_id: 'd1', page_id: 'p2', name: 'Region', name_ar: null, parameter_type: 'text', default_value: null, lookup_entity_logicalname: null });
  });

  it('gives a widget somebody follows a name of its own once it needs one', () => {
    const now = board();
    const page = now.root.children[0];
    page.children[0].props.variable = null;
    const told = spoken(page.children[0], page, filterNames(now, page)).emits;
    expect(told).toEqual([expect.stringMatching(/^picked_/)]);
    expect(spoken(page.children[1], page, filterNames(now, page)).listens).toEqual(told);
  });

  it('knows a filter only on the pages it is for', () => {
    const now = board();
    const [first, second] = now.root.children;
    expect(filtersOf(now, first).map(({ id }) => id)).toEqual(['f1']);
    expect(filtersOf(now, second).map(({ id }) => id)).toEqual(['f1', 'f2']);
    // The filter of a page that was taken out goes with it.
    now.root.children.splice(1, 1);
    expect(allFilters(now).map(({ id }) => id)).toEqual(['f1']);
    // And a widget cannot be narrowed by the filter of another page.
    first.children[0].props.bindings = [{ source: 'parameter', name: 'f2', field: 'region', op: 'eq' }];
    expect(spoken(first.children[0], first, filterNames(board(), first)).config.data).not.toHaveProperty('bindings');
  });

  it('ties a widget to something once, and unties it', () => {
    const by = { source: 'parameter', name: 'f1' } as const;
    const once = narrowed([], by, { field: 'closed_on', op: 'range' });
    expect(narrowed(once, by, { field: 'created_at', op: 'range' })).toEqual([{ ...by, field: 'created_at', op: 'range' }]);
    expect(narrowed(once, by, null)).toEqual([]);
  });

  it('keeps the numbers of its pages while they are in order', () => {
    expect(sequences([10, 20, 30])).toEqual([10, 20, 30]);
    expect(sequences([20, 10, null])).toEqual([20, 30, 40]);
    expect(sequences([null, 5, 40])).toEqual([10, 20, 40]);
  });

  it('finds a name nothing else has', () => {
    expect(freeName('Period', [])).toBe('Period');
    expect(freeName('Period', ['Period', 'Period 2'])).toBe('Period 3');
  });

  it('says what is missing, and where', () => {
    const now = board();
    expect(faultsOf(now).map(({ key, level }) => [key, level])).toEqual([['filterUnused', 'warning']]);
    now.root.children[1].props.name = ' ';
    now.root.children[0].children[2].props.view = null;
    now.root.children[0].children[0].props.config.data!.measures = [{ aggregation: 'sum' }];
    now.filters[1].name = 'Period';
    now.filters.push({ id: 'f3', name: 'Customer', name_ar: '', kind: 'entity_lookup', start: '', of: '', page: null });
    expect(faultsOf(now).map(({ key, level, widget, filter: about }) => [key, level, widget?.id ?? about?.id])).toEqual([
      ['number', 'error', 'w1'], ['list', 'warning', 'w3'], ['pageName', 'error', undefined], ['filterTwice', 'error', 'f1'], ['filterTwice', 'error', 'f2'], ['filterType', 'warning', 'f3'],
    ]);
  });
});
