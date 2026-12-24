import type { EntityRecord } from '@attome/xrm';
import { describe, expect, it } from 'vitest';

import { testField, testListColumn } from '../../testing/list';
import type { PageNode } from './page-model';
import { chartOf, factFields, shownColumns, storyDate, storyOf } from './page-parts';

const part = (more: Partial<PageNode> = {}): PageNode => ({ id: 'n', type: 'list', ...more });
const record = (data: Record<string, unknown>): EntityRecord =>
  ({ id: String(data['id'] ?? 'r'), entity_id: '', data, created_at: '', updated_at: '', row_version: 1 });
const names = (columns: readonly { name: string }[]) => columns.map(column => column.name);

describe('the columns of a list', () => {
  const all = ['id', 'name', 'status', 'account_ref', 'a', 'b', 'c', 'd', 'e'].map(name => testListColumn(name));

  it('are the chosen ones in their order, or the first six a person reads', () => {
    expect(names(shownColumns(all, part({ props: { fields: ['b', 'gone', 'name'] } })))).toEqual(['b', 'name']);
    expect(names(shownColumns(all, part()))).toEqual(['name', 'status', 'account_ref', 'a', 'b', 'c']);
  });

  it('leave out what is the same on every row', () => {
    const binding = { entity: 'deal', related_by: 'account_ref', where: [{ field: 'status', op: 'eq', value: 'open' }, { field: 'a', op: 'gt', value: 5 }] };
    expect(names(shownColumns(all, part({ binding })))).toEqual(['name', 'a', 'b', 'c', 'd', 'e']);
  });
});

describe('a chart of rows', () => {
  const words = {
    text: (each: EntityRecord, column: { name: string }) => String(each.data[column.name] ?? ''),
    time: (value: unknown) => (/^\d{4}-\d{2}$/.test(String(value)) ? { label: `month ${String(value)}`, short: String(value).slice(5) } : null),
    color: (at: number) => `c${at}`,
  };
  const month = testListColumn('month');
  const won = testListColumn('won', 'number');
  const lost = testListColumn('lost', 'number');
  const rows = [record({ month: '2026-11', won: 4, lost: 1 }), record({ month: '2026-12', won: '7', lost: null })];

  it('has one group per row, called by its first words and as large as its first figure', () => {
    const drawn = chartOf(rows, [month, won, lost], part({ type: 'chart' }), words)!;
    expect(drawn.kind).toBe('bar');
    expect(drawn.categories).toEqual([
      { trackKey: '0', label: 'month 2026-11', short: '11', scale: true }, { trackKey: '1', label: 'month 2026-12', short: '12', scale: true }]);
    expect(drawn.series.map(line => [line.name, line.color, line.points.map(point => point?.value)])).toEqual([['', 'c0', [4, 7]]]);
  });

  it('draws a line of its own for each chosen figure, and knows percentages', () => {
    const drawn = chartOf(rows, [month, won, lost], part({ type: 'chart', props: { chart: 'line', fields: ['month', 'won', 'lost'] } }), words)!;
    expect(drawn.series.map(line => line.name)).toEqual(['won', 'lost']);
    expect(drawn.percent).toBe(false);
    expect(chartOf(rows, [month, testListColumn('win_percent', 'number')], part({ type: 'chart' }), words)?.percent).toBe(true);
  });

  it('is none without a figure to draw', () => {
    expect(chartOf(rows, [month], part({ type: 'chart' }), words)).toBeNull();
  });
});

describe('a timeline', () => {
  const schema = {
    id: 'e', name: 'Message', plural_name: 'Messages', relationships: [], primary_name_attribute: 'subject',
    fields: [testField('subject'), testField('body', 'rich_text'), testField('status', 'choice'), testField('sent_on', 'date')],
  };
  const columns = [
    testListColumn('body'), testListColumn('subject'), testListColumn('status', 'choice', { face: 'state' }),
    testListColumn('author_ref', 'lookup', { face: 'person' }), testListColumn('due_on', 'date'), testListColumn('sent_on', 'date'),
  ];

  it('says what happened, how it stands, who did it and in which words', () => {
    const story = storyOf(columns, schema);
    expect([story.title?.name, story.state?.name, story.who?.name, story.text]).toEqual(['subject', 'status', 'author_ref', 'body']);
  });

  it('goes by the date a thing happened, not by the day it is due', () => {
    expect(storyDate(columns, part({ type: 'timeline' }))).toBe('sent_on');
    expect(storyDate(columns, part({ type: 'timeline', props: { date: 'due_on' } }))).toBe('due_on');
    expect(storyDate([], part({ type: 'timeline' }))).toBe('created_at');
  });

  it('shows the short fields of a record unless some were chosen', () => {
    expect(names(factFields(schema, undefined))).toEqual(['subject', 'status', 'sent_on']);
    expect(names(factFields(schema, ['body', 'gone']))).toEqual(['body']);
    expect(factFields(null, undefined)).toEqual([]);
  });
});
