import { describe, expect, it } from 'vitest';
import { flowDraft } from './flow-draft';

describe('flowDraft (N1-T3)', () => {
  it('repeats the request with the same assistant', () => {
    const draft = flowDraft('agent-1', '  Email every overdue invoice owner  ', new Date('2026-10-14T09:30:00Z'));
    expect(draft.logicalname).toBe('assistant_task_20261014093000');
    expect(draft.name).toBe('Email every overdue invoice owner');
    expect(draft.graph).toEqual({
      nodes: [
        { id: 'start', type: 'trigger', config: { kind: 'manual', context: { task: 'Email every overdue invoice owner' } } },
        { id: 'agent', type: 'agent_step', config: { agent_definition_ref: 'agent-1', step_budget: 10 } },
      ],
      edges: [{ from_node: 'start', from_port: 'out', to_node: 'agent', to_port: 'task' }],
    });
  });
});
