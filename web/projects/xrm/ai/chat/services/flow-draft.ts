/**
 * A flow that repeats what somebody asked ("do this every time"): a start
 * that carries the task, and a step in which the same assistant works on it.
 * It is not published; a person looks at it, says when it runs, and publishes
 * it in the flow designer. Pure.
 */
export function flowDraft(agentId: string, task: string, now: Date): { logicalname: string; name: string; graph: unknown } {
  const stamp = now.toISOString().replace(/[^0-9]/g, '').slice(0, 14);
  const title = task.trim().replace(/\s+/g, ' ').slice(0, 60);
  return {
    logicalname: `assistant_task_${stamp}`,
    name: title || 'Assistant task',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger', config: { kind: 'manual', context: { task: task.trim() } } },
        { id: 'agent', type: 'agent_step', config: { agent_definition_ref: agentId, step_budget: 10 } },
      ],
      edges: [{ from_node: 'start', from_port: 'out', to_node: 'agent', to_port: 'task' }],
    },
  };
}
