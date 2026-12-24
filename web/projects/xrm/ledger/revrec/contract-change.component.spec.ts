import { afterEach, describe, expect, it } from 'vitest';
import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { ContractChangeComponent } from './contract-change.component';

const CHANGE = {
  change_id: 'c1', contract_id: 'k1', change_kind: 'amendment', treatment: 'prospective', overridden: false, status: 'previewed',
  obligations: [{ obligation_id: 'o1', recognised: '400', old_total: '600', new_total: '675', lines: [
    { line_id: 'l1', fiscal_period: '2027-05', from: '100', to: '137.5' }, { line_id: 'l2', fiscal_period: '2027-06', from: '100', to: '137.5' },
  ] }],
};

describe('a contract change (F11-T13)', () => {
  const setUp = (change: object = {}, options: Parameters<typeof adminPage>[2] = {}) => adminPage('/api/v1/', {
    'ledger/revrec/changes/c1': { ...CHANGE, ...change }, 'post ledger/revrec/changes/c1/apply': { change_id: 'c1', lines: 2 },
    'post query/execute': { data: { records: [{ id: 'k1', currency: 'SAR', customer_account_ref: 'a-1' }, { id: 'o1', product_ref: 'p-1', kind: 'line' }] } },
  }, options);
  afterEach(() => { document.body.replaceChildren(); });

  // regression: the page read a record nobody wrote and named months "2027-05".
  it('shows every open month before and after, with what is settled already and the total', async () => {
    setUp();
    const on = await openInTest(ContractChangeComponent, { id: 'c1' });
    const rows = [...on.page.querySelectorAll('tbody tr, tfoot tr')].map(row => [...row.children].map(cell => cell.textContent?.replace(/\u00a0/g, ' ').trim()));
    expect(rows).toEqual([
      ['revrecChange.recognised', 'SAR 400.00', 'SAR 400.00', '—'], ['May 2027', 'SAR 100.00', 'SAR 137.50', '+SAR 37.50'], ['Jun 2027', 'SAR 100.00', 'SAR 137.50', '+SAR 37.50'],
      ['revrecChange.total', 'SAR 600.00', 'SAR 675.00', '+SAR 75.00'],
    ]);
    expect(on.text('h1')).toContain('name of a-1');
    expect(on.text('[data-testid="obligation"] h2')).toBe('name of p-1');
  });

  it('applies the change and says how many months it moved', async () => {
    const { all, sent } = setUp();
    const on = await openInTest(ContractChangeComponent, { id: 'c1' });
    all['ledger/revrec/changes/c1'] = { ...CHANGE, status: 'applied' };
    await on.press('[data-testid="apply"]');
    expect(sent.some(([, path]) => path === 'ledger/revrec/changes/c1/apply')).toBe(true);
    expect(on.text('[data-done]')).toContain('revrecChange.applied');
    expect(on.has('[data-testid="apply"]')).toBe(false);
  });

  it('says in plain words that the plan has moved on, and asks before it discards', async () => {
    const { confirm, sent } = setUp({}, { refuse: 'ledger/revrec/changes/c1/apply' });
    const on = await openInTest(ContractChangeComponent, { id: 'c1' });
    await on.press('[data-testid="apply"]');
    expect(on.text('[data-failed]')).toContain('revrecChange.moved');
    confirm.mockResolvedValueOnce(false);
    await on.press('[data-testid="discard"]');
    expect(sent.some(([, path]) => path.endsWith('/discard'))).toBe(false);
    await on.press('[data-testid="discard"]');
    expect(sent.some(([, path]) => path.endsWith('/discard'))).toBe(true);
  });

  it('offers nothing once it is decided, or to whoever may only look', async () => {
    setUp({ status: 'discarded' });
    expect((await openInTest(ContractChangeComponent, { id: 'c1' })).has('[data-testid="apply"]')).toBe(false);
  });

  it('leaves the buttons out for whoever may only look', async () => {
    setUp({}, { holds: () => false });
    const on = await openInTest(ContractChangeComponent, { id: 'c1' });
    expect(on.has('[data-testid="obligation"]')).toBe(true);
    expect(on.has('[data-testid="apply"]')).toBe(false);
  });

  it('says where changes come from when somebody wants to make one here', async () => {
    setUp();
    expect((await openInTest(ContractChangeComponent)).page.textContent).toContain('revrecChange.byHand');
  });
});
