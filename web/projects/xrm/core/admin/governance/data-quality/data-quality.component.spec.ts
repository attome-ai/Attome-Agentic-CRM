import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { BulkJobRunner } from '@attome/xrm/core/entity/shared';
import { DashboardChartComponent } from '@attome/xrm/dashboard/chart';
import { type Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { DataQualityComponent } from './data-quality.component';
import { QualityWords } from './quality-words';

const BASE = '/api/v1/admin/data/quality';
const NOTHING = { items: [], total: 0, name: '', plural_name: '', fields: [], relationships: [] };

const score = (entity_logicalname: string, dimension: string, value: number, counts: [number, number] = [0, 0], period = '2026-12-24') => ({
  id: `${entity_logicalname}-${dimension}-${period}`, entity_logicalname, dimension, score: value, period, pass_count: counts[0], fail_count: counts[1], sample_size: counts[0] + counts[1],
  computed_at: `${period}T06:00:00Z`,
});
const SCORES = [
  score('account', 'overall', 82, [240, 60]), score('account', 'completeness', 90, [180, 20]), score('account', 'uniqueness', 98, [196, 4]), score('account', 'validity', 60, [60, 40]),
  score('contact', 'overall', 65, [130, 70]), score('contact', 'completeness', 100),
];
const TARGET = { entity: 'account', threshold: 90, timeliness_days: 30, issue_sla_days: 3, record_scoring: true, dimension_weights: { completeness: 2 } };
const RULE = { id: 'q-1', entity: 'account', attribute: 'credit_limit', dimension: 'validity', expression: 'credit_limit >= 0', enabled: true, severity: 'warning', weight: 1, row_version: 4 };
const problem = (id: string, over = {}) => ({
  id, entity_logicalname: 'account', record_id: 'r-1', dimension: 'completeness', field_logicalname: 'email', related_record_id: null, status: 'open',
  detected_at: '2026-12-10T08:00:00Z', due_at: '2026-12-17T08:00:00Z', owner_id: 'u-1', accepted_reason: null, ...over,
});
const PROBLEMS = [
  problem('p-1'),
  problem('p-2', { record_id: 'r-2', dimension: 'uniqueness', field_logicalname: '', related_record_id: 'r-3', status: 'in_progress', due_at: '2026-12-30T08:00:00Z' }),
  problem('p-3', { record_id: 'r-4', status: 'accepted', accepted_reason: 'They have none', owner_id: null }),
];

describe('DataQualityComponent (U19, B18)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(address: Record<string, string> = {}, over: Record<string, unknown> = {}) {
    const answers: Record<string, unknown> = {
      [`${BASE}/scores`]: SCORES.filter(one => !address['type'] || one.entity_logicalname === address['type']), [`${BASE}/targets`]: [TARGET], [`${BASE}/rules`]: [RULE],
      [`${BASE}/issues`]: { items: PROBLEMS, total: 3, page: 1, page_size: 50 }, ...over,
    };
    const api = {
      get: vi.fn((path: string, _query?: Record<string, unknown>) => of(answers[path] ?? NOTHING)),
      getAllPages: vi.fn((path: string, _query?: Record<string, unknown>) => of(answers[path] ?? [])),
      post: vi.fn((..._: unknown[]) => of<unknown>({})), put: vi.fn((..._: unknown[]) => of<unknown>({})), patch: vi.fn((..._: unknown[]) => of<unknown>(null)), delete: vi.fn((..._: unknown[]) => of<unknown>(null)),
    };
    const confirm = vi.fn(async (_: { message: string }) => true);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }, { provide: BulkJobRunner, useValue: { poll: (read: () => Observable<unknown>) => read() } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(DataQualityComponent);
    for (const [name, value] of Object.entries(address)) fixture.componentRef.setInput(name, value);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const click = async (selector: string): Promise<void> => { document.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const fill = async (selector: string, value: string): Promise<void> => {
      const field = page.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input'));
      await settle();
    };
    const submit = async (form: string): Promise<void> => { page.querySelector(form)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    const text = (selector: string): string => (page.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rows = (table: string): string[] => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    /** What was asked of the list of problems, the count beside the tab left out. */
    const asked = () => api.get.mock.calls.filter(([path, query]) => path === `${BASE}/issues` && query?.['page_size'] !== 1).at(-1)?.[1];
    return { api, confirm, fixture, navigate, page, click, fill, submit, rows, text, asked, settle };
  }

  it('never writes a score just short of it as 100%', () => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    const words = TestBed.inject(QualityWords);
    expect([words.score(100), words.score(99.97), words.score(99.2), words.score(82.4), words.score(0)]).toEqual(['100%', '99.9%', '99.2%', '82%', '0%']);
  });

  it('counts the problems that wait beside their tab, and keeps tab and record type in the address', async () => {
    const { api, fixture, navigate, page, click, text } = await open({ type: 'account' });
    expect(api.get).toHaveBeenCalledWith(`${BASE}/issues`, { entity: 'account', status: 'open,in_progress', page: 1, page_size: 1 });
    expect(text('[data-tab="problems"]')).toBe('dataQuality.tab.problems 3');
    expect(page.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-tab')).toBe('overview');
    await click('[data-tab="rules"]');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { tab: 'rules', state: null, kind: null, mine: null }, queryParamsHandling: 'merge' }));
    fixture.debugElement.query(By.directive(TypePickerComponent)).componentInstance.value.set('contact');
    await fixture.whenStable();
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { type: 'contact' } }));
  });

  describe('the overview', () => {
    it('lists the record types with the weakest first, each against its own target', async () => {
      const { page, rows, text } = await open();
      const [contact, account] = rows('quality-scores');
      expect(contact).toContain('contact');
      expect(contact).toContain('65%');
      expect(contact).toContain('dataQuality.wanted 70%');
      expect(account).toContain('82%');
      expect(account).toContain('dataQuality.wanted 90%');
      expect(page.querySelectorAll('[data-testid="quality-scores"] base-status')).toHaveLength(2);
      expect(page.querySelector('[data-testid="quality-scores"] tbody a')?.getAttribute('href')).toBe('/xrm/admin/data/quality?type=contact');
      // The mean of all types, and how many of them fall short.
      expect(text('[data-figure="overall"]')).toBe('dataQuality.dimension.overall74%dataQuality.note.below 2 2');
      expect(text('[data-figure="timeliness"]')).toBe('dataQuality.dimension.timeliness—dataQuality.note.types 0 0');
    });

    it('says for one record type what each score counts, and draws the one that is chosen', async () => {
      const history = [score('account', 'overall', 90, [0, 0], '2026-12-23'), score('account', 'overall', 80, [0, 0], '2026-12-20')];
      const { api, fixture, click, text } = await open({ type: 'account' }, { [`${BASE}/scores/history`]: { items: history } });
      expect(text('[data-figure="overall"]')).toContain('dataQuality.wanted 90%');
      expect(text('[data-figure="completeness"]')).toContain('dataQuality.note.completeness 180 200 200');
      expect(text('[data-figure="uniqueness"]')).toContain('dataQuality.note.twice 4 4');
      expect(text('[data-figure="consistency"]')).toBe('dataQuality.dimension.consistency—dataQuality.note.no.consistency');
      const chart = () => fixture.debugElement.query(By.directive(DashboardChartComponent)).componentInstance as DashboardChartComponent;
      // Four days, two scores: a score holds until the next one.
      expect(chart().series()[0].points.map(point => point?.value)).toEqual([80, 80, 80, 90, 90]);
      expect(chart().categories().map(day => day.trackKey)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
      expect(chart().threshold()).toBe(90);
      await click('[data-figure="validity"]');
      expect(api.get).toHaveBeenLastCalledWith(`${BASE}/scores/history`, { entity: 'account', dimension: 'validity', page: 1, page_size: 90 });
      expect(chart().threshold()).toBeNull();
    });

    it('draws no line of one day, and says when nothing was measured', async () => {
      const { page, text } = await open({ type: 'account' }, { [`${BASE}/scores/history`]: { items: [score('account', 'overall', 90)] } });
      expect(page.querySelector('attome-dashboard-chart')).toBeNull();
      expect(text('[data-trend]')).toContain('dataQuality.trendLater');
      TestBed.resetTestingModule();
      expect((await open({ type: 'lead' })).page.textContent).toContain('dataQuality.noneOf lead');
      TestBed.resetTestingModule();
      expect((await open({}, { [`${BASE}/scores`]: [] })).page.textContent).toContain('dataQuality.none');
    });
  });

  describe('the problems', () => {
    it('lists what still has to be solved, with who, until when and why not', async () => {
      const { page, rows, asked } = await open({ tab: 'problems' });
      expect(asked()).toEqual({ status: 'open,in_progress', page: 1, page_size: 50 });
      const [empty, twice, accepted] = rows('quality-problems');
      expect(empty).toContain('name of r-1');
      expect(empty).toContain('dataQuality.problem.missing');
      expect(empty).toContain('name of u-1');
      // regression: a day that has passed says so, unless nobody waits for it.
      expect(page.querySelectorAll('[data-testid="quality-problems"] base-due-day base-status')).toHaveLength(1);
      expect(empty).toContain('17 Dec 2026');
      expect(twice).toContain('dataQuality.problem.twiceWith name of r-3');
      expect(accepted).toContain('dataQuality.state.accepted');
      expect(accepted).toContain('They have none');
    });

    it('asks for other problems through the address', async () => {
      const { navigate, page, click, fill, asked } = await open({ tab: 'problems', type: 'account', state: 'all', kind: 'uniqueness', mine: '1' });
      expect(asked()).toEqual({ entity: 'account', dimension: 'uniqueness', owner_id: 'u-9', page: 1, page_size: 50 });
      expect(page.querySelector<HTMLSelectElement>('[data-show]')!.value).toBe('all');
      await fill('[data-show]', 'accepted');
      expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { state: 'accepted' } }));
      await fill('[data-show]', 'waiting');
      expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { state: null } }));
      await click('[data-mine]');
      expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { mine: null } }));
    });

    it('moves a problem on, says so and lists them again', async () => {
      const { api, page, click, text } = await open({ tab: 'problems' });
      const before = api.get.mock.calls.length;
      await click('[data-testid="quality-problems"] tbody tr:first-child base-menu button');
      expect(page.querySelector('[data-testid="quality-problems"] tbody tr:first-child [data-reopen]')).toBeNull();
      await click('[data-fixed]');
      expect(api.patch).toHaveBeenCalledExactlyOnceWith(`${BASE}/issues/p-1`, { status: 'fixed', accepted_reason: null });
      expect(text('[role="status"]')).toContain('dataQuality.moved.fixed');
      // The list, and the number beside the tab.
      expect(api.get.mock.calls.slice(before).filter(([path]) => path === `${BASE}/issues`)).toHaveLength(2);
    });

    it('asks why before it leaves a record as it is', async () => {
      const { api, page, click, fill, submit, text } = await open({ tab: 'problems' });
      await click('[data-testid="quality-problems"] tbody tr:first-child base-menu button');
      await click('[data-accept]');
      expect(text('[data-testid="problem-accept"]')).toContain('dataQuality.problem.of dataQuality.problem.missing');
      await submit('#problem-accept-form');
      expect(api.patch).not.toHaveBeenCalled();
      await fill('[data-reason]', ' They have no email ');
      api.patch.mockReturnValueOnce(throwError(() => apiErrorOf(403, { error: 'forbidden', message: '…' }, null)));
      await submit('#problem-accept-form');
      expect(text('#problem-accept-form [role="alert"]')).toContain('words for the error');
      await submit('#problem-accept-form');
      expect(api.patch).toHaveBeenLastCalledWith(`${BASE}/issues/p-1`, { status: 'accepted', accepted_reason: 'They have no email' });
      expect(page.querySelector('[data-testid="problem-accept"]')).toBeNull();
    });
  });

  describe('the rules', () => {
    it('turns a rule on and off at once, and shows what the server says', async () => {
      const { api, page, click, text } = await open({ tab: 'rules' });
      const on = () => page.querySelector<HTMLInputElement>('[data-rule-on]')!;
      expect(on().checked).toBe(true);
      api.patch.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'version_conflict', message: '…' }, null)));
      await click('[data-rule-on]');
      expect(api.patch).toHaveBeenLastCalledWith(`${BASE}/rules/q-1`, { enabled: false, row_version: 4 });
      expect(on().checked).toBe(true);
      expect(text('[role="alert"]')).toContain('dataQuality.changedMeanwhile');
      await click('[data-rule-on]');
      expect(text('[role="status"]')).toContain('dataQuality.ruleOffNow');
    });

    it('writes a rule for the record type that is open', async () => {
      const { api, fixture, page, click, submit, text } = await open({ tab: 'rules', type: 'account' });
      await click('[data-rule-new]');
      await submit('#rule-form');
      expect(text('#rule-form [role="alert"]')).toContain('dataQuality.conditionNeeded');
      fixture.debugElement.query(By.directive(ExpressionEditorComponent)).componentInstance.value.set(' end_date >= start_date ');
      await click('#rule-form input[value="consistency"]');
      await submit('#rule-form');
      expect(api.post).toHaveBeenLastCalledWith(`${BASE}/rules`, { entity: 'account', attribute: null, dimension: 'consistency', expression: 'end_date >= start_date' });
      expect(page.querySelector('#rule-form')).toBeNull();
      expect(text('[role="status"]')).toContain('dataQuality.ruleSaved');
    });

    it('changes only the condition of a rule, and asks before it deletes one', async () => {
      const { api, confirm, fixture, page, click, submit } = await open({ tab: 'rules' });
      await click('[data-testid="rule-menu"] button, button[data-testid="rule-menu"]');
      await click('[data-rule-edit]');
      expect(page.querySelector('#rule-form xrm-type-picker')).toBeNull();
      fixture.debugElement.query(By.directive(ExpressionEditorComponent)).componentInstance.value.set('credit_limit > 0');
      await submit('#rule-form');
      expect(api.patch).toHaveBeenLastCalledWith(`${BASE}/rules/q-1`, { expression: 'credit_limit > 0', row_version: 4 });
      confirm.mockResolvedValueOnce(false);
      await click('[data-rule-delete]');
      expect(api.delete).not.toHaveBeenCalled();
      await click('[data-rule-delete]');
      expect(api.delete).toHaveBeenCalledExactlyOnceWith(`${BASE}/rules/q-1`);
    });
  });

  describe('the targets', () => {
    it('shows the standard and what differs from it', async () => {
      const { rows, text } = await open({ tab: 'targets' });
      expect(text('.section-header')).toContain('dataQuality.targetsLead 70% dataQuality.days 7 7');
      expect(rows('quality-targets')[0]).toContain('account90%dataQuality.days 3 3dataQuality.days 30 30');
    });

    it('sends the whole target, with only the weights that are not one', async () => {
      const { api, fixture, page, click, fill, submit } = await open({ tab: 'targets' });
      await click('[data-target-new]');
      fixture.debugElement.query(By.css('#target-form xrm-type-picker')).componentInstance.value.set('contact');
      await fixture.whenStable();
      expect([...page.querySelectorAll<HTMLInputElement>('#target-form input[type="number"]')].map(field => field.value)).toEqual(['70', '7', '', '1', '1', '1', '1', '1']);
      await fill('[data-threshold]', '85.5');
      await fill('[data-weight="timeliness"]', '0');
      await submit('#target-form');
      expect(api.put).toHaveBeenCalledExactlyOnceWith(`${BASE}/targets/contact`, {
        threshold: 85.5, issue_sla_days: 7, timeliness_days: null, record_scoring: false, dimension_weights: { timeliness: 0 },
      });
    });

    it('changes the target a chosen record type has already instead of writing over it unseen', async () => {
      const { api, fixture, page, click, submit } = await open({ tab: 'targets' });
      await click('[data-target-new]');
      fixture.debugElement.query(By.css('#target-form xrm-type-picker')).componentInstance.value.set('account');
      await fixture.whenStable();
      expect(page.querySelector('[data-known]')).not.toBeNull();
      await submit('#target-form');
      expect(api.put).toHaveBeenCalledExactlyOnceWith(`${BASE}/targets/account`, { threshold: 90, issue_sla_days: 3, timeliness_days: 30, record_scoring: true, dimension_weights: { completeness: 2 } });
    });

    it('goes back to the standard after a question', async () => {
      const { api, confirm, click, text } = await open({ tab: 'targets' });
      confirm.mockResolvedValueOnce(false);
      await click('[data-target-standard]');
      expect(api.delete).not.toHaveBeenCalled();
      await click('[data-target-standard]');
      expect(api.delete).toHaveBeenCalledExactlyOnceWith(`${BASE}/targets/account`);
      expect(text('[role="status"]')).toContain('dataQuality.targetGone account');
    });
  });

  describe('the clean-up', () => {
    const PREVIEW = { matched: 3, to_change: 2, unchanged: 1, samples: [{ id: 'r-1', before: { name: 'Acme  ' }, after: { name: 'Acme' } }, { id: 'r-2', before: { name: ' Beta' }, after: { name: 'Beta' } }] };
    const APPLIED = { id: 'b-1', total: 2, matched: 3, unchanged: 1, approval_request_id: null, record_ids: ['r-1', 'r-2'], undo: [{ id: 'r-1', row_version: 2, values: { name: 'Acme  ' } }] };
    const asked = { entity: 'account', attribute: 'name', fix: 'trim_spaces', filters: [{ field: 'name', op: 'is_not_null' }] };

    async function openClean(over: Record<string, unknown> = {}) {
      const opened = await open({ tab: 'cleanup', type: 'account' }, { '/api/v1/account/bulk/b-1': { status: 'completed', succeeded: 2, total: 2 }, ...over });
      opened.fixture.debugElement.query(By.directive(FieldPickerComponent)).componentInstance.value.set('name');
      await opened.settle();
      opened.api.post.mockImplementation((path: unknown) => of(String(path).endsWith('/preview') ? PREVIEW : APPLIED));
      return opened;
    }

    it('needs a record type first', async () => {
      const { page, text } = await open({ tab: 'cleanup' });
      expect(text('#quality-panel')).toContain('dataQuality.cleanTypeFirst');
      expect(page.querySelector('#quality-panel form')).toBeNull();
    });

    it('shows what would change before it changes anything, and can put it back', async () => {
      const { api, page, click, submit, rows, text } = await openClean();
      await submit('#quality-panel form');
      expect(api.post).toHaveBeenLastCalledWith(`${BASE}/fixes/preview`, asked);
      expect(text('[data-clean-counts]')).toBe('dataQuality.toChange 2 2');
      expect(rows('clean-samples')[0]).toContain('name of r-1');
      expect(page.querySelector('[data-testid="clean-samples"] .before')?.textContent).toBe('Acme  ');
      await click('[data-clean-apply]');
      expect(api.post).toHaveBeenLastCalledWith(`${BASE}/fixes/apply`, asked);
      expect(text('[data-clean-done]')).toContain('dataQuality.cleaned 2 2');
      await click('[data-clean-undo]');
      expect(api.post).toHaveBeenLastCalledWith('/api/v1/account/bulk-edit/undo', { undo: APPLIED.undo, quiet: false });
      expect(text('[data-clean-done]')).toBe('dataQuality.putBack 2 2');
    });

    it('forgets the preview as soon as something else is asked for, and names the country of a phone', async () => {
      const { api, page, click, fill, submit } = await openClean();
      await submit('#quality-panel form');
      await click('#quality-panel input[value="phone_e164"]');
      expect(page.querySelector('[data-clean-apply]')).toBeNull();
      await fill('[data-country]', 'AE');
      await submit('#quality-panel form');
      expect(api.post).toHaveBeenLastCalledWith(`${BASE}/fixes/preview`, { ...asked, fix: { fix: 'phone_e164', country: 'AE' } });
    });

    it('says when it waits for approval, when some records stayed as they were, and when there are too many', async () => {
      const { api, submit, click, text } = await openClean({ '/api/v1/account/bulk/b-1': { status: 'completed', succeeded: 1, total: 2 } });
      await submit('#quality-panel form');
      await click('[data-clean-apply]');
      expect(text('[data-clean-done]')).toContain('dataQuality.cleaned 1 1 dataQuality.leftAsIs 1 1');
      await submit('#quality-panel form');
      api.post.mockReturnValueOnce(of({ ...APPLIED, id: null, approval_request_id: 'a-1', undo: [] }));
      await click('[data-clean-apply]');
      expect(text('[data-clean-done]')).toBe('dataQuality.awaitsApproval');
      api.post.mockReturnValueOnce(throwError(() => apiErrorOf(422, { error: 'validation', message: 'more than 500 records match; narrow the filters' }, null)));
      await submit('#quality-panel form');
      expect(text('#quality-panel form [role="alert"]')).toContain('dataQuality.tooMany 500');
    });
  });
});
