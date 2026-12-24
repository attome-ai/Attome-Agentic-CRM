import { RecordPickerComponent, TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import { type AgentPrincipal, AgentPrincipalsComponent } from './agent-principals.component';

const agent = (over: Partial<AgentPrincipal> = {}): AgentPrincipal => ({
  id: 'p1', name: 'Night clerk', sponsor_user_ref: 'u-1', lifecycle_state: 'active', state_reason: null, entity_scope: null, created_at: '2026-12-01T10:00:00Z', row_version: 3, ...over,
});
const MENU = '[data-testid="agent-identities"] base-menu button';

async function open(agents = [agent()], more: Record<string, unknown> = {}, refuse?: string) {
  const stub = adminPage('/api/v1/admin/', { agents, ...more }, { refuse });
  return { ...stub, ...await openInTest(AgentPrincipalsComponent) };
}

describe('Agent identities', () => {
  it('says who answers for each, where it works and why it does not', async () => {
    const page = await open([agent(), agent({ id: 'p2', name: 'Old clerk', lifecycle_state: 'suspended', state_reason: 'sponsor_lost', entity_scope: ['lead'] })]);
    const [first, second] = page.rows('agent-identities');
    expect(first).toContain('name of u-1');
    expect(first).toContain('agentPrincipals.everything');
    expect(first).toContain('agentPrincipals.states.active');
    // The server's own code for the reason, in words.
    expect(second).toContain('agentPrincipals.reasons.sponsor_lost');
    expect(second).not.toContain('agentPrincipals.everything');
  });

  it('adds one, in the reader’s name unless another person is chosen', async () => {
    const page = await open([]);
    await page.press('[data-new]');
    await page.type('[data-name]', ' Day clerk ');
    page.part(TypesPickerComponent, '#agent-new-form').names.set(['lead']);
    await page.submit('#agent-new-form');
    expect(page.sent).toEqual([['post', 'agents', { name: 'Day clerk', sponsor: 'u-9', entity_scope: ['lead'] }]]);
    expect(page.has('[data-testid="agent-new"]')).toBe(false);
  });

  it('hands one over to another person, in the version the reader saw', async () => {
    const page = await open();
    await page.press(MENU);
    await page.press('[data-hand-over]');
    // Still the same person: nothing to save.
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    page.part(RecordPickerComponent, '#agent-who-form').value.set('u-2');
    await page.settle();
    await page.submit('#agent-who-form');
    expect(page.sent).toEqual([['put', 'agents/p1/sponsor', { sponsor: 'u-2' }, { ifMatch: 3 }]]);
  });

  it('asks before an agent is stopped, and keeps the question open when it changed meanwhile', async () => {
    const page = await open([agent()], {}, 'agents/p1/pause');
    await page.press(MENU);
    await page.press('[data-move="pause"]');
    expect(page.sent).toEqual([]);
    await page.type('[data-reason]', 'Too many mistakes');
    await page.submit('#ask-reason-form');
    expect(page.sent).toEqual([['post', 'agents/p1/pause', { reason: 'Too many mistakes' }, { ifMatch: 3 }]]);
    expect(page.text('[data-testid="ask-reason"] [data-failed]')).toContain('agentPrincipals.stale');
  });

  it('lets a stopped one work again, and leaves one taken away alone', async () => {
    const page = await open([agent({ lifecycle_state: 'paused' }), agent({ id: 'p2', name: 'Old clerk', lifecycle_state: 'revoked' })]);
    expect(page.page.querySelectorAll('[data-testid="agent-identities"] base-menu')).toHaveLength(1);
    await page.press(MENU);
    // No new key while it may not work.
    expect(page.has('[data-key]')).toBe(false);
    await page.press('[data-move="resume"]');
    await page.submit('#ask-reason-form');
    expect(page.sent).toEqual([['post', 'agents/p1/resume', {}, { ifMatch: 3 }]]);
  });

  it('shows a new key once', async () => {
    const page = await open([agent()], { 'post agents/p1/keys': of({ public_key: 'pk_1', secret: 'very-secret' }) });
    await page.press(MENU);
    await page.press('[data-key]');
    expect(page.text('[data-secret="0"]')).toBe('pk_1');
    expect(page.text('[data-secret="1"]')).toBe('very-secret');
    await page.press('[data-stored]');
    expect(page.page.textContent).not.toContain('very-secret');
  });
});
