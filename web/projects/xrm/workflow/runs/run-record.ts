import { type GraphDoc, type GraphNodeMark, ON_ERROR_PORT, edgeKey } from '@attome/xrm/canvas';

import type { FlowStepRun } from '../services/workflow-admin.service';

const MARKS: Record<string, GraphNodeMark['tone']> = {
  completed: 'ran', succeeded: 'ran', failed: 'failed', skipped: 'skipped', running: 'active', waiting: 'active', ready: 'active', pending: 'active',
};

/** The steps in the order they ran; what has not started comes last. Pure. */
export function inOrder(runs: readonly FlowStepRun[]): FlowStepRun[] {
  const at = (run: FlowStepRun) => (run.started_at ? Date.parse(run.started_at) : Number.POSITIVE_INFINITY);
  return [...runs].sort((a, b) => at(a) - at(b) || (a.round ?? 0) - (b.round ?? 0));
}

/** What had happened when the step at that place ran; `null` is now. Pure. */
export function untilThen(runs: readonly FlowStepRun[], place: number | null): FlowStepRun[] {
  const ordered = inOrder(runs);
  return place === null ? ordered : ordered.slice(0, place + 1);
}

/** A step that was reached, and how that went. */
type Reached = Pick<FlowStepRun, 'node_id' | 'status'>;

/** The mark of each step in the drawing. A step in a loop ran once a round; its latest round counts. Pure. */
export function marksOf(runs: readonly Reached[], words: (state: string) => string): Record<string, GraphNodeMark[]> {
  return Object.fromEntries(runs.map(run => [run.node_id, [{ tone: MARKS[run.status] ?? 'active', note: words(run.status) }]]));
}

/**
 * The lines the run took: between two steps it reached. A step that failed is left by its error line, any other by the rest.
 * Which branch a step took is not written down, so a branch that was not taken shows by its target: skipped, or not reached. Pure.
 */
export function pathOf(runs: readonly Reached[], doc: GraphDoc): string[] {
  const latest = new Map(runs.map(run => [run.node_id, run.status]));
  const reached = (id: string) => latest.has(id) && latest.get(id) !== 'skipped';
  return doc.edges
    .filter(edge => reached(edge.from_node) && reached(edge.to_node) && (latest.get(edge.from_node) === 'failed') === (edge.from_port === ON_ERROR_PORT))
    .map(edgeKey);
}

/** How long something took, in milliseconds; `null` while it goes on. Pure. */
export function spanOf({ started_at: from, completed_at: to }: Pick<FlowStepRun, 'started_at' | 'completed_at'>): number | null {
  return from && to ? Date.parse(to) - Date.parse(from) : null;
}
