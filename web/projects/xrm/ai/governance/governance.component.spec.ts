import { apiErrorOf } from '@attome/base';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiGovernanceComponent } from './governance.component';

const RULES = 'admin/ai/write-policies';
const RULE = { id: 'p1', action_id: 'record.update', entity: 'invoice', field: 'total', above: 1000, reason: 'Money', created_at: '2026-10-14T00:00:00Z' };
const FIGURES = {
  days: 30, approvers: [{ approver_id: 'u1', decisions: 20, approved: 19, median_seconds: 2, warning: true }, { approver_id: 'u2', decisions: 1, approved: 0, median_seconds: null, warning: false }],
  backlog: [{ action_type: 'attome-ai/invoke', pending: 3, oldest: null }], rejection_words: [{ word: 'price', count: 4 }],
};

async function open(tab?: string, more: Record<string, unknown> = {}) {
  const stub = adminPage('/api/v1/', {
    [RULES]: [RULE], actions: { items: [{ id: 'record.get', risk: 'Read' }, { id: 'record.update', risk: 'Reversible' }] },
    'admin/approvals/metrics': FIGURES, 'admin/model/agent': [{ id: 'a-1', name: 'Reception' }], ...more,
  });
  return { ...stub, ...await openInTest(AiGovernanceComponent, { tab }) };
}

describe('AI governance', () => {
  it('keeps the tab in the address, the first one without a word', async () => {
    const page = await open('evidence');
    expect(page.has('xrm-ai-evidence')).toBe(true);
    await page.press('[data-tab="approvals"]');
    await page.press('[data-tab="rules"]');
    expect(page.navigate.mock.calls.map(([, more]) => more?.queryParams)).toEqual([{ tab: 'approvals' }, { tab: null }]);
  });
});

describe('AI governance: what a second person approves', () => {
  it('says which change waits, on what and when', async () => {
    const [row] = (await open()).rows('write-rules');
    expect(row).toContain('aiGovernance.above');
    expect(row).toContain('1,000');
    expect(row).toContain('Money');
  });

  it('offers only what changes something, and sends the amount with its record type', async () => {
    const page = await open();
    await page.press('[data-new]');
    page.find('[data-testid="rule-action"]').click();
    await page.settle();
    expect([...document.querySelectorAll('[role="option"]')].map(one => one.getAttribute('data-value'))).toEqual(['record.update']);
    await page.choose('rule-action', 'record.update');
    page.part(TypePickerComponent, '#write-rule-form').value.set('order');
    await page.settle();
    page.part(FieldPickerComponent, '#write-rule-form').value.set('total');
    await page.settle();
    // A field without its amount is half a rule.
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-above]', '1000');
    await page.type('[data-reason]', ' Big orders ');
    await page.submit('#write-rule-form');
    expect(page.sent).toEqual([['post', RULES, { action_id: 'record.update', entity: 'order', field: 'total', above: 1000, reason: 'Big orders' }]]);
    expect(page.has('[data-testid="write-rule"]')).toBe(false);
  });

  it('keeps the form open and says so when there is such a rule', async () => {
    const page = await open(undefined, { [`post ${RULES}`]: throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)) });
    await page.press('[data-new]');
    await page.choose('rule-action', 'record.update');
    await page.submit('#write-rule-form');
    expect(page.sent).toEqual([['post', RULES, { action_id: 'record.update' }]]);
    expect(page.text('[data-testid="write-rule"] [data-failed]')).toContain('aiGovernance.exists');
  });

  it('asks before a rule is removed', async () => {
    const page = await open();
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-remove]');
    expect(page.sent).toEqual([]);
    await page.press('[data-remove]');
    expect(page.sent).toEqual([['delete', `${RULES}/p1`]]);
  });
});

describe('AI governance: how approvals go', () => {
  it('shows who decides, points at who only says yes, and what waits', async () => {
    const page = await open('approvals');
    const rows = page.rows('approvers');
    expect(rows.find(row => row.includes('name of u1'))).toMatch(/95%.*2 sec.*aiGovernance\.tooFast/);
    expect(rows.find(row => row.includes('name of u2'))).toMatch(/0%.*—/);
    expect(rows.find(row => row.includes('name of u2'))).not.toContain('tooFast');
    expect(page.rows('backlog')[0]).toContain('3');
    expect(page.text('[data-words]')).toContain('price 4');
  });

  it('asks again for another time', async () => {
    const page = await open('approvals');
    await page.press('[data-days="90"]');
    expect(page.asked.filter(([path]) => path === 'admin/approvals/metrics').map(([, query]) => query)).toEqual([{ days: 30 }, { days: 90 }]);
  });
});

describe('AI governance: evidence', () => {
  it('saves every page of it as one file, through the last chosen day', async () => {
    const saved: Blob[] = [];
    Object.assign(URL, { createObjectURL: (blob: Blob) => { saved.push(blob); return 'blob:x'; }, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const page = await open('evidence', { 'admin/ai/evidence': { items: [{ id: 'a' }, { id: 'b' }], next_cursor: null } });
    await page.type('[data-from]', '2026-12-01', 'change');
    await page.type('[data-to]', '2026-12-10', 'change');
    await page.choose('evidence-agent', 'a-1');
    await page.submit('xrm-ai-evidence form');
    expect(page.asked.filter(([path]) => path === 'admin/ai/evidence').map(([, query]) => query)).toEqual([{ kind: 'actions', agent: 'a-1', from: '2026-12-01T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' }]);
    expect(saved).toHaveLength(1);
    expect(page.text('[data-done]')).toContain('2');
    click.mockRestore();
  });

  it('saves no file when there was nothing', async () => {
    const save = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: save, revokeObjectURL: vi.fn() });
    const page = await open('evidence', { 'admin/ai/evidence': { items: [], next_cursor: null } });
    await page.press('input[value="generations"]');
    await page.submit('xrm-ai-evidence form');
    expect(page.asked.at(-1)).toEqual(['admin/ai/evidence', { kind: 'generations' }]);
    expect(save).not.toHaveBeenCalled();
  });
});
