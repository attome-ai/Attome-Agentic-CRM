import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { AddColumnComponent, columnField } from '@attome/xrm/core/query/parts';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminPage } from '../../testing/admin';
import { testChoice, testField, testLink } from '../../testing/list';
import { openInTest } from '../../testing/page';
import { ReportBuilderComponent } from './report-builder.component';

const FIELDS = [
  testField('name', 'text', { display_name: 'Name' }), testChoice('stage', ['open', 'won', 'lost']), testField('closed_on', 'date', { display_name: 'Closed on' }),
  testField('amount', 'number', { display_name: 'Amount' }), testLink('owner_ref', 'user_account'),
];
const SPEC = { entity: 'deal', select: ['name', 'stage'], where: { kind: 'param', field: 'stage', op: 'eq', param: 'stage' }, page_size: 50 };
const saved = (part: object = {}) => ({
  id: 'r-1', name: 'Deals by stage', access: 'read', runnable: true, parameters: [{ name: 'stage', type: 'text', required: true, default: 'won' }], query_spec: SPEC, ...part,
});
const MONTHS = { groups: [
  { keys: { closed_on: '2026-02-01' }, values: { sum_amount: '250.5' } }, { keys: { closed_on: '2026-01-01' }, values: { sum_amount: 100 } },
  { keys: { closed_on: null }, values: { sum_amount: '350.5' }, rolled_up: ['closed_on'] },
] };

describe('the report builder', () => {
  let prompt: ReturnType<typeof vi.fn>;

  const setUp = (answers: Record<string, unknown> = {}, holds: (right: string) => boolean = () => true) => adminPage('/api/v1/', {
    'queries/shared': [saved()], 'post query/run': { items: [{ name: 'Acme', stage: 'won' }], next_cursor: null }, ...answers,
  }, { holds, providers: [
    { provide: EntityService, useValue: { getSchema: () => of({ id: 't-1', name: 'deal', plural_name: 'Deals', allowed_actions: [], fields: FIELDS }), list: () => of({ items: [], total: 0 }) } },
    { provide: DialogService, useValue: { prompt } },
  ] });
  type Page = Awaited<ReturnType<typeof openInTest<ReportBuilderComponent>>>;
  /** Lets a change rest, so that the report runs again. */
  const rest = async (on: Page) => { vi.advanceTimersByTime(400); await on.settle(); vi.advanceTimersByTime(0); await on.settle(); };
  const runs = (sent: [string, string, unknown?][]) => sent.filter(([, path]) => path === 'query/run').map(([, , body]) => (body as { body: unknown }).body ?? body);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date('2026-12-24T09:00:00Z') });
    prompt = vi.fn(() => Promise.resolve('Won deals'));
  });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  // regression: the record type had to be typed by its code name.
  it('starts with a record type from a list, or a report that is ready', async () => {
    setUp();
    const on = await openInTest(ReportBuilderComponent);
    expect(on.rows('ready-reports')[0]).toContain('Deals by stage');
    expect(on.find('[data-testid="ready-reports"] a').getAttribute('href')).toBe('/xrm/reports/builder?report=r-1');
    on.part(TypePickerComponent).value.set('deal');
    await on.settle();
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toEqual({ type: 'deal' });
  });

  it('runs a list as soon as it has a column', async () => {
    const { sent } = setUp();
    const on = await openInTest(ReportBuilderComponent, { type: 'deal' });
    expect(on.has('[data-testid="nothing-yet"]')).toBe(true);
    on.part(AddColumnComponent).added.emit(columnField(FIELDS[0]));
    await on.settle();
    await rest(on);
    expect(runs(sent)).toEqual([{ spec: { entity: 'deal', select: ['name'], page_size: 50 }, params: {} }]);
    expect(on.rows('report-rows')).toEqual(['Acme']);
  });

  it('adds up by month, in the order of time, with a chart and the total', async () => {
    const { sent } = setUp({ 'post query/run': MONTHS });
    const on = await openInTest(ReportBuilderComponent, { type: 'deal' });
    await on.press('[data-layout="totals"]');
    await on.type('#report-figure', 'sum', 'change');
    await on.type('[data-figure-field]', 'amount', 'change');
    await on.type('#report-down', 'closed_on', 'change');
    await rest(on);
    expect(runs(sent).at(-1)).toEqual({ params: {}, spec: {
      entity: 'deal', group_by: [{ field: 'closed_on', bucket: 'month' }], aggregates: [{ func: 'sum', field: 'amount', alias: 'sum_amount' }], totals: 'rollup',
    } });
    expect([...on.page.querySelectorAll('[data-testid="report-figures"] tbody tr')].map(row => row.textContent?.trim())).toEqual(['Jan 2026100', 'Feb 2026250.5']);
    expect(on.text('[data-testid="report-total"]')).toContain('350.5');
    expect(on.find<HTMLSelectElement>('[data-chart]').value).toBe('line');
    await on.type('[data-chart]', 'none', 'change');
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toEqual({ chart: 'none' });
  });

  it('sets two groups against each other, choices in their own order', async () => {
    const cell = (stage: string | null, owner: string | null, count: number, rolled_up: string[] = []) => ({ keys: { stage, owner_ref: owner }, values: { count }, rolled_up });
    setUp({ 'post query/run': { groups: [
      cell('won', 'u-1', 2), cell('open', 'u-1', 4), cell('won', 'u-2', 1), cell('won', null, 3, ['owner_ref']), cell('open', null, 4, ['owner_ref']),
      cell(null, 'u-1', 6, ['stage']), cell(null, 'u-2', 1, ['stage']), cell(null, null, 7, ['stage', 'owner_ref']),
    ] } });
    const on = await openInTest(ReportBuilderComponent, { type: 'deal' });
    await on.press('[data-layout="cross"]');
    await on.type('#report-down', 'stage', 'change');
    await on.type('#report-across', 'owner_ref', 'change');
    await rest(on);
    const cells = (row: string) => [...on.page.querySelectorAll(`${row} td`)].map(one => one.textContent?.trim());
    expect([...on.page.querySelectorAll('[data-row]')].map(row => row.getAttribute('data-row'))).toEqual(['open', 'won']);
    expect(cells('[data-row="won"]')).toEqual(['2', '1', '3']);
    expect(cells('[data-row="open"]')).toEqual(['4', '—', '4']);
    expect(cells('[data-testid="report-total"]')).toEqual(['6', '1', '7']);
    // A ring cannot show two groups.
    expect(on.has('[data-chart] option[value="donut"]')).toBe(false);
  });

  it('opens a ready report with its usual answers, and runs it again with others', async () => {
    const { sent } = setUp({}, () => false);
    const on = await openInTest(ReportBuilderComponent, { report: 'r-1' });
    await rest(on);
    expect(runs(sent)).toEqual([{ spec: SPEC, params: { stage: 'won' } }]);
    await on.type('#ask-stage', 'lost', 'change');
    await rest(on);
    expect(runs(sent).at(-1)).toEqual({ spec: SPEC, params: { stage: 'lost' } });
    await on.type('#ask-stage', '', 'change');
    expect(on.has('[data-testid="unanswered"]')).toBe(true);
    // Whoever may only look at it finds nothing to change it with.
    for (const button of ['share', 'change', 'save']) expect(on.has(`[data-testid="${button}"]`)).toBe(false);
  });

  it('runs a query of another kind by its id, and offers no settings for it', async () => {
    const { sent } = setUp({ 'queries/shared': [saved({ parameters: [], query_spec: { entity: 'deal', group_by: [{ field: 'stage' }], aggregates: [{ func: 'count', alias: 'n' }], having: { kind: 'compare' } } })], 'post query/run': { groups: [{ keys: { stage: 'won' }, values: { n: 3 } }] } });
    const on = await openInTest(ReportBuilderComponent, { report: 'r-1' });
    await rest(on);
    expect(runs(sent)).toEqual([{ query_id: 'r-1', params: {} }]);
    expect(on.rows('report-rows')).toEqual(['Won3']);
    expect(on.has('[data-testid="change"]')).toBe(false);
  });

  it('says that a report is gone', async () => {
    setUp();
    expect((await openInTest(ReportBuilderComponent, { report: 'r-9' })).page.textContent).toContain('words for the error');
  });

  it('keeps a new report under a name, with what it asks for', async () => {
    const { sent } = setUp({ 'post admin/queries': { id: 'r-2' } });
    const on = await openInTest(ReportBuilderComponent, { type: 'deal' });
    expect(on.find<HTMLButtonElement>('[data-testid="save"]').disabled).toBe(true);
    on.part(AddColumnComponent).added.emit(columnField(FIELDS[0]));
    await on.choose('add-question', 'amount');
    await on.type('#ask-amount', '10', 'change');
    await on.press('[data-testid="save"]');
    expect(sent.find(([, path]) => path === 'admin/queries')?.[2]).toEqual({
      name: 'Won deals', query_spec: { entity: 'deal', select: ['name'], page_size: 50, where: { kind: 'param', field: 'amount', op: 'gte', param: 'amount' } },
      parameters: [{ name: 'amount', type: 'number', required: true, default: 10 }],
    });
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toMatchObject({ report: 'r-2' });
  });

  it('says when somebody has to approve it first', async () => {
    setUp({ 'post admin/queries': { approval_pending: true } });
    const on = await openInTest(ReportBuilderComponent, { type: 'deal' });
    on.part(AddColumnComponent).added.emit(columnField(FIELDS[0]));
    await on.settle();
    await on.press('[data-testid="save"]');
    expect(on.text('[data-done]')).toBe('reportBuilder.pending');
    expect(on.navigate).not.toHaveBeenCalled();
  });

  it('lets whoever may change a report change it, and go back', async () => {
    const { sent } = setUp({ 'queries/shared': [saved({ access: 'edit' })] }, () => false);
    const on = await openInTest(ReportBuilderComponent, { report: 'r-1' });
    await on.press('[data-testid="change"]');
    expect(on.find<HTMLButtonElement>('[data-testid="save"]').disabled).toBe(true);
    await on.press('[data-column="stage"] button');
    await on.press('[data-testid="leave"]');
    await on.press('[data-testid="change"]');
    expect(on.has('[data-column="stage"]')).toBe(true);
    await on.press('[data-column="stage"] button');
    await on.press('[data-testid="save"]');
    expect(sent.find(([verb]) => verb === 'patch')).toEqual(['patch', 'admin/queries/r-1/spec', { query_spec: { ...SPEC, select: ['name'] }, parameters: [{ name: 'stage', type: 'text', required: true, default: 'won' }] }]);
  });

  // regression: sharing began empty each time, so saving it took a report away from everybody who had it.
  it('starts sharing with whoever has it already', async () => {
    const has = { principal_type: 'role', principal_id: 'role-1', access: 'read' };
    const { sent } = setUp({ 'admin/query-shares/r-1': { shares: [has] } });
    const on = await openInTest(ReportBuilderComponent, { report: 'r-1' });
    await on.press('[data-testid="share"]');
    expect(on.find<HTMLButtonElement>('[data-share-save]').disabled).toBe(true);
    await on.type('[data-share="role-1"] select', 'edit', 'change');
    await on.submit('#share-report-form');
    expect(sent.find(([verb]) => verb === 'put')?.slice(0, 3)).toEqual(['put', 'admin/query-shares/r-1', { shares: [{ ...has, access: 'edit' }] }]);
    expect(on.text('[data-done]')).toBe('reportBuilder.share.done');
  });
});
