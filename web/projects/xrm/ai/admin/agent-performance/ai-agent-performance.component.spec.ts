import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import { AiAgentPerformanceComponent } from './ai-agent-performance.component';
import type { AgentPerformance, AgentPerformanceDay } from './ai-agent-performance.service';

const row = (over: Partial<AgentPerformance> = {}): AgentPerformance => ({
  agent_id: 'a1', name: 'Reception', tasks_done: 40, tasks_resolved: 30, tasks_measured: 20, effectiveness_sum: 18, handoffs: 4, input_tokens: 1000, output_tokens: 500, cost_micros: 2_500_000,
  cost_unit: 'usd', time_saved_seconds: 7200, resolution_rate: 0.75, accuracy: 0.9, handoff_rate: 0.1, cost_per_task_micros: 62_500, ...over,
});
const day = (name: string, over: Partial<AgentPerformanceDay> = {}): AgentPerformanceDay => ({
  day: name, tasks_done: 3, tasks_resolved: 2, tasks_measured: 1, effectiveness_sum: 1, handoffs: 0, input_tokens: 10, output_tokens: 5, cost_micros: 90_000, cost_unit: 'usd', time_saved_seconds: 60, ...over,
});
const BEHAVIOUR = { agent_id: 'a1', name: 'Reception', status: 'active', row_version: 7, baseline: null, hours: [], last_trip: null };
const RUN = { kind: 'outcome', id: 'r1', at: '2026-12-22T09:00:00Z', session_id: 's1', source: null, regarding_entity: 'lead', regarding_id: 'l1', measured_at: null, input_tokens: 100, output_tokens: 20 };

async function open(inputs: { id?: string; days?: string } = {}, more: Record<string, unknown> = {}) {
  const stub = adminPage('/api/v1/', {
    'admin/ai/agents/performance': { items: [row()] }, 'admin/ai/agents/a1/performance/daily': { items: [day('2026-12-21'), day('2026-12-22')] }, 'admin/ai/agents/a1/behaviour': BEHAVIOUR,
    'admin/ai/agents/a1/runs': { items: [RUN], next_cursor: null }, 'admin/model/agent': [{ id: 'a2', name: 'Web helper' }], ...more,
  });
  return { ...stub, ...await openInTest(AiAgentPerformanceComponent, inputs) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('Agent performance', () => {
  it('compares the agents over the last thirty finished days', async () => {
    const page = await open({}, { 'admin/ai/agents/performance': { items: [row(), row({ agent_id: 'a2', name: null, tasks_done: 0, resolution_rate: null, accuracy: null, handoff_rate: null, cost_unit: null, cost_per_task_micros: null, time_saved_seconds: 0 })] } });
    expect(page.asked).toContainEqual(['admin/ai/agents/performance', { from: '2026-11-24', to: '2026-12-23' }]);
    const [first, second] = page.rows('agent-performance');
    expect(first).toMatch(/Reception.*40.*75%.*90%.*10%.*2 hrs.*1,500.*0\.0625/);
    // Named by the published agents, and no figure where there is none.
    expect(second).toContain('Web helper');
    expect(second).toContain('—');
    expect(second).toContain('aiPerformance.noPrice');
  });

  it('keeps the time in the address, thirty days without a word', async () => {
    const page = await open({ days: '7' });
    expect(page.asked).toContainEqual(['admin/ai/agents/performance', { from: '2026-12-17', to: '2026-12-23' }]);
    expect(page.find('[data-testid="agent-performance"] tbody a').getAttribute('href')).toBe('/xrm/ai/agents/performance?id=a1&days=7');
    await page.press('[data-days="90"]');
    await page.press('[data-days="30"]');
    expect(page.navigate.mock.calls.map(([, extra]) => extra?.queryParams)).toEqual([{ days: 90 }, { days: null }]);
  });

  it('shows one agent day by day, and what stands behind a figure', async () => {
    const page = await open({ id: 'a1' });
    expect(page.text('h1')).toContain('Reception');
    expect(page.rows('agent-days')).toHaveLength(2);
    expect(page.has('[data-handoffs]')).toBe(false);
    await page.press('[data-tasks]');
    expect(page.asked.at(-1)).toEqual(['admin/ai/agents/a1/runs', { day: '2026-12-22', metric: 'tasks' }]);
    const [run] = page.rows('behind-rows');
    expect(run).toContain('name of l1');
    expect(run).toContain('120');
    expect(page.find('[data-testid="behind-rows"] a').getAttribute('href')).toBe('/xrm/entity/lead/form?id=l1');
    expect(page.has('[data-more]')).toBe(false);
  });

  it('reads further where the first part ended', async () => {
    const page = await open({ id: 'a1' }, { 'admin/ai/agents/a1/runs': { items: [RUN], next_cursor: 'c1' } });
    await page.press('[data-cost]');
    page.all['admin/ai/agents/a1/runs'] = { items: [{ ...RUN, id: 'r2', regarding_entity: null, regarding_id: null }], next_cursor: null };
    await page.press('[data-more]');
    expect(page.asked.at(-1)).toEqual(['admin/ai/agents/a1/runs', { day: '2026-12-22', metric: 'cost', cursor: 'c1' }]);
    expect(page.rows('behind-rows')).toHaveLength(2);
    expect(page.rows('behind-rows')[1]).toContain('aiBehind.talk');
  });

  it('says why an agent was stopped, and switches it on again after a question', async () => {
    const page = await open({ id: 'a1' }, { 'admin/ai/agents/a1/behaviour': { ...BEHAVIOUR, status: 'suspended', last_trip: { at: '2026-12-23T22:00:00Z', reason: 'automatic: volume 900 of 40' } } });
    expect(page.text('[data-stopped]')).toContain('aiPerformance.behaviour.why.volume');
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-switch-on]');
    expect(page.sent).toEqual([]);
    await page.press('[data-switch-on]');
    expect(page.sent).toEqual([['patch', 'ai_agent/a1', { status: 'active' }, 7]]);
  });

  it('knows an agent that did nothing in this time', async () => {
    const page = await open({ id: 'a9' }, { 'admin/ai/agents/a9/performance/daily': { items: [] }, 'admin/ai/agents/a9/behaviour': BEHAVIOUR });
    expect(page.has('.figures')).toBe(false);
    expect(page.text('base-data-table')).toContain('aiPerformance.none');
  });
});
