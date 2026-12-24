import { describe, expect, it } from 'vitest';
import { addDays, atMinute, daysBetween, weekStart } from './days';

describe('days', () => {
  it('moves a day over the ends of months and years', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(daysBetween('2027-01-02', '2026-12-30')).toBe(-3);
  });

  it('starts the week on Sunday', () => {
    expect(weekStart('2026-12-23')).toBe('2026-12-20');
    expect(weekStart('2026-12-20')).toBe('2026-12-20');
    expect(weekStart('2026-12-26')).toBe('2026-12-20');
  });

  it('finds the instant a clock shows in a time zone', () => {
    expect(atMinute('2026-12-23', 0, 'Asia/Riyadh').toISOString()).toBe('2026-12-22T21:00:00.000Z');
    expect(atMinute('2026-12-23', 8 * 60 + 30, 'Asia/Riyadh').toISOString()).toBe('2026-12-23T05:30:00.000Z');
    expect(atMinute('2026-12-23', 0, 'UTC').toISOString()).toBe('2026-12-23T00:00:00.000Z');
  });

  it('follows the clocks when they change', () => {
    // London goes to summer time at 01:00 on 28 March 2027.
    expect(atMinute('2027-03-28', 0, 'Europe/London').toISOString()).toBe('2027-03-28T00:00:00.000Z');
    expect(atMinute('2027-03-28', 12 * 60, 'Europe/London').toISOString()).toBe('2027-03-28T11:00:00.000Z');
  });
});
