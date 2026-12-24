import { LiveChannel, apiErrorOf } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MyScheduleComponent } from './my-schedule.component';

const shift = (id: string, start: string, end: string, activity = 'work') => ({ id, start_at: start, end_at: end, activity, booking_id: null, row_version: 1, user_id: 'u-9' });
const offer = (id: string, kind: string, start: string, end: string, group = 'g-1') => ({ id, kind, start_at: start, end_at: end, planning_group_ref: group });

describe('my schedule', () => {
  let records: Record<string, Record<string, unknown>[]>;
  let live: { watch: ReturnType<typeof vi.fn>; records: Subject<unknown>; notifications: Subject<number> };

  const setUp = (answers: Record<string, unknown> = {}, more: Parameters<typeof adminPage>[2] = {}) => adminPage('/api/v1/workforce/', {
    'me/schedule': [shift('b', '2026-11-04T13:00:00Z', '2026-11-04T21:00:00Z'), shift('a', '2026-11-03T12:00:00Z', '2026-11-03T16:00:00Z'), shift('t', '2026-11-05T08:00:00Z', '2026-11-05T09:30:00Z', 'training')],
    ...answers,
  }, { ...more, providers: [
    { provide: QueryService, useValue: { execute: ({ entity }: { entity: string }) => of({ data: { records: records[entity] ?? [] } }) } },
    { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: ['create'], fields: [] }) } },
    { provide: LiveChannel, useValue: live },
  ] });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-03T10:00:00Z') });
    live = { watch: vi.fn(() => () => undefined), records: new Subject(), notifications: new Subject<number>() };
    records = {
      wfm_group_member: [{ planning_group_ref: 'g-1', user_ref: 'u-9' }, { planning_group_ref: 'g-1', user_ref: 'u-2' }],
      wfm_offer: [
        offer('o-1', 'overtime', '2026-11-03T17:00:00Z', '2026-11-03T19:00:00Z'), offer('o-2', 'vto', '2026-11-04T18:00:00Z', '2026-11-04T21:00:00Z'),
        offer('busy', 'overtime', '2026-11-03T13:00:00Z', '2026-11-03T14:00:00Z'), offer('free', 'vto', '2026-11-03T17:00:00Z', '2026-11-03T19:00:00Z'),
        offer('other', 'overtime', '2026-11-03T17:00:00Z', '2026-11-03T19:00:00Z', 'g-2'), offer('gone', 'overtime', '2026-11-02T17:00:00Z', '2026-11-02T19:00:00Z'),
      ],
    };
  });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  it('lists the shifts in time order, today marked', async () => {
    const { asked } = setUp();
    const on = await openInTest(MyScheduleComponent);
    expect(asked.find(([path]) => path === 'me/schedule')?.[1]).toEqual({ from: '2026-11-03', to: '2026-11-16' });
    expect([...on.page.querySelectorAll('[data-shift]')].map(row => row.getAttribute('data-shift'))).toEqual(['a', 'b', 't']);
    expect(on.text('[data-shift="a"]')).toBe('xrm.workforce.when Tue 3 Nov 12:00 – 16:004 hrs ui.today xrm.workforce.give.open');
    // Training is nobody else's to take.
    expect(on.has('[data-give="t"]')).toBe(false);
    expect(on.find('[data-testid="ask-leave"]').getAttribute('href')).toBe('/xrm/entity/leave_request/form');
  });

  it('shows only the offers this person can take', async () => {
    setUp();
    const on = await openInTest(MyScheduleComponent);
    expect([...on.page.querySelectorAll('[data-offer]')].map(row => row.getAttribute('data-offer'))).toEqual(['o-1', 'o-2']);
  });

  it('gives a shift to a colleague of the same group, and says why it has to wait', async () => {
    const { sent } = setUp({ 'post swaps': { swap_id: 'w', status: 'requested', waiting_because: 'rule_breach: max_week' } });
    const on = await openInTest(MyScheduleComponent);
    await on.press('[data-give="b"]');
    await on.choose('give-to', 'u-2');
    records['wfm_swap_request'] = [{ from_assignment_ref: 'b' }];
    await on.submit('#give-shift-form');
    expect(sent).toEqual([['post', 'swaps', { assignment_id: 'b', to_user_id: 'u-2', reason: null }]]);
    expect(on.text('[data-done]')).toBe('xrm.workforce.give.waits xrm.workforce.breaks xrm.workforce.rule.max_week');
    expect(on.has('[data-give="b"]')).toBe(false);
    expect(on.text('[data-shift="b"]')).toContain('xrm.workforce.me.waits');
  });

  it('takes an offer only when asked again, and says when somebody was faster', async () => {
    const { confirm, sent } = setUp({}, { refuse: 'offers/o-1/accept' });
    confirm.mockResolvedValueOnce(false);
    const on = await openInTest(MyScheduleComponent);
    await on.press('[data-accept="o-1"]');
    expect(sent).toEqual([]);
    await on.press('[data-accept="o-1"]');
    expect(sent).toEqual([['post', 'offers/o-1/accept', {}]]);
    expect(on.text('[data-failed]')).toBe('xrm.workforce.me.taken');
  });

  // regression: the page waited for changes of `wfm_assignment`, a record type that does not exist.
  it('reads again when a shift or an offer changes, or a notification arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date('2026-11-03T10:00:00Z') });
    const { asked } = setUp();
    const on = await openInTest(MyScheduleComponent);
    expect(live.watch.mock.calls.map(([entity]) => entity)).toEqual(['wfm_shift_assignment', 'wfm_offer']);
    const before = asked.length;
    live.records.next({ changes: [] });
    live.notifications.next(3);
    vi.advanceTimersByTime(350);
    await on.settle();
    // Both arrived in the same moment: one more reading.
    expect(asked.length).toBe(before + 1);
  });

  it('still shows the shifts to somebody who may not see offers or groups', async () => {
    adminPage('/api/v1/workforce/', { 'me/schedule': [shift('a', '2026-11-03T12:00:00Z', '2026-11-03T16:00:00Z')] }, { providers: [
      { provide: QueryService, useValue: { execute: () => throwError(() => apiErrorOf(403, { error: 'forbidden', message: 'x' }, null)) } },
      { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: [], fields: [] }) } },
      { provide: LiveChannel, useValue: live },
    ] });
    const on = await openInTest(MyScheduleComponent);
    expect(on.has('[data-shift="a"]')).toBe(true);
    expect(on.has('[data-testid="offers"]')).toBe(false);
    expect(on.has('[data-testid="ask-leave"]')).toBe(false);
  });
});
