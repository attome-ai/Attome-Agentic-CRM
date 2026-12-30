import type { GraphDoc, GraphDocNode } from '@attome/xrm/canvas';
import { describe, expect, it } from 'vitest';

import { placedGraph, settingCommands, sourcesFor, stepOrder } from './flow-graph';
import { NODE_TYPES } from './flow-steps';

const KINDS = NODE_TYPES.map(kind => ({ ...kind, label: kind.type }));
const step = (id: string, type = 'wait', ports?: { x: number; y: number }) => ({ id, type, ...(ports ? { ports } : {}) }) as GraphDocNode;
const line = (from_node: string, to_node: string, from_port = 'out', to_port = 'in') => ({ from_node, from_port, to_node, to_port });

describe('a stored flow', () => {
  it('is drawn with a place for every step, those without one below the others and after what leads to them', () => {
    const { nodes, notes } = placedGraph({ nodes: [step('a', 'trigger'), step('c'), step('b'), step('d', 'wait', { x: 7, y: 300 })], edges: [line('a', 'b'), line('b', 'c'), line('a', 'c')], notes: [{ id: 'n' }] });
    expect(nodes.map(({ id, ports: { x, y }, config }) => [id, x, y, config])).toEqual([['a', 40, 500, {}], ['c', 600, 500, {}], ['b', 320, 500, {}], ['d', 7, 300, {}]]);
    expect(notes).toEqual([{ id: 'n' }]);
  });

  it('is empty when there is none, and drawn also when it runs in a circle', () => {
    expect([null, 'x', { nodes: 1, edges: null }].map(placedGraph)).toEqual([1, 2, 3].map(() => ({ nodes: [], edges: [] })));
    expect(placedGraph({ nodes: [step('a'), step('b')], edges: [line('a', 'b'), line('b', 'a')] }).nodes).toHaveLength(2);
  });
});

describe('the steps of a flow', () => {
  const order = (doc: GraphDoc) => stepOrder(doc).map(one => one.id);

  it('come in the order they run, and one on a loop is not lost', () => {
    expect(order({ nodes: [step('later'), step('t', 'trigger'), step('first')], edges: [line('t', 'first'), line('first', 'later')] })).toEqual(['t', 'first', 'later']);
    expect(order({ nodes: [step('t', 'trigger'), step('a'), step('b')], edges: [line('t', 'a'), line('a', 'b'), line('b', 'a')] })).toEqual(['t', 'a', 'b']);
  });

  it('that can lead to a way in are those that fit and run before it', () => {
    const doc = placedGraph({ nodes: [step('change', 'update_record'), step('t', 'trigger'), step('add', 'create_record'), step('after', 'wait')], edges: [line('t', 'add', 'out', 'data'), line('change', 'after', 'record')] });
    expect(sourcesFor(doc, KINDS, { node: 'change', port: 'record_id' })).toEqual([{ node: 't', port: 'out' }, { node: 'add', port: 'record' }]);
  });
});

describe('changed settings', () => {
  it('are only the edits that are needed', () => {
    const same = { a: 1 };
    expect(settingCommands('/nodes/0/config', { keep: same, gone: 1, 'a/b': 1 }, { keep: same, 'a/b': 2, fresh: true })).toEqual([
      { op: 'remove', path: '/nodes/0/config/gone' }, { op: 'set', path: '/nodes/0/config/a~1b', value: 2 }, { op: 'set', path: '/nodes/0/config/fresh', value: true },
    ]);
    expect(settingCommands('/nodes/0/config/config', null, { a: 1 })).toEqual([{ op: 'set', path: '/nodes/0/config/config', value: { a: 1 } }]);
  });
});
