import { signal } from '@angular/core';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import type { LineRules } from '@attome/xrm/core/entity/data';
import { describe, expect, it } from 'vitest';

import { testChoice, testField, testLink } from '../../../testing/list';
import { columnsOf, dayIn } from './line-columns';

const RULES: LineRules = {
  closed: signal(null), item: { record: 'product_ref', words: 'description' }, columns: { price: { label: 'price', money: true } },
  workedOut: ['total'], workOut: () => ({}), totals: () => [],
};
const schema = (...fields: FieldSchema[]) => ({ fields } as unknown as EntitySchema);
const list = (...fields: string[]) => ({ entity: 'line', via: 'doc_ref', fields });
const say = (key: string) => `the ${key}`;

describe('the columns of a table of lines', () => {
  const all = schema(
    testLink('doc_ref', 'doc'), testLink('product_ref', 'product'), testField('description'), testField('quantity', 'number', { is_required: true }),
    testField('price', 'number'), testField('total', 'currency'), testChoice('kind', ['a']), testChoice('tags', ['a'], true),
    testField('due', 'date'), testField('done', 'bool'), testField('notes', 'rich_text'), testField('locked', 'text', { is_read_only: true }),
  );

  it('stands in the order of its list, without the link back and without what the reader does not have', () => {
    expect(columnsOf(list('doc_ref', 'price', 'gone', 'quantity'), all, null, say).map(column => column.name)).toEqual(['price', 'quantity']);
  });

  it('puts a product and a description in one column', () => {
    const [column, ...rest] = columnsOf(list('product_ref', 'description'), all, RULES, say);
    expect(column).toMatchObject({ name: 'product_ref', words: 'description', target: 'product', box: 'item' });
    expect(rest).toEqual([]);
    // Without its description it is an ordinary link.
    expect(columnsOf(list('product_ref'), all, RULES, say)[0]).toMatchObject({ words: null, box: 'record' });
  });

  it('gives every value the box it is typed in', () => {
    const boxes = columnsOf(list('quantity', 'price', 'total', 'kind', 'tags', 'due', 'done', 'description', 'notes', 'locked'), all, { ...RULES, item: undefined }, say);
    expect(Object.fromEntries(boxes.map(column => [column.name, column.box]))).toEqual({
      quantity: 'number', price: 'number', total: 'none', kind: 'choice', tags: 'none', due: 'day', done: 'yes', description: 'text', notes: 'none', locked: 'none',
    });
    expect(boxes.find(column => column.name === 'price')).toMatchObject({ label: 'the price', money: true, numeric: true });
    expect(boxes.find(column => column.name === 'quantity')).toMatchObject({ label: 'quantity', money: false, required: true });
  });

  it('reads a day from a day and from a moment', () => {
    expect([dayIn('2026-12-28'), dayIn('2026-12-28T00:00:00Z'), dayIn(null)]).toEqual(['2026-12-28', '2026-12-28', '']);
  });
});
