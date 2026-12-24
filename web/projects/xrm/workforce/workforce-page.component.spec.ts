import { apiErrorOf } from '@attome/base';
import { QueryService } from '@attome/xrm/core/query/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { adminPage } from '../testing/admin';
import { openInTest } from '../testing/page';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkforcePageComponent } from './workforce-page.component';

const NIGHTS = Array.from({ length: 24 }, () => 0);
const DRAFT = { id: 's-1', planning_group_id: 'g-1', period_from: '2026-11-01', period_to: '2026-11-02', status: 'draft', row_version: 4 };
const PUBLISHED = { ...DRAFT, id: 's-0', status: 'published', row_version: 2 };
const SHIFT = { id: 'a-1', user_id: 'u-1', start_at: '2026-11-01T09:00:00Z', end_at: '2026-11-01T17:00:00Z', activity: 'work', booking_id: null, row_version: 7 };
const PLAN = { ...DRAFT, assignments: [SHIFT], coverage: [{ day: '2026-11-01', requirement: NIGHTS.map((_, hour) => hour >= 8 && hour < 12 ? 2 : 0), after: NIGHTS.map((_, hour) => hour >= 9 && hour < 17 ? 1 : 0) }] };

describe('the workforce page', () => {
  let records: Record<string, Record<string, unknown>[]>;
  let groups: () => unknown;

  const setUp = (answers: Record<string, unknown> = {}, more: Parameters<typeof adminPage>[2] = {}) => adminPage('/api/v1/workforce/', {
    schedules: { items: [DRAFT, PUBLISHED] }, 'schedules/s-1': PLAN, 'schedules/s-0': { ...PLAN, ...PUBLISHED }, ...answers,
  }, { ...more, providers: [
    { provide: QueryService, useValue: { execute: ({ entity }: { entity: string }) => entity === 'wfm_planning_group' ? groups() : of({ data: { records: records[entity] ?? [] } }) } },
    { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: ['create'], fields: [] }) } },
  ] });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-03T10:00:00Z') });
    records = {
      wfm_planning_group: [{ id: 'g-1', name: 'Riyadh hotline', intraday_enabled: true }, { id: 'g-2', name: 'Chat team' }],
      wfm_group_member: [{ id: 'm-1', planning_group_ref: 'g-1', user_ref: 'u-1' }, { id: 'm-2', planning_group_ref: 'g-1', user_ref: 'u-2' }],
      wfm_shift_template: [{ id: 't-1', planning_group_ref: 'g-1' }],
    };
    groups = () => of({ data: { records: records['wfm_planning_group'] } });
  });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  it('says that the app is missing, or that there is no group yet', async () => {
    groups = () => throwError(() => apiErrorOf(404, { error: 'not_found', message: 'x' }, null));
    setUp();
    expect((await openInTest(WorkforcePageComponent)).has('[data-testid="app-missing"]')).toBe(true);
  });

  it('starts with a planning group where there is none', async () => {
    records['wfm_planning_group'] = [];
    setUp();
    const on = await openInTest(WorkforcePageComponent);
    expect(on.has('[data-testid="no-groups"] a[href="/xrm/entity/wfm_planning_group/form"]')).toBe(true);
    expect(on.has('[role="tablist"]')).toBe(false);
  });

  // regression: a measure's link led to an address with no page.
  it('opens the group and the tab the address names', async () => {
    const { asked } = setUp({ 'groups/g-2/kpis': { kpis: [] } });
    const on = await openInTest(WorkforcePageComponent, { group: 'g-2', tab: 'kpis' });
    expect(asked.some(([path]) => path === 'groups/g-2/kpis')).toBe(true);
    await on.press('#workforce-swaps');
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toEqual({ tab: 'swaps' });
    await on.type('[data-testid="workforce-group"]', 'g-1', 'change');
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toEqual({ group: 'g-1', schedule: null });
  });

  it('shows who works when, and where people are missing', async () => {
    setUp();
    const on = await openInTest(WorkforcePageComponent);
    expect(on.text('[data-object="s-1"]')).toBe('1 Nov 2026 – 2 Nov 2026Draft');
    expect(on.rows('schedule-grid')).toEqual(['name of u-1 8 hrs09:00 – 17:00']);
    // Two people are needed from 8 to 12, one is there from 9 on: five hours are missing.
    expect(on.text('[data-testid="coverage"]')).toContain('xrm.workforce.grid.short 5 hrs');
    expect(on.text('[data-testid="missing"] ul')).toContain('08:00 – 12:00');
  });

  it('publishes only when asked again, and says which schedule it replaces', async () => {
    const { confirm, sent } = setUp();
    confirm.mockResolvedValueOnce(false);
    const on = await openInTest(WorkforcePageComponent);
    await on.press('[data-testid="publish"]');
    expect(confirm.mock.calls[0][0].message).toContain('xrm.workforce.publish.replaces 1 Nov 2026 – 2 Nov 2026');
    expect(sent).toEqual([]);
    await on.press('[data-testid="publish"]');
    expect(sent).toEqual([['post', 'schedules/s-1/publish', {}]]);
    expect(on.text('[data-done]')).toContain('xrm.workforce.publish.done');
  });

  it('says in words that somebody published it already', async () => {
    setUp({}, { refuse: 'schedules/s-1/publish' });
    const on = await openInTest(WorkforcePageComponent);
    await on.press('[data-testid="publish"]');
    expect(on.text('[data-failed]')).toBe('xrm.workforce.publish.notDraft');
  });

  // regression: a published shift could not be changed at all, the reason it needs was never asked for.
  it('asks for a reason once the schedule is published', async () => {
    const { sent } = setUp({ 'patch assignments/a-1': { ...SHIFT, user_id: 'u-2' } });
    const on = await openInTest(WorkforcePageComponent, { schedule: 's-0' });
    await on.press('[data-shift="a-1"]');
    await on.choose('move-person', 'u-2');
    expect(on.find<HTMLButtonElement>('[data-move="save"]').disabled).toBe(true);
    await on.type('[data-move="reason"]', 'Sara is ill');
    await on.submit('#move-shift-form');
    expect(sent).toEqual([['patch', 'assignments/a-1', { user_id: 'u-2', reason: 'Sara is ill' }, 7]]);
    expect(on.text('[data-done]')).toBe('xrm.workforce.move.done name of u-2 xrm.workforce.when Sun 1 Nov 09:00 – 17:00');
  });

  it('moves a shift in a draft without a reason, and only forwards', async () => {
    const { sent } = setUp({ 'patch assignments/a-1': SHIFT });
    const on = await openInTest(WorkforcePageComponent);
    await on.press('[data-shift="a-1"]');
    expect(on.has('[data-move="reason"]')).toBe(false);
    await on.type('[data-move="end"]', '2026-11-01T08:00');
    await on.submit('#move-shift-form');
    expect(sent).toEqual([]);
    await on.type('[data-move="end"]', '2026-11-01T18:00');
    await on.submit('#move-shift-form');
    expect(sent).toEqual([['patch', 'assignments/a-1', { end_at: '2026-11-01T18:00:00.000Z' }, 7]]);
  });

  it('has a draft made and looks for it until it is there', async () => {
    const { all, sent } = setUp({ schedules: { items: [PUBLISHED] }, 'schedules/s-2': { ...PLAN, id: 's-2' } });
    const on = await openInTest(WorkforcePageComponent);
    await on.press('[data-testid="plan"]');
    // The two weeks from the next Sunday on.
    expect([on.find<HTMLInputElement>('[data-plan="from"]').value, on.find<HTMLInputElement>('[data-plan="to"]').value]).toEqual(['2026-11-08', '2026-11-21']);
    await on.type('[data-plan="to"]', '2026-12-31');
    expect(on.find<HTMLButtonElement>('[data-plan="go"]').disabled).toBe(true);
    await on.type('[data-plan="to"]', '2026-11-14');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-11-03T10:00:00Z') });
    await on.submit('#plan-shifts-form');
    expect(sent).toEqual([['post', 'groups/g-1/schedules/build', { from: '2026-11-08', to: '2026-11-14' }]]);
    expect(on.text('[data-testid="making"]')).toContain('xrm.workforce.plan.making 8 Nov 2026 – 14 Nov 2026');
    all['schedules'] = { items: [{ ...DRAFT, id: 's-2' }, PUBLISHED] };
    vi.advanceTimersByTime(4000);
    await on.settle();
    expect(on.has('[data-testid="making"]')).toBe(false);
    expect(on.text('[data-done]')).toBe('xrm.workforce.plan.ready');
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toEqual({ schedule: 's-2' });
  });

  it('says before a draft is made that it has nothing to be made from', async () => {
    records['wfm_shift_template'] = [];
    setUp();
    const on = await openInTest(WorkforcePageComponent);
    await on.press('[data-testid="plan"]');
    expect(on.find('[data-needs="templates"] a').getAttribute('href')).toBe('/xrm/entity/wfm_shift_template/form?planning_group_ref=g-1');
    expect(on.find<HTMLButtonElement>('[data-plan="go"]').disabled).toBe(true);
  });

  it('leaves out what a person may not do', async () => {
    setUp({}, { holds: () => false });
    const on = await openInTest(WorkforcePageComponent);
    expect(on.rows('schedule-grid')).toHaveLength(1);
    for (const button of ['[data-testid="plan"]', '[data-testid="publish"]', 'button[data-shift]']) expect(on.has(button)).toBe(false);
  });

  it('shows whose shift goes to whom, and decides it', async () => {
    records['wfm_swap_request'] = [{ id: 'w-1', from_assignment_ref: 'a-1', to_user_ref: 'u-2', reason: 'Exam', created_at: '2026-11-03T09:00:00Z' }, { id: 'w-2', from_assignment_ref: 'a-9', to_user_ref: 'u-2' }];
    records['wfm_shift_assignment'] = [{ id: 'a-1', schedule_ref: 's-1', user_ref: 'u-1', start_at: SHIFT.start_at, end_at: SHIFT.end_at }, { id: 'a-9', schedule_ref: 'another group’s' }];
    const { sent } = setUp();
    const on = await openInTest(WorkforcePageComponent, { tab: 'swaps' });
    expect(on.rows('swaps')).toHaveLength(1);
    expect(on.rows('swaps')[0]).toContain('09:00 – 17:00');
    expect(on.rows('swaps')[0]).toContain('name of u-1');
    await on.press('[data-approve="w-1"]');
    expect(sent).toEqual([['post', 'swaps/w-1/decide', { approve: true }]]);
  });

  it('offers what is proposed for this group to its people', async () => {
    const offer = { planning_group_ref: 'g-1', kind: 'overtime', start_at: '2026-11-03T14:00:00Z', end_at: '2026-11-03T16:00:00Z', people: 2, reason: 'Volume is running at 140% of forecast; 2 people short.' };
    records['wfm_offer'] = [{ id: 'o-1', ...offer }, { id: 'o-2', ...offer, planning_group_ref: 'g-2' }];
    setUp({ 'post offers/o-1/send': { offer_id: 'o-1', status: 'sent', told: 3 } });
    const on = await openInTest(WorkforcePageComponent, { tab: 'intraday' });
    expect(on.rows('offers')).toHaveLength(1);
    expect(on.rows('offers')[0]).toContain('xrm.workforce.offer.demand 140%');
    await on.press('[data-send="o-1"]');
    expect(on.text('[data-done]')).toBe('xrm.workforce.offer.sent 3 3');
  });

  it('says why nothing is proposed for a group whose day is not watched', async () => {
    setUp();
    const on = await openInTest(WorkforcePageComponent, { tab: 'intraday', group: 'g-2' });
    expect(on.has('[data-testid="not-watched"] a[href="/xrm/entity/wfm_planning_group/form?id=g-2"]')).toBe(true);
  });

  it('shows who keeps to the schedule right now', async () => {
    setUp({ 'adherence/live': [{ user_id: 'u-1', minute: '', scheduled: 'work', actual: 'on_call', in_adherence: true }, { user_id: 'u-2', minute: '', scheduled: 'work', actual: 'away', in_adherence: false }] });
    const on = await openInTest(WorkforcePageComponent, { tab: 'adherence' });
    expect(on.text('[data-testid="as-planned"]')).toBe('xrm.workforce.live.asPlanned 1 2');
    expect(on.rows('live')[1]).toContain('xrm.workforce.presence.away');
  });

  it('writes measures as what they are, and leads to what is behind them', async () => {
    const measure = (key: string, value: number | null, target: number | null, tab: string) => ({ key, value, target, drill: `/xrm/workforce?group=g-1&tab=${tab}` });
    setUp({ 'groups/g-1/kpis': { kpis: [measure('service_level', null, 80, 'intraday'), measure('occupancy', null, null, 'schedules'), measure('coverage', 75, 100, 'schedules'), measure('overtime', 2.5, null, 'intraday')] } });
    const on = await openInTest(WorkforcePageComponent, { tab: 'kpis' });
    expect(on.has('[data-measure="service_level"]')).toBe(false);
    expect(on.text('[data-measure="occupancy"]')).toBe('xrm.workforce.measure.name.occupancy—xrm.workforce.measure.nothing');
    expect(on.text('[data-measure="coverage"]')).toContain('75%xrm.workforce.measure.target 100%');
    expect(on.text('[data-measure="overtime"]')).toContain('2 hrs 30 mins');
    await on.press('[data-measure="overtime"]');
    expect(on.navigate.mock.calls.at(-1)?.[1]?.queryParams).toEqual({ tab: 'intraday' });
  });
});
