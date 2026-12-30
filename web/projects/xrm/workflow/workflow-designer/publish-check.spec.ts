import { describe, expect, it } from 'vitest';
import type { GraphDoc, GraphDocNode } from '@attome/xrm/canvas';

import { NODE_TYPES } from '../flow-steps';
import { mapConfigOk, publishProblems } from './publish-check';

// M2-T2: what publishing would refuse, on every change. `publish-check.lockstep.spec.ts`
// keeps it together with the engine's own check.

function node(id: string, type: string, config: Record<string, unknown> = {}): GraphDocNode {
  return { id, type, config, ports: { x: 0, y: 0 } };
}

const edge = (from_node: string, from_port: string, to_node: string, to_port: string) =>
  ({ from_node, from_port, to_node, to_port });

const KINDS = NODE_TYPES.map(kind => ({ ...kind, label: kind.type }));
const keysOf = (doc: GraphDoc, at: string | null) =>
  publishProblems(doc, KINDS).filter(p => p.node === at).map(p => p.key);

describe('publishProblems', () => {
  const ok: GraphDoc = {
    nodes: [node('t', 'trigger'), node('w', 'wait')],
    edges: [edge('t', 'out', 'w', 'in')],
  };

  it('passes a sound flow', () => {
    expect(publishProblems(ok, KINDS)).toEqual([]);
  });

  it('refuses an empty flow and a flow with no trigger', () => {
    expect(keysOf({ nodes: [], edges: [] }, null)).toEqual(['empty']);
    expect(keysOf({ nodes: [node('w', 'wait')], edges: [] }, null)).toEqual(['noEntry']);
  });

  it('refuses a duplicate id and an unknown type', () => {
    expect(keysOf({ nodes: [...ok.nodes, node('w', 'wait')], edges: ok.edges }, 'w')).toContain('duplicateId');
    expect(keysOf({ nodes: [...ok.nodes, node('x', 'nonsense')], edges: ok.edges }, 'x')).toContain('unknownType');
  });

  it('refuses edges to nothing, to a missing port, and of the wrong type', () => {
    expect(keysOf({ ...ok, edges: [...ok.edges, edge('t', 'out', 'gone', 'in')] }, 't')).toContain('edgeUnknown');
    expect(keysOf({ ...ok, edges: [edge('t', 'nope', 'w', 'in')] }, 't')).toContain('noOutput');
    expect(keysOf({ ...ok, edges: [edge('t', 'out', 'w', 'nope')] }, 'w')).toContain('noInput');
    const typed: GraphDoc = {
      nodes: [node('t', 'trigger'), node('m', 'create_record'), node('u', 'update_record')],
      edges: [edge('t', 'out', 'm', 'data'), edge('m', 'record', 'u', 'data'), edge('m', 'record', 'u', 'record_id')],
    };
    expect(keysOf(typed, 'u')).toEqual(['portType']);
  });

  it('accepts an error port and refuses one on a trigger', () => {
    const doc: GraphDoc = {
      nodes: [node('t', 'trigger'), node('w', 'wait'), node('x', 'wait')],
      edges: [edge('t', 'out', 'w', 'in'), edge('w', 'on_error', 'x', 'in')],
    };
    expect(publishProblems(doc, KINDS)).toEqual([]);
    expect(keysOf({ ...ok, edges: [edge('t', 'on_error', 'w', 'in')] }, 't')).toContain('noOutput');
  });

  it('refuses an input into a trigger, a missing required input and a loop', () => {
    expect(keysOf({ ...ok, edges: [...ok.edges, edge('w', 'out', 't', 'in')] }, 't')).toContain('entryInbound');
    const required: GraphDoc = { nodes: [node('t', 'trigger'), node('c', 'condition')], edges: [] };
    expect(keysOf(required, 'c')).toContain('required');
    const loop: GraphDoc = {
      nodes: [node('t', 'trigger'), node('a', 'wait'), node('b', 'wait')],
      edges: [edge('t', 'out', 'a', 'in'), edge('a', 'out', 'b', 'in'), edge('b', 'out', 'a', 'in')],
    };
    expect(keysOf(loop, 'a')).toEqual(['cycle']);
    expect(keysOf(loop, 'b')).toEqual(['cycle']);
  });

  it('refuses a step no trigger reaches and a split with no join', () => {
    expect(keysOf({ nodes: [...ok.nodes, node('lost', 'wait')], edges: ok.edges }, 'lost')).toEqual(['unreachable']);
    const split: GraphDoc = {
      nodes: [node('t', 'trigger'), node('s', 'split'), node('w', 'wait')],
      edges: [edge('t', 'out', 's', 'in'), edge('s', 'out', 'w', 'in')],
    };
    expect(keysOf(split, 's')).toEqual(['split']);
    const joined: GraphDoc = {
      nodes: [...split.nodes, node('j', 'join')],
      edges: [...split.edges, edge('w', 'out', 'j', 'in')],
    };
    expect(publishProblems(joined, KINDS)).toEqual([]);
  });

  it('checks the settings publishing checks', () => {
    const one = (n: GraphDocNode) => keysOf({
      nodes: [node('t', 'trigger'), n],
      edges: n.type === 'for_each' ? [edge('t', 'out', n.id, 'items')] : n.type === 'map' ? [edge('t', 'out', n.id, 'in')] : [edge('t', 'out', n.id, 'params')],
    }, n.id);
    expect(one(node('f', 'for_each'))).toEqual(['forEachFlow']);
    expect(one(node('f', 'for_each', { definition_logicalname: 'child', batch_size: 101 }))).toEqual(['forEachBatch']);
    expect(one(node('f', 'for_each', { definition_logicalname: 'child', batch_size: 100 }))).toEqual([]);
    expect(one(node('f', 'for_each', { definition_logicalname: ' ' }))).toEqual([]);
    expect(one(node('c', 'connector', { system: 'erp' }))).toEqual(['connector']);
    expect(one(node('c', 'connector', { system: 'erp', operation: ' send ' }))).toEqual([]);
    expect(one(node('m', 'map'))).toEqual(['map']);
    expect(one(node('m', 'map', { mapping: { name: '/customer/name' } }))).toEqual([]);
    const rule = (value: unknown) => keysOf({
      nodes: [node('t', 'trigger'), node('m', 'create_record'), node('u', 'update_record', { on_conflict: value })],
      edges: [edge('t', 'out', 'm', 'data'), edge('m', 'record', 'u', 'record_id'), edge('t', 'out', 'u', 'data')],
    }, 'u');
    expect(rule('merge')).toEqual([]);
    expect(rule(null)).toEqual([]);
    expect(rule('whatever')).toEqual(['onConflict']);
  });

  it('checks a mapping as the map node does', () => {
    const mapping = (m: unknown, each?: unknown) => mapConfigOk({ mapping: m, each });
    expect(mapping({ a: '' })).toBe(true);
    expect(mapping({ 'a.b': { from: '/x', default: 1 } })).toBe(true);
    expect(mapping({ a: { value: 1 } })).toBe(true);
    expect(mapping({})).toBe(false);
    expect(mapping([])).toBe(false);
    expect(mapping({ 'a..b': '/x' })).toBe(false);
    expect(mapping({ a: 'x' })).toBe(false);
    expect(mapping({ a: 1 })).toBe(false);
    expect(mapping({ a: { value: 1, extra: 2 } })).toBe(false);
    expect(mapping({ a: { from: 'x' } })).toBe(false);
    expect(mapping({ a: '/x' }, '/items')).toBe(true);
    expect(mapping({ a: '/x' }, 'items')).toBe(false);
  });
});
