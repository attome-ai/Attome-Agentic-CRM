import type { GraphDoc, GraphDocNode } from '@attome/xrm/canvas';
import { describe, expect, it } from 'vitest';

import { comesIn, handsOn, nameOfPointer, pointerOfName, seenBy, startsOn, stepsBefore, writesInto } from './flow-data';

const step = (id: string, type: string, config: Record<string, unknown> = {}): GraphDocNode => ({ id, type, config, ports: { x: 0, y: 0 } });
const line = (from: string, to: string) => { const [[a, out], [b, into]] = [from.split(':'), to.split(':')]; return { from_node: a, from_port: out, to_node: b, to_port: into }; };

const FLOW: GraphDoc = {
  nodes: [
    step('start', 'trigger', { trigger_type: 'update', entity_logicalname: 'deal' }), step('big', 'condition'), step('values', 'map', { mapping: { 'address.city': '/city', 'address.zip': '/zip', name: '/name' } }),
    step('add', 'create_record', { entity: 'task' }), step('answer', 'wait_for_event'), step('all', 'join'),
  ],
  edges: [line('start:out', 'big:value'), line('big:true', 'values:in'), line('values:out', 'add:data'), line('add:record', 'answer:in'), line('answer:timeout', 'all:in'), line('big:false', 'all:in')],
};

describe('what a flow knows at a step', () => {
  it('is what the steps before it hand on', () => {
    expect(handsOn(FLOW, 'start')).toEqual(['record_id', 'operation', 'changed_attributes', 'entity_logicalname']);
    expect(handsOn(FLOW, 'values')).toEqual(['address', 'name']);
    expect(handsOn(FLOW, 'add')).toEqual(['id']);
    expect([handsOn(FLOW, 'answer', 'event'), handsOn(FLOW, 'answer', 'timeout')]).toEqual([['record_id', 'operation', 'entity_logicalname'], ['timed_out']]);
    const others = { nodes: [step('a', 'module_step', { handler: 'marketing.split' }), step('b', 'module_step', { handler: 'elsewhere' }), step('c', 'route'), step('d', 'webhook'), step('e', 'trigger', { trigger_type: 'schedule' })], edges: [] };
    expect(['a', 'b', 'c', 'd', 'e'].map(id => handsOn(others, id))).toEqual([['branch'], [], ['route'], ['status'], ['slot_at']]);
  });

  it('passes through a step that only decides, and gets lost where several lines meet', () => {
    expect(seenBy(FLOW, 'values')).toEqual(handsOn(FLOW, 'start'));
    expect(comesIn(FLOW, 'all')).toEqual([]);
    // A step that sets nothing about what comes in looks at nothing.
    expect(seenBy(FLOW, 'add')).toEqual([]);
  });

  it('comes to an end on a loop', () => {
    const loop = { nodes: [step('a', 'split'), step('b', 'split')], edges: [line('a:out', 'b:in'), line('b:out', 'a:in')] };
    expect(handsOn(loop, 'a')).toEqual([]);
    expect([...stepsBefore(loop, 'a')].sort()).toEqual(['a', 'b']);
  });

  it('tells which steps ran before, and which record type its values are for', () => {
    expect([...stepsBefore(FLOW, 'add')].sort()).toEqual(['big', 'start', 'values']);
    expect([writesInto(FLOW, 'values'), writesInto(FLOW, 'big')]).toEqual(['task', null]);
    expect([startsOn(FLOW), startsOn({ nodes: [step('t', 'trigger')], edges: [] })]).toEqual(['deal', null]);
  });

  it('writes the place of a value as people do', () => {
    expect([nameOfPointer('/address/city'), nameOfPointer('/a~1b/~0c'), nameOfPointer('')]).toEqual(['address.city', 'a/b.~c', '']);
    expect([pointerOfName(' address.city '), pointerOfName('a/b.~c'), pointerOfName(' ')]).toEqual(['/address/city', '/a~1b/~0c', '']);
  });
});
