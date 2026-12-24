import { apiErrorOf } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { NEVER, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AgentDesignerComponent } from './agent-designer.component';

const DOC = { role: 'an assistant', instructions: 'Sort the requests.', tools: [], limits: { max_steps: 5, max_tool_calls: 9, max_tokens: 100, daily: { deletes: 5 } }, policy: 'p1', persona: { model: 'm1' } };
const summary = (id: string, more = {}) => ({ id, name: `Agent ${id}`, app: 'customer', owner_layer: 'customer', version_no: 1, state: 'published', content_hash: 'h1', published: true, ...more });
const version = (id: string, more = {}) => ({ ...summary(id), kind: 'agent', kind_schema_version: 1, doc: DOC, created_at: '', ...more });

async function open(answers: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}) {
  const stub = adminPage('/api/v1/', {
    'admin/model/agent': [summary('a1'), summary('a2', { state: 'draft' }), summary('a3', { state: 'draft', published: false })],
    'admin/model/agent/a1': version('a1'), 'admin/model/agent/a2': version('a2', { state: 'draft' }), 'admin/model/agent/a3': version('a3', { state: 'draft', doc: { ...DOC, policy: undefined } }),
    'admin/ai/agents/a1/usage': { items: [{ class: 'deletes', used: 2, limit: 5 }] }, 'admin/ai/agents/a2/usage': { items: [] },
    actions: { items: [{ id: 'record.get', description: '', risk: 'Read', cacheable: false }] },
    'post admin/model/agent/a1/commands': { id: 'a1', version_no: 2, content_hash: 'h2', issues: [] }, 'post admin/model/agent/a1/publish': { id: 'a1', version_no: 2 },
    ...answers,
  }, { providers: [{ provide: EntityService, useValue: { getSchema: () => NEVER, list: () => of({ data: [] }) } }] });
  const page = await openInTest(AgentDesignerComponent, inputs);
  const part = (name: string) => page.find<HTMLInputElement>(`[data-part="${name}"]`);
  return { ...stub, ...page, part, off: (id: string) => page.find<HTMLButtonElement>(`[data-testid="${id}"]`).disabled };
}

describe('Agent designer', () => {
  it('opens the first agent, says how far each one is, and what it did today', async () => {
    const page = await open();
    expect([...page.page.querySelectorAll('[data-object]')].map(one => one.textContent?.trim())).toEqual(['Agent a1', 'Agent a2agentDesigner.newer', 'Agent a3agentDesigner.draft']);
    expect(page.part('role').value).toBe('an assistant');
    expect(page.text('[data-today="deletes"]')).toContain('2');
    expect(page.has('[data-testid="agent-state"]')).toBe(false);
    expect(page.has('[data-testid="agent-needs"]')).toBe(false);
  });

  it('asks for no figures of an agent that nobody uses yet, and says what it still needs', async () => {
    const page = await open({}, { id: 'a3' });
    expect(page.text('[data-testid="agent-state"]')).toBe('agentDesigner.draft');
    expect(page.has('[data-testid="agent-needs"]')).toBe(true);
    expect(page.asked.some(([path]) => path.includes('usage'))).toBe(false);
  });

  it('keeps a change as a draft, and publishes it only when asked to', async () => {
    const page = await open();
    expect([page.off('agent-save'), page.off('agent-publish')]).toEqual([true, true]);
    await page.press('[data-pick="record.get"]');
    await page.type('[data-daily="deletes"]', '');
    await page.type('[data-daily="messages"]', '20');
    await page.type('[data-part="discount"]', '7.5');
    await page.submit('[data-testid="agent-editor"]');
    expect(page.sent).toHaveLength(1);
    const [, path, body] = page.sent[0] as [string, string, { base_hash: string; name: null; commands: unknown[] }];
    expect([path, body.base_hash, body.name]).toEqual(['admin/model/agent/a1/commands', 'h1', null]);
    expect(body.commands).toContainEqual({ op: 'set', path: '/tools', value: ['record.get'] });
    expect(body.commands).toContainEqual({ op: 'set', path: '/limits', value: { max_steps: 5, max_tool_calls: 9, max_tokens: 100, max_discount_percent: 7.5, daily: { messages: 20 } } });
    expect(page.text('[data-testid="agent-outcome"]')).toBe('agentDesigner.saved');
    expect([page.off('agent-save'), page.off('agent-publish')]).toEqual([true, false]);

    await page.press('[data-testid="agent-publish"]');
    expect(page.sent.slice(1).map(([, to]) => to)).toEqual(['admin/model/agent/a1/commands', 'admin/model/agent/a1/publish']);
    expect((page.sent[1][2] as { base_hash: string }).base_hash).toBe('h2');
    expect(page.text('[data-testid="agent-outcome"]')).toBe('agentDesigner.published');
  });

  it('takes a policy away once it is cleared', async () => {
    const page = await open();
    const policy = page.fixture.debugElement.queryAll(one => one.componentInstance instanceof RecordPickerComponent)[0].componentInstance as RecordPickerComponent;
    policy.value.set(null);
    await page.settle();
    await page.submit('[data-testid="agent-editor"]');
    expect((page.sent[0][2] as { commands: unknown[] }).commands).toContainEqual({ op: 'remove', path: '/policy' });
  });

  it('starts a new one with its name', async () => {
    const page = await open({}, { id: 'new' });
    const post = vi.spyOn(page.api, 'post').mockImplementation(path => of(path.endsWith('commands') ? { content_hash: 'h9', issues: [] } : {}));
    await page.type('[data-part="name"]', 'Reception');
    await page.type('[data-part="role"]', 'an assistant');
    await page.type('[data-part="instructions"]', 'Say hello.');
    await page.submit('[data-testid="agent-editor"]');
    expect(post.mock.calls[0][1]).toMatchObject({ base_hash: '', name: 'Reception' });
    expect(page.has('xrm-agent-tests')).toBe(false);
  });

  it('does not save work from other agents that is no JSON', async () => {
    const page = await open();
    await page.press('[data-part="handoff"]');
    await page.type('[data-part="output"]', '{');
    expect(page.page.textContent).toContain('agentDesigner.notJson');
    expect([page.off('agent-save'), page.off('agent-publish')]).toEqual([true, true]);
  });

  it('stops at the most actions an agent may have', async () => {
    const page = await open({ 'admin/model/agent/a1': version('a1', { doc: { ...DOC, tools: Array.from({ length: 66 }, (_, n) => `x.${n}`) } }) });
    expect(page.text('[data-testid="agent-too-many"]')).toBe('agentDesigner.tooMany 64 2');
    expect(page.off('agent-publish')).toBe(true);
  });
});

describe('The tests of an agent', () => {
  afterEach(() => vi.useRealTimers());

  const SUITES = {
    'admin/model/eval_suite': [summary('s1'), summary('s2')],
    'admin/model/eval_suite/s1': { ...version('s1'), name: 'Polite', doc: { agent: 'a1' } }, 'admin/model/eval_suite/s2': { ...version('s2'), doc: { agent: 'a2' } },
    'post admin/ai/eval-suites/s1/runs': { run_id: 'r1', cases: 2, status: 'running' },
  };
  const look = async (page: Awaited<ReturnType<typeof open>>) => {
    const box = page.find<HTMLDetailsElement>('[data-testid="agent-tests"]');
    box.open = true;
    box.dispatchEvent(new Event('toggle'));
    await page.settle();
  };

  it('are read once somebody looks, and only its own are shown', async () => {
    const page = await open(SUITES);
    expect(page.asked.some(([path]) => path.includes('eval_suite'))).toBe(false);
    await look(page);
    expect([...page.page.querySelectorAll('[data-test-of]')].map(one => one.getAttribute('data-test-of'))).toEqual(['s1']);
  });

  it('are followed to their end, with what went wrong', async () => {
    const page = await open({ ...SUITES, 'admin/ai/eval-runs/r1': { status: 'running' } });
    await look(page);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await page.press('[data-run]');
    expect(page.find<HTMLButtonElement>('[data-run]').disabled).toBe(true);
    page.all['admin/ai/eval-runs/r1'] = { status: 'failed', outcome: { cases: [{ name: 'greets', passed: true, failures: [] }, { name: 'refuses', passed: false, failures: ['the answer does not match'] }] } };
    vi.advanceTimersByTime(3000);
    await page.settle();
    expect(page.text('[data-run-state]')).toBe('agentDesigner.runState.failed');
    expect(page.text('[data-score]')).toBe('agentDesigner.score 1 2');
    expect(page.text('[data-case="refuses"]')).toContain('the answer does not match');
  });

  it('say why one could not start', async () => {
    const page = await open({ ...SUITES, 'post admin/ai/eval-suites/s1/runs': throwError(() => apiErrorOf(422, { error: 'validation_error', message: 'x' }, null)) });
    await look(page);
    await page.press('[data-run]');
    expect(page.text('[data-run-error]')).toBe('words for the error');
    expect(page.find<HTMLButtonElement>('[data-run]').disabled).toBe(false);
  });
});
