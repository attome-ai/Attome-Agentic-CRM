import { describe, expect, it } from 'vitest';

import { START, changeRows, lineagePicture, lineageRows, lineageWires, readKey, thingOf } from './lineage-rows';
import type { LineageGraph, LineageNode, NodeName } from './lineage.service';

const name = (node: NodeName) => node.label;
const contact = { kind: 'entity', ref: 'contact', name: 'Contact' };
const sales = { kind: 'dashboard', ref: 'b-1', name: 'Sales' };
const node = (key: string, label: string, depth: number, more: Partial<LineageNode> = {}): LineageNode => ({ key, label, depth, part_of: null, personal: false, ...more });
const uses = (from: string, to: string, edge_kind: 'reads' | 'writes' = 'reads') => ({ from, to, edge_kind });

/** Who uses contact: a view by two fields, a form as a whole, two widgets of one dashboard through the view. */
const DOWN: LineageGraph = {
  nodes: [
    node('entity:contact', 'Contact', 0), node('entity:contact.email', 'Email', 0, { part_of: contact }), node('entity:contact.phone', 'Phone', 0, { part_of: contact }),
    node('view:v-1', 'Active contacts', 1, { part_of: contact, personal: true }), node('form:f-1', 'Main', 1, { part_of: contact }),
    node('dashboard:w-1', 'New this week', 2, { part_of: sales }), node('dashboard:w-2', 'By city', 2, { part_of: sales }),
  ],
  edges: [
    uses('view:v-1', 'entity:contact.email'), uses('view:v-1', 'entity:contact.phone'), uses('form:f-1', 'entity:contact'), uses('form:f-1', 'entity:contact', 'writes'),
    uses('dashboard:w-1', 'view:v-1'), uses('dashboard:w-2', 'view:v-1'),
  ],
  hidden: 0, truncated: false,
};
/** What a widget is made from: a query, which reads two record types. */
const UP: LineageGraph = {
  nodes: [
    node('dashboard:w-1', 'New this week', 0, { part_of: sales }), node('query:q-1', 'Contacts by week', 1),
    node('entity:contact.email', 'Email', 2, { part_of: contact, personal: true }), node('entity:contact.phone', 'Phone', 2, { part_of: contact }), node('entity:account', 'Account', 2),
  ],
  edges: [uses('dashboard:w-1', 'query:q-1'), uses('query:q-1', 'entity:contact.email'), uses('query:q-1', 'entity:contact.phone'), uses('query:q-1', 'entity:account')],
  hidden: 0, truncated: false,
};

describe('lineage rows (L5-T7)', () => {
  it('reads what a key names', () => {
    expect(readKey('entity:contact.email')).toEqual({ kind: 'entity', id: 'contact', field: 'email' });
    expect(readKey('entity:contact')).toEqual({ kind: 'entity', id: 'contact', field: null });
    expect(readKey('metric:0192f0a0')).toEqual({ kind: 'metric', id: '0192f0a0', field: null });
    expect(thingOf(node('dashboard:w-1', 'By city', 1, { part_of: sales }))).toEqual({ key: 'dashboard:b-1', kind: 'dashboard', id: 'b-1', label: 'Sales', part_of: null });
  });

  it('lists each thing that uses it once, the nearest first, with the fields and what lies between', () => {
    const rows = lineageRows(DOWN, name);
    expect(rows.map(row => [row.key, row.depth])).toEqual([['view:v-1', 1], ['form:f-1', 1], ['dashboard:b-1', 2]]);
    const [view, form, dashboard] = rows;
    expect(view).toMatchObject({ fields: ['Email', 'Phone'], whole: false, uses: ['reads'], through: [], personal: true });
    expect(form).toMatchObject({ fields: [], whole: true, uses: ['reads', 'writes'] });
    expect(dashboard).toMatchObject({ label: 'Sales', widgets: ['New this week', 'By city'], fields: [], through: ['Active contacts'] });
  });

  it('puts the fields something comes from under their record type', () => {
    const rows = lineageRows(UP, name);
    expect(rows.map(row => row.key)).toEqual(['query:q-1', 'entity:account', 'entity:contact']);
    expect(rows[1]).toMatchObject({ fields: [], whole: true, through: ['Contacts by week'] });
    expect(rows[2]).toMatchObject({ label: 'Contact', fields: ['Email', 'Phone'], whole: false, personal: true });
  });

  it('joins the same things in the picture, from what is used to what uses it', () => {
    expect(lineageWires(DOWN)).toEqual([{ source: START, target: 'view:v-1' }, { source: START, target: 'form:f-1' }, { source: 'view:v-1', target: 'dashboard:b-1' }]);
    const x = (graph: LineageGraph, direction: 'down' | 'up') => {
      const { cards, lines } = lineagePicture(lineageRows(graph, name), lineageWires(graph), direction);
      expect(lines).toHaveLength(3);
      return Object.fromEntries(cards.map(card => [card.key, card.x]));
    };
    const down = x(DOWN, 'down');
    expect(down[START]).toBeLessThan(down['view:v-1']);
    expect(down['view:v-1']).toBeLessThan(down['dashboard:b-1']);
    // Where something comes from stands before it.
    const up = x(UP, 'up');
    expect(up['entity:contact']).toBeLessThan(up['query:q-1']);
    expect(up['query:q-1']).toBeLessThan(up[START]);
  });

  it('draws only the nearest of very many, and keeps them all inside', () => {
    const many: LineageGraph = { ...DOWN, nodes: [node('entity:contact', 'Contact', 0), ...Array.from({ length: 90 }, (_, i) => node(`view:v-${i}`, `View ${i}`, 1))], edges: Array.from({ length: 90 }, (_, i) => uses(`view:v-${i}`, 'entity:contact')) };
    const picture = lineagePicture(lineageRows(many, name), lineageWires(many), 'down');
    expect(picture.cards).toHaveLength(61);
    expect(picture.lines).toHaveLength(60);
    expect(Math.min(...picture.cards.map(card => card.y))).toBe(0);
    expect(Math.max(...picture.cards.map(card => card.y + 52))).toBe(picture.height);
  });

  it('puts what one definition changed at one moment in one line', () => {
    const at = '2026-12-20T08:00:00Z';
    const change = (from: string, to: string, added: boolean, when = at) => ({ ...uses(from, to), added, at: when });
    const rows = changeRows({
      truncated: false, nodes: DOWN.nodes,
      changes: [
        change('view:v-1', 'entity:contact.email', true), change('view:v-1', 'entity:contact.phone', true), change('view:v-1', 'entity:contact.city', false),
        change('dashboard:w-1', 'view:v-1', true, '2026-12-19T08:00:00Z'), change('dashboard:w-2', 'view:v-1', true, '2026-12-19T08:00:00Z'),
      ],
    }, name);
    expect(rows.map(row => [row.who.label, row.added, row.what.label, row.fields, row.widgets])).toEqual([
      ['Active contacts', true, 'Contact', ['Email', 'Phone'], []],
      ['Active contacts', false, '', [''], []],
      ['Sales', true, 'Active contacts', [], ['New this week', 'By city']],
    ]);
  });
});
