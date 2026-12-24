import { type GraphDoc, type GraphDocNode, edgeKey } from '@attome/xrm/canvas';
import { describe, expect, it } from 'vitest';

import type { FlowStepRun } from '../services/workflow-admin.service';
import { inOrder, marksOf, pathOf, spanOf, untilThen } from './run-record';

const node = (id: string, type: string): GraphDocNode => ({ id, type, config: {}, ports: { x: 0, y: 0 } });
const edge = (from_node: string, from_port: string, to_node: string, to_port: string) => ({ from_node, from_port, to_node, to_port });

function step(node_id: string, status: string, minute: number | null, more: Partial<FlowStepRun> = {}): FlowStepRun {
  const at = minute === null ? null : `2026-11-03T10:0${minute}:00Z`;
  return { node_id, status, attempt_count: 1, last_error: null, started_at: at, completed_at: at, round: 0, ...more };
}

const FLOW: GraphDoc = {
  nodes: [node('t', 'trigger'), node('hook', 'webhook'), node('after', 'wait'), node('oops', 'wait'), node('later', 'wait')],
  edges: [edge('t', 'out', 'hook', 'body'), edge('hook', 'response', 'after', 'in'), edge('hook', 'on_error', 'oops', 'in'), edge('after', 'out', 'later', 'in')],
};
const STEPS = [step('after', 'running', 2), step('t', 'completed', 0), step('hook', 'completed', 1)];
const same = (state: string) => state;

describe('the record of a run', () => {
  it('orders the steps by their start; what has not started comes last', () => {
    expect(inOrder([step('c', 'pending', null), ...STEPS]).map(one => one.node_id)).toEqual(['t', 'hook', 'after', 'c']);
    expect(inOrder([step('a', 'completed', 0, { round: 1 }), step('a', 'completed', 0)]).map(one => one.round)).toEqual([0, 1]);
  });

  it('gives what had happened at a step, and everything for now', () => {
    expect(untilThen(STEPS, 0).map(one => one.node_id)).toEqual(['t']);
    expect(untilThen(STEPS, 1).map(one => one.node_id)).toEqual(['t', 'hook']);
    expect(untilThen(STEPS, null)).toHaveLength(3);
  });

  it('marks a step by its latest round', () => {
    const marks = marksOf([step('a', 'completed', 0), step('a', 'failed', 1), step('b', 'skipped', 1), step('c', 'waiting', 1)], same);
    expect(marks['a']).toEqual([{ tone: 'failed', note: 'failed' }]);
    expect(marks['b'][0].tone).toBe('skipped');
    expect(marks['c'][0].tone).toBe('active');
  });

  it('follows the lines between the steps it reached, the error line only after a failure', () => {
    expect(pathOf(untilThen(STEPS, null), FLOW)).toEqual([edgeKey(FLOW.edges[0]), edgeKey(FLOW.edges[1])]);
    expect(pathOf([step('t', 'completed', 0), step('hook', 'failed', 1), step('oops', 'completed', 2)], FLOW)).toEqual([edgeKey(FLOW.edges[0]), edgeKey(FLOW.edges[2])]);
    expect(pathOf([step('t', 'completed', 0), step('hook', 'skipped', 1)], FLOW)).toEqual([]);
  });

  it('knows how long a step took once it is over', () => {
    expect(spanOf({ started_at: '2026-11-03T10:00:00Z', completed_at: '2026-11-03T10:00:01.500Z' })).toBe(1500);
    expect(spanOf(step('a', 'running', 1, { completed_at: null }))).toBeNull();
  });
});
