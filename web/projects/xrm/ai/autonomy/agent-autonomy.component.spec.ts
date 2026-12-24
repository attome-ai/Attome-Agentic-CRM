import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiAgentAutonomyComponent, type AutonomyEntry, type AutonomyRow, raisesConsequential } from './agent-autonomy.component';

const ROOT = 'admin/ai/agents/a1/autonomy';
const limits = (over: Partial<AutonomyRow> = {}): AutonomyRow => ({
  id: 'r1', level: 2, undo_seconds: 300, daily_limit: 20, money_cap_minor: 50_000, currency: 'SAR', owned_records_only: true, hours_start: 8, hours_end: 17, time_zone: 'Asia/Riyadh', row_version: 4, ...over,
});
const entry = (over: Partial<AutonomyEntry> = {}): AutonomyEntry => ({ action_id: 'record.update', risk: 'Reversible', effect: 'write', default_level: 'ask_first', level: null, locked: false, row: null, ...over });
const SET = entry({ level: 'act_with_undo', row: limits() });

async function open(entries: AutonomyEntry[], proposals: unknown[] = [], refuse?: string) {
  const stub = adminPage('/api/v1/', { [ROOT]: { items: entries }, [`${ROOT}/proposals`]: { items: proposals } }, { refuse });
  return { ...stub, ...await openInTest(AiAgentAutonomyComponent, { agentId: 'a1' }) };
}

describe('What an agent does on its own', () => {
  it('knows when something for good no longer asks', () => {
    const forGood = entry({ risk: 'Consequential' });
    expect(raisesConsequential(forGood, 'automatic')).toBe(true);
    expect(raisesConsequential(forGood, 'ask_first')).toBe(false);
    expect(raisesConsequential(entry(), 'automatic')).toBe(false);
  });

  it('writes the limits in words', async () => {
    const [row] = (await open([SET])).rows('autonomy');
    for (const part of ['aiAutonomy.limit.wait 5 minutes', 'aiAutonomy.limit.day 20', 'aiAutonomy.limit.own', 'aiAutonomy.limit.hours']) expect(row).toContain(part);
    expect(row).toMatch(/SAR\s?500/);
  });

  it('changes the level and keeps the limits and the version it was read with', async () => {
    const page = await open([SET]);
    await page.type('[data-level="record.update"]', 'automatic', 'change');
    expect(page.sent).toEqual([['put', `${ROOT}/record.update`, {
      undo_seconds: 300, daily_limit: 20, money_cap_minor: 50_000, currency: 'SAR', owned_records_only: true, hours_start: 8, hours_end: 17, time_zone: 'Asia/Riyadh', row_version: 4, level: 'automatic',
    }]]);
  });

  it('goes back to the usual rule', async () => {
    const page = await open([SET]);
    await page.type('[data-level="record.update"]', '', 'change');
    expect(page.sent).toEqual([['delete', `${ROOT}/record.update`]]);
  });

  it('asks before it lets the agent do for good what it asked for until now', async () => {
    const page = await open([entry({ action_id: 'email.send', risk: 'Consequential' })]);
    page.confirm.mockResolvedValueOnce(false);
    await page.type('[data-level="email.send"]', 'automatic', 'change');
    await page.settle();
    expect(page.sent).toEqual([]);
    expect(page.find<HTMLSelectElement>('[data-level="email.send"]').value).toBe('');
    await page.type('[data-level="email.send"]', 'automatic', 'change');
    await page.settle();
    expect(page.sent).toHaveLength(1);
    // What can be undone needs no question.
    page.confirm.mockClear();
  });

  it('offers no level for what always asks', async () => {
    const page = await open([entry({ action_id: 'agent.kill', locked: true })]);
    expect(page.has('[data-locked]')).toBe(true);
    expect(page.has('[data-level]')).toBe(false);
    expect(page.has('[data-limits]')).toBe(false);
  });

  it('changes how long an action waits and how often it may happen', async () => {
    const page = await open([SET]);
    await page.press('[data-limits="record.update"]');
    await page.type('[data-wait]', '3600', 'change');
    await page.type('[data-day]', '');
    await page.submit('#autonomy-limits-form');
    expect(page.sent[0][2]).toMatchObject({ level: 'act_with_undo', undo_seconds: 3600, daily_limit: null, money_cap_minor: 50_000, row_version: 4 });
    expect(page.has('[data-testid="autonomy-limits"]')).toBe(false);
  });

  it('shows what the agent has earned, and takes or leaves it', async () => {
    const page = await open([entry()], [{ id: 'p1', action_id: 'record.update', from_level: null, to_level: 3, agreement: 0.99, cases: 240 }]);
    expect(page.text('[data-proposal="p1"]')).toContain('aiAutonomy.more.step aiAutonomy.more.usual aiAutonomy.levels.act_and_report 99% 240');
    await page.press('[data-allow]');
    await page.press('[data-leave]');
    expect(page.sent).toEqual([['post', 'admin/ai/autonomy/proposals/p1/accept', {}], ['post', 'admin/ai/autonomy/proposals/p1/reject', {}]]);
  });

  it('says so when somebody else changed it first', async () => {
    const page = await open([SET], [], ROOT);
    await page.type('[data-level="record.update"]', 'suggest', 'change');
    await page.settle();
    expect(page.text('[data-failed]')).toContain('words for the error');
    expect(page.find<HTMLSelectElement>('[data-level="record.update"]').value).toBe('act_with_undo');
  });
});
