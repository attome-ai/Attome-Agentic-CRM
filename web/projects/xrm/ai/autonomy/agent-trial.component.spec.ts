import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiAgentTrialComponent, type TrialReport } from './agent-trial.component';

const report = (over: Partial<TrialReport> = {}): TrialReport => ({
  same: 38, different: 2, none: 5, pending: 1, agreement: 0.95, min_compared: 30, per_action: [{ action_id: 'record.update', same: 38, different: 2, none: 5, pending: 1 }],
  different_sample: [{ id: 'd1', action_id: 'record.update', args: { values: { priority: 'high' } }, target_entity: 'lead', target_record_id: 'l1', created_at: '2026-12-20T10:00:00Z' }], ...over,
});

async function open(answer: TrialReport) {
  const stub = adminPage('/api/v1/', { 'admin/ai/agents/a1/trial-report': answer, 'ai_agent/a1': { row_version: 6 } });
  return { ...stub, ...await openInTest(AiAgentTrialComponent, { agentId: 'a1' }) };
}

describe('The trial of an agent', () => {
  it('shows how often it would have done the same, and where not', async () => {
    const page = await open(report());
    expect(page.text('[data-figures]')).toContain('95%');
    expect(page.rows('trial-actions')).toHaveLength(1);
    expect(page.text('[data-different]')).toContain('name of l1');
    expect(page.text('[data-different]')).toContain('Priority: high');
  });

  it('goes live after a question, with the agent’s version and the share that is wanted', async () => {
    const page = await open(report());
    await page.type('[data-least]', '95');
    page.confirm.mockResolvedValueOnce(false);
    await page.submit('.live');
    expect(page.sent).toEqual([]);
    await page.submit('.live');
    expect(page.sent).toEqual([['post', 'admin/ai/agents/a1/go-live', { row_version: 6, min_agreement: 0.95 }]]);
    expect(page.text('[data-done]')).toContain('aiTrial.live');
  });

  it('does not go live before enough was compared', async () => {
    const page = await open(report({ same: 20, different: 1 }));
    expect(page.find<HTMLButtonElement>('[data-go-live]').disabled).toBe(true);
    expect(page.text('[data-need]')).toBe('aiTrial.need 30 21');
    await page.submit('.live');
    expect(page.confirm).not.toHaveBeenCalled();
  });

  it('says that it has not been tried', async () => {
    const page = await open(report({ same: 0, different: 0, none: 0, pending: 0, agreement: null, per_action: [], different_sample: [] }));
    expect(page.has('[data-go-live]')).toBe(false);
    expect(page.text('base-message')).toContain('aiTrial.nothing');
  });
});
