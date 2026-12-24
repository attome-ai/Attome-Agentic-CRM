import { describe, expect, it } from 'vitest';
import { type AdminPageOptions, adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import type { SplitRow, SplitType } from '../team-api';
import { SplitsPanelComponent, typeTotals, unbalancedTypes } from './splits-panel.component';

const REVENUE: SplitType = { id: 't-rev', name: 'Revenue', must_total_100: true };
const OVERLAY: SplitType = { id: 't-ovl', name: 'Overlay', must_total_100: false };

function split(member: string, type: string, percent: string, extra: Partial<SplitRow> = {}): SplitRow {
  return { id: `s-${member}-${type}`, member_ref: member, split_type_ref: type, line_ref: null, percent, ...extra };
}

async function open(rows: SplitRow[], stage = 'proposal', more: Record<string, unknown> = {}, options: AdminPageOptions = {}) {
  const kit = adminPage('/api/v1/', {
    features: { flags: { 'sales.splits': true } }, opportunity_split: { items: rows }, sales_split_type: { items: [REVENUE, OVERLAY] },
    opportunity_team_member: { items: [{ id: 'm1', user_ref: 'u1' }, { id: 'm2', user_ref: 'u2' }] },
    'opportunity/o1': { row_version: 1, data: { stage, currency: 'SAR' } },
    'put sales/opportunities/o1/splits': { opportunity_id: 'o1', splits: [], approval_request_id: stage === 'closed_won' ? 'a1' : null }, ...more,
  }, options);
  return { ...kit, ...await openInTest(SplitsPanelComponent, { recordId: 'o1' }) };
}

describe('the credit for a deal (D7-T7)', () => {
  const ROWS = [split('m1', 't-rev', '70'), split('m2', 't-rev', '30'), split('m2', 't-ovl', '20')];

  it('knows which kinds have to add up to 100%', () => {
    expect(unbalancedTypes(ROWS, [REVENUE, OVERLAY])).toEqual([]);
    const short = [split('m1', 't-rev', '70'), split('m2', 't-rev', '20'), split('m2', 't-ovl', '20')];
    expect(typeTotals(short).get('t-rev|')).toBe(90);
    expect(unbalancedTypes(short, [REVENUE, OVERLAY])).toEqual(['t-rev']);
  });

  it('does not save less than 100%, and says which kind is short', async () => {
    const page = await open(ROWS);
    expect(page.has('[data-testid="splits-save-bar"]')).toBe(false);
    await page.type('[data-split="1"] [data-field="percent"]', '20');
    expect(page.find('[data-type="t-rev"] td').getAttribute('data-tone')).toBe('danger');
    await page.press('[data-testid="splits-panel-save"]');
    expect(page.sent).toEqual([]);
    expect(page.text('[data-failed]')).toContain('Revenue');
    await page.type('[data-split="0"] [data-field="percent"]', '80');
    await page.press('[data-testid="splits-panel-save"]');
    expect(page.sent.at(-1)).toMatchObject(['put', 'sales/opportunities/o1/splits', { splits: [{ member_id: 'm1', percent: '80' }, { member_id: 'm2', percent: '20' }, { member_id: 'm2' }], change_reason: null }]);
  });

  it('asks why the credit of a won deal changes, and leaves it as it was until that is approved', async () => {
    const page = await open(ROWS, 'closed_won');
    await page.press('[data-split="2"] [data-drop]');
    await page.press('[data-testid="splits-panel-save"]');
    expect(page.sent).toEqual([]);
    await page.type('[data-field="reason"]', 'Sara joined late');
    await page.press('[data-testid="splits-panel-save"]');
    expect(page.sent.at(-1)?.[2]).toMatchObject({ change_reason: 'Sara joined late' });
    expect(page.text('[data-done]')).toContain('pendingApproval');
    expect(page.page.querySelectorAll('[data-split]')).toHaveLength(3);
  });

  it('shows amounts only when the server sends them', async () => {
    expect((await open(ROWS)).has('[data-testid="splits-panel-amount"]')).toBe(false);
  });

  it('shows them with their currency, and nothing to change for whoever may not', async () => {
    const page = await open(ROWS.map(row => ({ ...row, amount: '1000.00' })), 'proposal', {}, { holds: () => false });
    expect(page.text('[data-split="0"]')).toBe('name of u1Revenue70%SAR 1,000');
    expect(page.has('select')).toBe(false);
  });

  it('says that the team comes first', async () => {
    expect((await open([], 'proposal', { opportunity_team_member: { items: [] } })).text('base-message')).toContain('nobody');
  });
});
