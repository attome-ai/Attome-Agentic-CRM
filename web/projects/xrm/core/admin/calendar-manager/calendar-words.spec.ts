import type { CalendarAdminItem, CalendarFull, CalendarRule } from '@attome/xrm/core/admin/data';
import { describe, expect, it } from 'vitest';

import {
  awaitsMoon, borrowsWeek, calendarBody, chainOf, type DayRule, daysOff, draftOf, longest, minutesOf, NEW_DAY, ruleBody, stretches, typedTime, weekBody, weekOf,
} from './calendar-words';

const NINE = [{ start_minute: 540, end_minute: 1020 }];
const calendar = (id: string, more: Partial<CalendarAdminItem> = {}): CalendarAdminItem => ({
  id, name: id, description: null, tz: 'Asia/Riyadh', working_days: [], hours: {}, is_default: false, is_active: true, owner_layer: 'project', ...more,
});
const rule = (id: string, own: DayRule, sighted = false): CalendarRule =>
  ({ id, calendar_id: 'sa', name: id, name_ar: null, needs_sighting: sighted, owner_layer: 'project', rule: own as never });

describe('the words of a calendar', () => {
  // regression: a saved calendar lost its country, and different hours for each day became one pair of times.
  it('says everything about a calendar again when one thing changes', () => {
    const own = calendar('sa', { country_code: 'SA', working_days: ['sun', 'thu'], hours: { sun: [{ start_minute: 480, end_minute: 720 }, { start_minute: 780, end_minute: 1020 }], thu: NINE } });
    expect(calendarBody(own, { name: 'Riyadh' })).toMatchObject({ name: 'Riyadh', country_code: 'SA', working_days: ['sun', 'thu'], hours: own.hours });
    expect(weekBody(weekOf([own]))).toEqual({ working_days: ['sun', 'thu'], hours: own.hours });
  });

  it('takes the week from the calendar it builds on', () => {
    const country = calendar('sa', { working_days: ['sun', 'mon'], hours: { sun: NINE, mon: NINE } });
    const branch = calendar('branch', { parent_calendar_id: 'sa' });
    const shop = calendar('shop', { parent_calendar_id: 'branch', working_days: ['sun', 'sat'], hours: {} });
    const all = [country, branch, shop];
    expect(chainOf(shop, all).map(one => one.id)).toEqual(['shop', 'branch', 'sa']);
    expect([borrowsWeek(branch), borrowsWeek(shop)]).toEqual([true, false]);
    expect(weekOf(chainOf(branch, all))).toEqual({ sun: NINE, mon: NINE });
    expect(weekOf(chainOf(shop, all))).toEqual({ sun: NINE, sat: [] });
  });

  it('puts neighbouring days together', () => {
    expect(stretches(['2026-03-21', '2026-03-20', '2026-03-22', '2027-03-09'])).toEqual([{ from: '2026-03-20', to: '2026-03-22' }, { from: '2027-03-09', to: '2027-03-09' }]);
  });

  describe('days off', () => {
    const fitr = rule('fitr', { kind: 'hijri', month: 10, day: 1, span_days: 2 }, true);
    const founding = rule('founding', { kind: 'fixed', month: 2, day: 22, span_days: 1 });
    const visit = rule('visit', { kind: 'one_off', date: '2026-01-05', span_days: 2 });
    const source = {
      calendar: { ...calendar('sa'), rules: [fitr, founding, visit], seasons: [] } as unknown as CalendarFull,
      holidays: [{ id: 'h1', calendar_id: 'sa', name: 'From a feed', holiday_date: '2026-09-23' }],
      exceptions: [{ id: 'e1', calendar_id: 'sa', name: 'Half day', exception_date: '2026-04-01', ranges: NINE }],
      expanded: {
        from_year: 2026, years: 2, rules: [
          { rule_id: 'fitr', name: 'fitr', needs_sighting: true, days: ['2026-03-20', '2026-03-21', '2027-03-09', '2027-03-10'].map(date => ({ date })) },
          { rule_id: 'founding', name: 'founding', needs_sighting: false, days: ['2026-02-22', '2027-02-22'].map(date => ({ date })) },
          { rule_id: 'visit', name: 'visit', needs_sighting: false, days: ['2026-01-05', '2026-01-06'].map(date => ({ date })) },
        ],
      },
    };
    const sighting = (confirmed_start: string | null) => [{ calendar_id: 'sa', rule_id: 'fitr', rule_name: 'fitr', hijri_year: 1447, expected_start: '2026-03-20', confirmed_start }];
    const seen = (confirmed: string | null, today: string) => Object.fromEntries(daysOff(source, sighting(confirmed), today).map(day => [day.id, day]));

    it('shows when each comes next, and which are over', () => {
      const days = seen(null, '2026-03-01');
      expect(days['fitr']).toMatchObject({ from: '2026-03-20', to: '2026-03-21', over: false });
      expect(days['founding']).toMatchObject({ from: '2027-02-22', over: false });
      expect(days['visit']).toMatchObject({ from: '2026-01-05', to: '2026-01-06', over: true });
      expect(days['h1']).toMatchObject({ kind: 'holiday', from: '2026-09-23', ranges: [] });
      expect(days['e1']).toMatchObject({ kind: 'exception', ranges: NINE });
    });

    it('moves a sighted holiday to the day that was announced', () => {
      expect(seen('2026-03-21', '2026-03-01')['fitr']).toMatchObject({ from: '2026-03-21', to: '2026-03-22' });
    });

    it('asks for the sighting from two weeks before to three days after', () => {
      const asks = (today: string, confirmed: string | null = null) => awaitsMoon(seen(confirmed, today)['fitr'], today);
      expect([asks('2026-03-05'), asks('2026-03-06'), asks('2026-03-23'), asks('2026-03-25')]).toEqual([false, true, true, false]);
      expect(asks('2026-03-19', '2026-03-20')).toBe(false);
    });
  });

  it('sends each kind of day off with what it needs', () => {
    const base = { ...NEW_DAY, name: ' Eid ', month: 10, day: 1, span: 3, sighting: true };
    expect(ruleBody({ ...base, repeats: 'hijri' })).toEqual({ name: 'Eid', name_ar: null, needs_sighting: true, rule: { kind: 'hijri', month: 10, day: 1, span_days: 3 } });
    expect(ruleBody({ ...base, repeats: 'fixed', span: 40 })).toMatchObject({ needs_sighting: false, rule: { kind: 'fixed', month: 10, day: 1, span_days: 15 } });
    expect(ruleBody({ ...base, repeats: 'nth_weekday', weekday: 'fri', n: -1 }).rule).toEqual({ kind: 'nth_weekday', month: 10, weekday: 'fri', n: -1, span_days: 3 });
    expect(ruleBody({ ...base, repeats: 'one_off', date: '2026-09-23' }).rule).toEqual({ kind: 'one_off', date: '2026-09-23', span_days: 3 });
    expect(ruleBody(draftOf(rule('fitr', { kind: 'hijri', month: 10, day: 1, span_days: 4 }, true)))).toMatchObject({ name: 'fitr', needs_sighting: true, rule: { span_days: 4 } });
  });

  it('knows how long a month can be, and reads a time field', () => {
    expect([longest('fixed', 2), longest('fixed', 4), longest('fixed', 12), longest('hijri', 9)]).toEqual([29, 30, 31, 30]);
    expect([minutesOf('09:30'), minutesOf(''), typedTime(570), typedTime(1440)]).toEqual([570, null, '09:30', '00:00']);
  });
});
