import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { EntityService, type SaveStep } from '@attome/xrm/core/entity/data';
import { NEVER, type Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { ForecastGridComponent, type ForecastPeriod, type ForecastRow, commitTotal, periodFor } from './forecast-grid.component';

const PERSON = 'user:5d3f0c9e-0000-7000-8000-000000000001';
const LEAD = 'position:5d3f0c9e-0000-7000-8000-000000000002';

function record(id: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { id, entity_id: '', created_at: '', updated_at: '', row_version: 3, data, ...extra };
}
const cell = (id: string, node_key: string, category_ref: string, pipeline_amount: number, adjusted_amount: number | null = null, more: object = {}) =>
  record(id, { node_key, category_ref, pipeline_amount, adjusted_amount, ...more }, node_key === PERSON ? { lookups: { owner_ref: { exists: true, is_active: true, name: 'Sara' } } } : {});

interface Given {
  periods?: Record<string, unknown>[];
  cells?: (period: string) => Observable<unknown>;
  may?: Record<string, string[]>;
  /** What each combined save answers for its second step, in turn; the last one stays. */
  saves?: { status: number; error?: object }[];
  /** The cell as it is read again. */
  now?: object;
}
const page = (data: unknown[], total = data.length) => of({ data, meta: { total, limit: 2000, offset: 0 } });

async function open(given: Given = {}) {
  const cells = given.cells ?? (() => page([
    cell('c1', PERSON, 'commit', 900, 800, { quota: 1000 }),
    cell('c2', PERSON, 'best', 500, null, { quota: 1000 }),
    cell('c3', LEAD, 'commit', 900),
  ]));
  const list = vi.fn((entity: string, params: { filters?: { value: string }[] }) => {
    if (entity === 'forecast_period') return page((given.periods ?? [{ name: 'Q1 2027', status: 'open' }]).map((period, i) => record(`q${i + 1}`, period)));
    if (entity === 'forecast_category') {
      return page([record('commit', { name: 'Commit', counts_in_commit: true }), record('best', { name: 'Best case', counts_in_commit: false })]);
    }
    return cells(params.filters![0].value);
  });
  const saved: SaveStep[][] = [];
  const answers = [...given.saves ?? [{ status: 200 }]];
  const saveTogether = (steps: SaveStep[]) => {
    saved.push(steps);
    const { status, error } = answers.length > 1 ? answers.shift()! : answers[0];
    return of({ results: [
      { ref: 'change', status: status < 400 ? 201 : 424 },
      status < 400 ? { ref: 'cell', status, body: { id: 'c1', row_version: 9 } } : { ref: 'cell', status, error },
    ] });
  };
  const get = vi.fn(() => of(given.now));
  const getSchema = (entity: string) => of({ fields: [], allowed_actions: given.may?.[entity] ?? ['read', 'create', 'update'] });
  TestBed.configureTestingModule({ providers: [
    ...pageProviders({ get: () => of({ items: [] }) }),
    { provide: EntityService, useValue: { list, get, getSchema, saveTogether } },
  ] });
  const at = await openInTest(ForecastGridComponent);
  const change = async (amount: string, reason = '') => {
    await at.press('[data-cell="c1"]');
    await at.type('#fc-amount', amount);
    if (reason) await at.type('[data-testid="fc-reason"]', reason);
    await at.submit('#fc-form');
  };
  return { ...at, list, saved, get, change, commit: () => at.text(`[data-node="${PERSON}"] [data-commit]`), dialog: () => at.has('#fc-form') };
}
const outdated = { status: 409, error: { error: 'version_conflict', message: 'Changed.' } };

describe('ForecastGridComponent (D11-T3)', () => {
  it('shows a row per person with a cell per category and the commit against the target', async () => {
    const at = await open();
    const row = `[data-node="${PERSON}"]`;
    expect(at.text(`${row} th`)).toBe('Sara');
    expect(at.page.querySelectorAll(`${row} [data-cell]`).length).toBe(2);
    expect(at.commit()).toMatch(/800$/);
    expect(at.text(`${row} [data-target]`)).toMatch(/1,000$/);
    expect(at.text(`${row} [data-attainment]`)).toBe('80%');
    // Whoever has others below them comes first.
    expect([...at.page.querySelectorAll('tbody th')].map(name => name.textContent?.trim())).toEqual(['name of 5d3f0c9e-0000-7000-8000-000000000002', 'Sara']);
  });

  // regression: an amount nobody had changed stayed what the deals once came to.
  it('shows what the deals come to, beside an amount somebody changed', async () => {
    const at = await open();
    expect(at.text('[data-cell="c2"]')).toMatch(/500$/);
    expect(at.page.querySelectorAll('.cell-muted').length).toBe(1);
    expect(at.find('[data-cell="c1"]').parentElement!.textContent).toMatch(/forecast\.fromDeals .*900/);
  });

  // regression: the entry about a change stayed although the change itself was refused.
  it('saves a change and why it was made as one, at the version that was read', async () => {
    const at = await open();
    await at.change('950', ' Signed order expected ');
    expect(at.saved).toEqual([[
      { ref: 'change', method: 'create', entity: 'forecast_adjustment', body: {
        cell_ref: 'c1', amount: 950, previous_amount: 800, reason: 'Signed order expected', adjusted_at: expect.any(String), adjusted_by: 'u-9',
      } },
      { ref: 'cell', method: 'update', entity: 'forecast_cell', id: 'c1', if_match: 3, body: { adjusted_amount: 950 } },
    ]]);
    expect(at.dialog()).toBe(false);
    expect(at.commit()).toMatch(/950$/);
    // The next one goes at the version the server answered.
    await at.change('960');
    expect(at.saved[1][1]).toMatchObject({ if_match: 9, body: { adjusted_amount: 960 } });
  });

  it('lets an amount follow the deals again', async () => {
    const at = await open();
    await at.press('[data-cell="c2"]');
    expect(at.has('[data-testid="fc-follow"]')).toBe(false);
    await at.press('[data-testid="fc-change"] footer button');
    await at.press('[data-cell="c1"]');
    await at.press('[data-testid="fc-follow"]');
    expect(at.saved[0].map(step => step.body)).toMatchObject([{ amount: 900, previous_amount: 800, reason: null }, { adjusted_amount: null }]);
    expect(at.commit()).toMatch(/900$/);
  });

  // regression: on a refusal the dialog closed, and what was typed in it was gone.
  it('keeps what was typed when a change is refused', async () => {
    const at = await open({ saves: [{ status: 403, error: { error: 'forbidden', message: 'x' } }] });
    await at.change('950', 'Signed order expected');
    expect(at.text('[data-testid="fc-refused"]')).toBe('words for the error');
    expect(at.find<HTMLInputElement>('#fc-amount').value).toContain('950');
    expect(at.find<HTMLInputElement>('[data-testid="fc-reason"]').value).toBe('Signed order expected');
    expect(at.commit()).toMatch(/800$/);
  });

  it('does not save what is no amount', async () => {
    const at = await open();
    for (const amount of ['', 'about 900']) {
      await at.press('[data-cell="c1"]');
      await at.type('#fc-amount', amount);
      await at.submit('#fc-form');
      expect(at.text('[data-testid="fc-refused"]')).toBe('forecast.noAmount');
      await at.press('[data-testid="fc-change"] footer button');
    }
    expect(at.saved).toEqual([]);
  });

  // regression: the nightly count gave every amount a new version, and the first change of the morning was refused.
  it('saves again where only the count wrote the amount in the meantime', async () => {
    const at = await open({ saves: [outdated, { status: 200 }], now: { ...cell('c1', PERSON, 'commit', 950, 800), row_version: 8 } });
    await at.change('990');
    expect(at.saved.map(steps => steps[1].if_match)).toEqual([3, 8]);
    expect(at.dialog()).toBe(false);
    expect(at.commit()).toMatch(/990$/);
  });

  it('says what somebody else made of an amount, and replaces it only when asked again', async () => {
    const at = await open({ saves: [outdated, { status: 200 }], now: { ...cell('c1', PERSON, 'commit', 900, 700), row_version: 8 } });
    await at.change('990');
    expect(at.saved.length).toBe(1);
    expect(at.text('[data-testid="fc-refused"]')).toMatch(/^forecast\.meanwhile .*700$/);
    expect(at.commit()).toMatch(/700$/);
    await at.submit('#fc-form');
    expect(at.saved[1]).toMatchObject([{ body: { amount: 990, previous_amount: 700 } }, { if_match: 8 }]);
    expect(at.commit()).toMatch(/990$/);
  });

  // regression: amounts were buttons for everybody, and the change was refused after it was typed.
  it('offers a change only to whoever may make it and say why', async () => {
    const narrower: Record<string, string[]>[] = [{ forecast_cell: ['read'] }, { forecast_adjustment: ['read'] }];
    for (const may of narrower) {
      TestBed.resetTestingModule();
      const at = await open({ may });
      expect(at.has('button[data-cell]')).toBe(false);
      expect(at.text('[data-cell="c1"]')).toMatch(/800$/);
    }
  });

  it('only shows a locked period', async () => {
    const at = await open({ periods: [{ name: 'Q4 2026', status: 'locked' }] });
    expect(at.has('button[data-cell]')).toBe(false);
    expect(at.text('[data-cell="c1"]')).toMatch(/800$/);
  });

  // regression: an error of the period before stood above the amounts of the next one.
  it('shows the amounts of the period that is chosen, and never those of another one', async () => {
    const periods = [{ name: 'Q2', status: 'open' }, { name: 'Q1', status: 'open' }, { name: 'Q0', status: 'open' }];
    const at = await open({ periods, cells: period => period === 'q1' ? throwError(() => apiErrorOf(500, {}, null))
      : period === 'q2' ? page([cell('c9', PERSON, 'commit', 70)]) : NEVER });
    expect(at.has('table')).toBe(false);
    expect(at.text('base-message')).toContain('words for the error');
    await at.type('[data-testid="fc-period"]', 'q2', 'change');
    expect(at.commit()).toMatch(/70$/);
    await at.type('[data-testid="fc-period"]', 'q3', 'change');
    expect(at.has('table')).toBe(false);
  });

  it('says so when there are more amounts than it shows', async () => {
    const many = await open({ cells: () => page([cell('c1', PERSON, 'commit', 900)], 2400) });
    expect(many.text('[data-testid="fc-more"]')).toBe('forecast.more 2,000');
    TestBed.resetTestingModule();
    const few = await open();
    expect(few.has('[data-testid="fc-more"]')).toBe(false);
  });

  // regression: without a period the page was only its title.
  it('says that a period is missing and offers to add one', async () => {
    const at = await open({ periods: [] });
    expect(at.text('[data-testid="fc-no-periods"]')).toContain('forecast.noPeriods');
    expect(at.find('[data-testid="fc-no-periods"] a').getAttribute('href')).toBe('/xrm/entity/forecast_period/form');
  });

  it('commits only the categories that count', () => {
    const of_ = (categoryId: string, pipeline: number, adjusted: number | null) => ({ id: categoryId, rowVersion: 1, nodeKey: 'n', owner: null, categoryId, pipeline, adjusted, quota: null });
    const row: ForecastRow = { nodeKey: 'n', label: 'n', team: false, quota: null, cells: { a: of_('a', 7, 10), b: of_('b', 5, null), c: of_('c', 4, null) } };
    expect(commitTotal(row, new Set(['a']))).toBe(10);
    expect(commitTotal(row, new Set(['a', 'c']))).toBe(14);
  });

  // regression: with next year's quarters planned, the page opened the last of them.
  it('begins with the period that today is in', () => {
    const period = (id: string, from: string, to: string, status = 'open'): ForecastPeriod => ({ id, name: id, status, from, to });
    const all = [period('next', '2027-04-01', '2027-06-30'), period('quarter', '2027-01-01', '2027-03-31'), period('month', '2027-02-01', '2027-02-28'), period('old', '2026-10-01', '2026-12-31', 'locked')];
    expect(periodFor(all, '2027-02-10')?.id).toBe('month');
    expect(periodFor(all, '2027-03-10')?.id).toBe('quarter');
    expect(periodFor(all, '2027-07-15')?.id).toBe('next');
    expect(periodFor(all.slice(3), '2027-02-10')?.id).toBe('old');
    expect(periodFor([], '2027-02-10')).toBeNull();
  });
});
