import { type GraphDoc, type GraphNodeMark, ON_ERROR_PORT, edgeKey } from '@attome/xrm/canvas';

import type { FlowCoverage, SimulateResponse } from '../services/workflow-admin.service';

const TONE: Record<string, GraphNodeMark['tone']> = {
  succeeded: 'ran', waiting: 'ran', failed: 'failed', skipped: 'skipped',
};

/**
 * M4-T4 — the marks a simulated run leaves on the graph: what ran, what
 * failed and what the run skipped, each with its status as the note. Pure.
 */
export function simulationMarks(
  result: SimulateResponse | null, note: (status: string) => string,
): Record<string, GraphNodeMark[]> {
  const out: Record<string, GraphNodeMark[]> = {};
  for (const t of result?.trace ?? []) {
    const tone = TONE[t.status];
    if (tone && t.node_id) out[t.node_id] = [{ tone, note: note(t.status) }];
  }
  return out;
}

/**
 * The path the run took: an edge out of a node that ran, through the port it
 * took (a branch names one; a failed node leaves by its error port; any other
 * node by its outputs, not the error port), into a node the run reached. Pure.
 */
export function simulatedPath(result: SimulateResponse | null, doc: GraphDoc): string[] {
  if (!result) return [];
  const byNode = new Map(result.trace.map(t => [t.node_id, t]));
  const reached = (id: string) => {
    const status = byNode.get(id)?.status;
    return status !== undefined && status !== 'skipped';
  };
  return doc.edges.filter(e => {
    const from = byNode.get(e.from_node);
    if (!from || !reached(e.from_node) || !reached(e.to_node)) return false;
    if (from.taken_port) return e.from_port === from.taken_port;
    return from.status === 'failed' ? e.from_port === ON_ERROR_PORT : e.from_port !== ON_ERROR_PORT;
  }).map(edgeKey);
}

/** The shading of the nodes no test case reached. Pure. */
export function coverageMarks(coverage: FlowCoverage | null, note: string): Record<string, GraphNodeMark[]> {
  return Object.fromEntries((coverage?.uncovered ?? []).map(id => [id, [{ tone: 'uncovered' as const, note }]]));
}
