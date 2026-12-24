import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import type { AgentSessionSummary, UndoStep } from '../../services/admin-ai.service';
import { AiAgentSessionsComponent } from './ai-agent-sessions.component';

const session = (over: Partial<AgentSessionSummary> = {}): AgentSessionSummary => ({
  id: 's1', owner_user_id: 'u-1', risk_ceiling: 'reversible', allowed_action_ids: null, capability_pack_refs: null, surface: 'chat', agent_definition_ref: 'a1', started_at: '2026-12-24T09:00:00Z',
  status: 'active', tainted: false, retrieval_mode: 'tool_invoked', agent_retrieval_mode: 'tool_invoked', ...over,
});
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 50 });
const LIST = 'admin/agents/sessions';
const TRACE = page({ id: 'x1', action_id: 'record.update', outcome: 'completed', tool_call_id: null, acting_user_id: 'u-1', created_at: '2026-12-24T09:01:00Z' }, { id: 'x2', action_id: 'record.delete', outcome: 'policy_denied', tool_call_id: null, acting_user_id: 'u-1', created_at: '2026-12-24T09:02:00Z' });
const STEPS: UndoStep[] = [
  { step: 'revert_fields', entity: 'lead', record_id: 'l1', set: { name: 'A' } }, { step: 'skip', entity: 'lead', record_id: 'l2', changed_attributes: ['first_name'] },
  { step: 'not_undoable', action_id: 'email.send', reason: 'the message was already sent' },
];
const run = (status: string, summary: object | null = null) => ({ id: 'r1', status, created_at: '', finished_at: null, summary, items: page() });
const invoke = (move: string) => `actions/agent.${move}/invoke`;

async function open(sessions = [session()], more: Record<string, unknown> = {}, inputs = {}) {
  const stub = adminPage('/api/v1/', { [LIST]: page(...sessions), [`${LIST}/s1/trace`]: TRACE, [`${LIST}/s1/children`]: page(), 'admin/model/agent': [{ id: 'o1', name: 'Web helper' }], ...more });
  const shown = await openInTest(AiAgentSessionsComponent, inputs);
  const menu = async (item: string) => { await shown.press('[data-testid="sessions"] base-menu button'); await shown.press(item); };
  return { ...stub, ...shown, menu };
}

afterEach(() => { vi.useRealTimers(); });

describe('Live sessions', () => {
  it('shows what works right now, and all of them without a filter', async () => {
    const view = await open([session(), session({ id: 's2', agent_definition_ref: null, status: 'paused' })]);
    expect(view.asked).toContainEqual([LIST, { page: '1', page_size: '50', status: 'active' }]);
    const [first, second] = view.rows('sessions');
    expect(first).toContain('name of u-1');
    expect(first).toContain('name of a1');
    expect(first).toContain('agentSessions.states.active');
    expect(second).toContain('agentSessions.assistant');
    await view.type('[data-state]', 'all', 'change');
    await view.type('[data-state]', 'active', 'change');
    expect(view.navigate.mock.calls.map(([, extra]) => extra?.queryParams)).toEqual([{ state: 'all' }, { state: null }]);
    await view.give({ state: 'all' });
    expect(view.asked.at(-1)).toEqual([LIST, { page: '1', page_size: '50' }]);
  });

  it('looks again by itself while it shows what works right now', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const view = await open();
    const before = view.asked.filter(([path]) => path === LIST).length;
    vi.advanceTimersByTime(10_000);
    await view.settle();
    expect(view.asked.filter(([path]) => path === LIST)).toHaveLength(before + 1);
  });

  it('asks why before one is stopped', async () => {
    const view = await open([session()], { [`post ${invoke('kill')}`]: of({ status: 'completed' }) });
    await view.menu('[data-move="kill"]');
    expect(view.sent).toEqual([]);
    await view.type('[data-reason]', 'Runs in circles');
    await view.submit('#ask-reason-form');
    expect(view.sent).toEqual([['post', invoke('kill'), { args: { session_id: 's1', reason: 'Runs in circles' } }]]);
    expect(view.text('[data-done]')).toContain('agentSessions.did.kill');
  });

  it('never says it is done while it only waits for an approval', async () => {
    const view = await open([session()], { [`post ${invoke('pause')}`]: of({ status: 'approval_required' }) });
    await view.menu('[data-move="pause"]');
    await view.submit('#ask-reason-form');
    expect(view.text('[data-done]')).toContain('agentSessions.waits');
  });

  it('offers only what fits: a paused one goes on, an ended one nothing', async () => {
    const view = await open([session({ status: 'paused' })]);
    await view.press('[data-testid="sessions"] base-menu button');
    expect([...view.page.querySelectorAll('[data-move]')].map(one => one.getAttribute('data-move'))).toEqual(['resume', 'kill']);
    view.all[LIST] = page(session({ status: 'ended' }));
    await view.give({ state: 'ended' });
    await view.press('[data-testid="sessions"] base-menu button');
    expect(view.has('[data-move]')).toBe(false);
  });
});

describe('One live session', () => {
  async function look(over: Partial<AgentSessionSummary>, more: Record<string, unknown> = {}) {
    const view = await open([session(over)], more);
    await view.press('[data-open]');
    return view;
  }

  // regression: no list means "not narrowed", an empty one means "nothing".
  it('never mixes up no list of actions with an empty one', async () => {
    expect((await look({ allowed_action_ids: null })).text('[data-may]')).toContain('agentSessions.mayAll');
  });

  it('says that an empty list allows nothing', async () => {
    expect((await look({ allowed_action_ids: [] })).text('[data-may]')).toBe('agentSessions.mayNothing');
  });

  it('names what a list allows', async () => {
    const view = await look({ allowed_action_ids: ['record.update'], capability_pack_refs: [{ id: 'k1', row_version: 2 }], tainted: true });
    expect(view.page.querySelectorAll('[data-may] li')).toHaveLength(1);
    expect(view.text('[data-testid="session"]')).toContain('name of k1');
    expect(view.has('[data-outside]')).toBe(true);
  });

  it('shows how it looks things up, and that a change of the agent comes with the next session', async () => {
    const view = await look({ agent_retrieval_mode: 'pre_retrieved' });
    expect(view.text('[data-mode]')).toContain('agentSessions.modes.tool_invoked');
    expect(view.text('[data-later]')).toContain('agentSessions.modes.pre_retrieved');
  });

  it('has nothing to add while the agent is set the same way, or without an agent', async () => {
    expect((await look({})).has('[data-later]')).toBe(false);
  });

  it('has nothing to add without an agent', async () => {
    expect((await look({ agent_definition_ref: null, agent_retrieval_mode: null })).has('[data-later]')).toBe(false);
  });

  it('shows its steps, a refused one as such', async () => {
    const [done, refused] = (await look({})).rows('session-steps');
    expect(done).toContain('agentSessions.results.completed');
    expect(refused).toContain('Policy denied');
  });

  it('reads the steps of a session it handed on only when that is opened', async () => {
    const child = { id: 'c1', agent_object_ref: 'o1', surface: 'chat', started_at: '2026-12-24T09:05:00Z', revoked_at: null };
    const view = await look({}, { [`${LIST}/s1/children`]: page(child), [`${LIST}/c1/trace`]: TRACE });
    expect(view.text('[data-child="c1"]')).toContain('Web helper');
    expect(view.asked.some(([path]) => path === `${LIST}/c1/trace`)).toBe(false);
    view.find('[data-child="c1"]').dispatchEvent(new Event('toggle'));
    await view.settle();
    expect(view.asked.some(([path]) => path === `${LIST}/c1/trace`)).toBe(true);
  });
});

describe('Undoing what an agent did', () => {
  const PLAN = 'ai/agent-sessions/s1/undo-preview';

  it('shows apart what comes back, what somebody changed since, and what cannot be undone', async () => {
    const view = await open([session()], { [PLAN]: page(...STEPS) });
    await view.menu('[data-undo]');
    expect(view.text('[data-group="back"]')).toContain('agentSessions.undo.steps.revert_fields');
    expect(view.text('[data-group="left"]')).toContain('First name');
    expect(view.text('[data-group="not"]')).toContain('agentSessions.undo.why.sent');
    expect(view.sent).toEqual([]);
  });

  it('undoes it, looks until it has ended, and says how it went', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const view = await open([session()], { [PLAN]: page(...STEPS), 'post ai/agent-sessions/s1/undo': of({ undo_run_id: 'r1' }), 'ai/undo-runs/r1': run('running') });
    await view.menu('[data-undo]');
    await view.press('[data-confirm]');
    expect(view.sent).toEqual([['post', 'ai/agent-sessions/s1/undo', {}]]);
    expect(view.has('[data-ended]')).toBe(false);
    view.all['ai/undo-runs/r1'] = run('done', { restored: 1, skipped_changed: 1 });
    vi.advanceTimersByTime(2_000);
    await view.settle();
    expect(view.text('[data-ended]')).toBe('agentSessions.undo.done 1 1 0');
  });

  it('has nothing to undo when nothing can come back', async () => {
    const view = await open([session()], { [PLAN]: page(STEPS[2]) });
    await view.menu('[data-undo]');
    expect(view.find<HTMLButtonElement>('[data-confirm]').disabled).toBe(true);
  });

  it('rolls a whole agent back from the chosen moment on', async () => {
    const view = await open([session()], { 'admin/ai/agents/a1/rollback-preview': { session_ids: ['s1', 's2'], steps: page() }, 'post admin/ai/agents/a1/rollback': of({ undo_run_id: 'r1' }), 'ai/undo-runs/r1': run('done', {}) });
    await view.menu('[data-roll-back]');
    await view.type('[data-since]', '2026-12-24T08:30', 'change');
    expect(view.asked.at(-1)).toEqual(['admin/ai/agents/a1/rollback-preview', { since: '2026-12-24T08:30:00.000Z' }]);
    expect(view.text('[data-sessions]')).toContain('2');
    // It is stopped even when nothing comes back.
    await view.press('[data-confirm]');
    expect(view.sent).toEqual([['post', 'admin/ai/agents/a1/rollback', { since: '2026-12-24T08:30:00.000Z' }]]);
  });

  it('rolls nothing back for a session without an agent', async () => {
    const view = await open([session({ agent_definition_ref: null })]);
    await view.press('[data-testid="sessions"] base-menu button');
    expect(view.has('[data-undo]')).toBe(true);
    expect(view.has('[data-roll-back]')).toBe(false);
  });
});
