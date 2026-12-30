import { type GraphDoc, type GraphDocNode, edgeKey } from '@attome/xrm/canvas';
import { describe, expect, it } from 'vitest';

import type { FlowCoverage, SimulateNodeTrace, SimulateResponse } from '../services/workflow-admin.service';
import { coverageMarks, simulatedPath, simulationMarks } from './simulation';

// M4-T4: a simulated run lights its path on the canvas; coverage shades the
// nodes no test case reached.

function node(id: string, type: string): GraphDocNode {
  return { id, type, config: {}, ports: { x: 0, y: 0 } };
}
const edge = (from_node: string, from_port: string, to_node: string, to_port: string) =>
  ({ from_node, from_port, to_node, to_port });
function trace(node_id: string, status: string, taken_port: string | null = null): SimulateNodeTrace {
  return { node_id, node_type: 'x', status, taken_port, output: null, would_have: null, error: null };
}

const FLOW: GraphDoc = {
  nodes: [node('t', 'trigger'), node('c', 'condition'), node('yes', 'wait'), node('no', 'wait'), node('oops', 'wait')],
  edges: [
    edge('t', 'out', 'c', 'value'), edge('c', 'true', 'yes', 'in'), edge('c', 'false', 'no', 'in'),
    edge('yes', 'on_error', 'oops', 'in'),
  ],
};
const RUN: SimulateResponse = {
  status: 'completed',
  trace: [trace('t', 'succeeded'), trace('c', 'succeeded', 'true'), trace('yes', 'succeeded'), trace('no', 'skipped'), trace('oops', 'skipped')],
};
const COVERAGE: FlowCoverage = {
  tests: [{ id: 'a', name: 'happy path', blocking: true, passed: true, failures: [] }],
  covered: ['t', 'c', 'yes'], uncovered: ['no', 'oops'],
};

describe('simulatedPath', () => {
  it('follows the port a branch took and the nodes the run reached', () => {
    expect(simulatedPath(RUN, FLOW)).toEqual([edgeKey(FLOW.edges[0]), edgeKey(FLOW.edges[1])]);
  });

  it('leaves by the error port only when a node failed', () => {
    const reached: SimulateResponse = {
      status: 'failed',
      trace: [trace('t', 'succeeded'), trace('c', 'succeeded', 'true'), trace('yes', 'failed'), trace('oops', 'succeeded')],
    };
    expect(simulatedPath(reached, FLOW)).toContain(edgeKey(FLOW.edges[3]));
    const fine: SimulateResponse = { status: 'completed', trace: [trace('yes', 'succeeded'), trace('oops', 'succeeded')] };
    expect(simulatedPath(fine, FLOW)).toEqual([]);
  });

  it('is empty without a run', () => {
    expect(simulatedPath(null, FLOW)).toEqual([]);
  });
});

describe('marks', () => {
  it('names what each node did', () => {
    const marks = simulationMarks(RUN, s => s);
    expect(marks['yes']).toEqual([{ tone: 'ran', note: 'succeeded' }]);
    expect(marks['no']).toEqual([{ tone: 'skipped', note: 'skipped' }]);
    const failed = simulationMarks({ status: 'failed', trace: [trace('a', 'failed'), trace('b', 'waiting')] }, s => s);
    expect(failed['a'][0].tone).toBe('failed');
    expect(failed['b'][0].tone).toBe('ran');
  });

  it('shades only what no test reached', () => {
    expect(Object.keys(coverageMarks(COVERAGE, 'gap'))).toEqual(['no', 'oops']);
    expect(coverageMarks(null, 'gap')).toEqual({});
  });
});
