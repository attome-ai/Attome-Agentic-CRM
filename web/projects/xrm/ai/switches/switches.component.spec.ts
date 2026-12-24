import { throwError } from 'rxjs';
import { apiErrorOf } from '@attome/base';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiSwitchesComponent } from './switches.component';

const place = (surface: string, over: object = {}) => ({ surface, configured: true, runtime_enabled: true, effective: true, reason: null, changed_by: null, changed_at: null, ...over });
const row = (over: object = {}) => ({ scope_kind: 'tool', scope_key: 'record.delete', enabled: false, cause: 'manual', reason: 'It removed too much', changed_by: 'u-1', changed_at: '2026-12-01T10:00:00Z', ...over });

async function open(switches: unknown[] = [], places: unknown[] = [place('all'), place('chat')], more: Record<string, unknown> = {}) {
  const stub = adminPage('/api/v1/', {
    'admin/ai/runtime-switch': { surfaces: places }, 'admin/ai/switches': switches, 'admin/model/agent': [{ id: 'a-1', name: 'Reception' }],
    actions: { items: [{ id: 'record.delete', risk: 'Consequential' }, { id: 'email.send', risk: 'Consequential' }] }, ...more,
  });
  return { ...stub, ...await openInTest(AiSwitchesComponent) };
}

describe('AI switches: the places', () => {
  it('asks for the reason before a place is switched off', async () => {
    const page = await open();
    await page.press('[data-place="chat"] input');
    // Until then the switch still says what is true.
    expect(page.sent).toEqual([]);
    expect(page.find<HTMLInputElement>('[data-place="chat"] input').checked).toBe(true);
    await page.type('[data-reason]', '  Wrong prices ');
    await page.submit('#ai-switch-off');
    expect(page.sent).toEqual([['put', 'admin/ai/runtime-switch/chat', { enabled: false, reason: 'Wrong prices' }]]);
    expect(page.has('[data-testid="switch-off"]')).toBe(false);
  });

  it('asks before a place is switched on again', async () => {
    const off = place('chat', { runtime_enabled: false, effective: false, reason: 'Wrong prices', changed_by: 'u-1', changed_at: '2026-12-01T10:00:00Z' });
    const page = await open([], [place('all'), off]);
    expect(page.text('[data-place="chat"] [data-note]')).toContain('Wrong prices');
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-place="chat"] input');
    expect(page.sent).toEqual([]);
    await page.press('[data-place="chat"] input');
    expect(page.sent).toEqual([['put', 'admin/ai/runtime-switch/chat', { enabled: true, reason: null }]]);
  });

  it('does not offer what the server’s settings leave off, and says when nobody knows', async () => {
    const page = await open([], [place('webchat', { configured: false, effective: false }), place('fields', { runtime_enabled: null, effective: false })]);
    expect(page.find<HTMLInputElement>('[data-place="webchat"] input').disabled).toBe(true);
    expect(page.text('[data-place="webchat"] [data-note]')).toBe('aiSwitches.notConfigured');
    expect(page.text('[data-place="fields"] [data-note]')).toBe('aiSwitches.unknown');
  });
});

describe('AI switches: one agent or one action', () => {
  it('names what is off and why, also when nobody switched it', async () => {
    const page = await open([row(), row({ scope_kind: 'agent', scope_key: 'a-1', cause: 'budget', reason: null, changed_by: null })]);
    const rows = page.rows('switches').join(' | ');
    expect(rows).toContain('It removed too much');
    expect(rows).toContain('Reception');
    expect(rows).toContain('aiSwitches.causes.budget');
    expect(rows).toContain('aiSwitches.itself');
  });

  it('switches off an agent that is chosen by name', async () => {
    const page = await open();
    await page.press('[data-new]');
    expect(page.find<HTMLButtonElement>('[data-confirm]').disabled).toBe(true);
    await page.press('input[value="agent"]');
    await page.choose('switch-key', 'a-1');
    await page.type('[data-reason]', 'It promised too much');
    await page.submit('#ai-switch-off');
    expect(page.sent).toEqual([['put', 'admin/ai/switches/agent/a-1', { enabled: false, reason: 'It promised too much' }]]);
    expect(page.text('[data-done]')).toContain('Reception');
  });

  it('switches on again after a question', async () => {
    const page = await open([row()]);
    await page.press('[data-on]');
    expect(page.confirm).toHaveBeenCalledOnce();
    expect(page.sent).toEqual([['put', 'admin/ai/switches/tool/record.delete', { enabled: true, reason: null }]]);
  });

  it('leaves it to somebody else to switch on what the reader switched off', async () => {
    const page = await open([row({ changed_by: 'u-9' })]);
    expect(page.has('[data-on]')).toBe(false);
    expect(page.has('[data-other]')).toBe(true);
  });

  it('says that it takes another person when the server refuses', async () => {
    const page = await open([row()], undefined, { 'put admin/ai/switches/tool/record.delete': throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)) });
    await page.press('[data-on]');
    expect(page.text('[data-failed]')).toContain('aiSwitches.otherPerson');
  });
});
