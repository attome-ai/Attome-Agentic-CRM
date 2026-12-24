import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiSpendComponent, type SpendLine, spendState } from './spend.component';

const line = (percent: number, forecast = 0, cap = 100): SpendLine => ({ scope: 'spend_feature', key: 'record.summarize', spent: percent, cap, percent, forecast });

async function open(report: object) {
  const stub = adminPage('/api/v1/', { 'admin/ai/spend': { model: 'gpt-x', priced: true, degrade_at_percent: 80, window_days: 30, lines: [], ...report }, 'admin/model/agent': [{ id: 'a-1', name: 'Reception' }] });
  return { ...stub, ...await openInTest(AiSpendComponent) };
}

describe('AI spend', () => {
  it('tells how a limit stands', () => {
    expect(spendState(line(10, 90), 80)).toBe('ok');
    expect(spendState(line(10, 120), 80)).toBe('ahead');
    expect(spendState(line(80), 80)).toBe('near');
    expect(spendState(line(100), 80)).toBe('over');
    // Without a limit nothing can go over it.
    expect(spendState(line(0, 5, 0), 80)).toBe('ok');
  });

  it('shows what was spent against each limit, agents by name', async () => {
    const page = await open({ lines: [
      { scope: 'spend_deployment', key: '', spent: 30, cap: 100, percent: 30, forecast: 90 },
      { scope: 'spend_feature', key: 'record.summarize', spent: 9, cap: 10, percent: 90, forecast: 27 },
      { scope: 'spend_agent', key: 'a-1', spent: 1, cap: 10, percent: 10, forecast: 27 },
    ] });
    const [all, feature, agent] = ['aiSpend.all', 'aiSpend.feature', 'Reception'].map(what => page.rows('spend').find(row => row.includes(what)) ?? '');
    expect(all).toContain('30.00');
    expect(all).toContain('aiSpend.states.ok');
    expect(feature).toContain('90%');
    expect(feature).toContain('aiSpend.states.near');
    expect(agent).toContain('aiSpend.states.ahead');
    expect(page.has('[data-unpriced]')).toBe(false);
  });

  it('says that nothing is counted while the model has no price', async () => {
    const page = await open({ priced: false });
    expect(page.text('[data-unpriced]')).toContain('gpt-x');
  });
});
