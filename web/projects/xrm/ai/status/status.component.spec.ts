import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { type AiStatus, AiStatusComponent, overall } from './status.component';

const FINE: AiStatus = { generation_model: 'qwen3', model_approved: true, model_cards: [], switched_off: 0, timeline: [] };
const CARD = { id: 'm1', name: 'Qwen 3', version: '8B', approval_status: 'approved', context_window: 32768, max_output_tokens: 4096, knowledge_cutoff: '2026-01-31', description: null };
const OFF = { scope_kind: 'tool', scope_key: 'record.delete', enabled: false, cause: 'manual', reason: 'It removed too much', changed_at: '2026-12-01T10:00:00Z' };
const FIGURES = {
  turns: { started: 120, awaiting: 2, cancelled: 3, failed: 4, completion_rate: 0.9, tokens_completion: 0 },
  tool_calls: { total: { proposed: 30 } }, deflection: { deflection_rate: 0.75 }, feedback: { up_rate: null, coverage: 0.1 },
  handoffs: { total: 5, by_reason: { user_requested: 1, refusal: 3, something_new: 1 } },
};

async function open(status: Partial<AiStatus> = {}, figures: unknown = FIGURES) {
  const stub = adminPage('/api/v1/admin/ai/', { status: { ...FINE, ...status }, 'bot-analytics': figures });
  return { ...stub, ...await openInTest(AiStatusComponent) };
}

describe('AI status', () => {
  it('has one word for the whole of it', () => {
    expect(overall(FINE)).toBe('up');
    expect(overall({ ...FINE, switched_off: 2 })).toBe('degraded');
    expect(overall({ ...FINE, model_approved: false })).toBe('down');
    expect(overall({ ...FINE, generation_model: '' })).toBe('down');
  });

  it('shows the model that answers and what is switched off now', async () => {
    const page = await open({ model_cards: [CARD], switched_off: 1, timeline: [OFF, { ...OFF, scope_key: 'email.send', enabled: true }] });
    expect(page.text('[data-state]')).toContain('aiStatus.states.degraded');
    expect(page.text('[data-model]')).toContain('Qwen 3');
    expect(page.text('[data-model]')).toContain('32,768');
    // Switched on again since: not off now.
    expect(page.rows('switched-off')).toHaveLength(1);
    expect(page.rows('switched-off')[0]).toContain('It removed too much');
  });

  it('says so when there is no model, or one nobody has added', async () => {
    expect((await open({ generation_model: '' })).text('[data-model]')).toContain('aiStatus.noModel');
  });

  it('names a model that is not in the list', async () => {
    expect((await open()).text('[data-model]')).toContain('aiStatus.unlisted qwen3');
  });

  it('shows how conversations went, for another time as well', async () => {
    const page = await open();
    expect(page.text('[data-figure="turns"]')).toContain('120');
    expect(page.text('[data-figure="completed"]')).toContain('90%');
    // Nobody rated anything: no figure instead of a zero.
    expect(page.text('[data-figure="liked"]')).toContain('—');
    // The most frequent first; a reason nobody knows counts as such.
    expect(page.text('[data-reasons]')).toMatch(/refusal.*3.*(user_requested.*1.*unknown.*1|unknown.*1.*user_requested.*1)/);
    await page.press('[data-days="30"]');
    const [first, second] = page.asked.filter(([path]) => path === 'bot-analytics').map(([, query]) => query as { from: string; to: string });
    const days = (window: { from: string; to: string }) => Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000);
    expect([days(first), days(second)]).toEqual([7, 30]);
  });
});
