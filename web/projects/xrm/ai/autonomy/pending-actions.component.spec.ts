import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiPendingActionsComponent } from './pending-actions.component';

const action = (id: string, over: object = {}) => ({ id, action_id: 'email.send', initiator: 'agent', agent_session_id: null, run_at: null, status: 'staged', reason: null, created_at: '2026-12-21T10:00:00Z', ...over });

async function open(actions: unknown[], refuse?: string) {
  const stub = adminPage('/api/v1/ai/', { 'deferred-actions': actions }, { refuse });
  return { ...stub, ...await openInTest(AiPendingActionsComponent) };
}

describe('Actions waiting', () => {
  it('stops what has not run yet', async () => {
    const page = await open([action('d1', { status: 'pending', run_at: '2026-12-21T10:05:00Z' }), action('d2', { status: 'executed', initiator: 'user', run_at: '2026-12-21T09:05:00Z' })]);
    expect(page.rows('held')).toHaveLength(2);
    expect(page.page.querySelectorAll('[data-stop]')).toHaveLength(1);
    await page.press('[data-stop]');
    expect(page.sent).toEqual([['post', 'deferred-actions/d1/cancel', {}]]);
  });

  it('says when it is too late to stop it', async () => {
    const page = await open([action('d1', { status: 'pending' })], 'deferred-actions/d1');
    await page.press('[data-stop]');
    expect(page.text('[data-failed]')).toContain('aiPending.tooLate');
  });

  it('puts what one agent prepared together, the first step first', async () => {
    const page = await open([action('s2', { agent_session_id: 'one', created_at: '2026-12-21T10:01:00Z' }), action('s1', { agent_session_id: 'one' }), action('s3', { agent_session_id: 'two' })]);
    expect(page.page.querySelectorAll('[data-session]')).toHaveLength(2);
    expect([...page.page.querySelectorAll('[data-session="one"] [data-action]')].map(one => one.getAttribute('data-action'))).toEqual(['s1', 's2']);
    await page.press('[data-action="s2"] [data-discard]');
    await page.press('[data-session="one"] [data-apply-all]');
    expect(page.sent).toEqual([['post', 'deferred-actions/discard', { ids: ['s2'] }], ['post', 'deferred-actions/apply', { agent_session_id: 'one' }]]);
  });

  it('asks before all of an agent’s work is dropped', async () => {
    const page = await open([action('s1', { agent_session_id: 'one' })]);
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-discard-all]');
    expect(page.sent).toEqual([]);
    await page.press('[data-discard-all]');
    expect(page.sent).toEqual([['post', 'deferred-actions/discard', { agent_session_id: 'one' }]]);
  });
});
