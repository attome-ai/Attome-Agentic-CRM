import { describe, expect, it } from 'vitest';
import { daysLeft } from './deadline';

const FORMAT = {
  today: () => '2026-12-23',
  // The reader's clock is three hours ahead of UTC.
  dayOf: (value: Date | string | number) => new Date(new Date(value).getTime() + 3 * 3_600_000).toISOString().slice(0, 10),
};
const left = (values: Record<string, unknown>, name = 'due_date', type = 'date') => daysLeft(values, { name, type }, FORMAT);

describe('the days left for a record', () => {
  it('counts to the day something should have happened, and past it', () => {
    expect(left({ due_date: '2027-01-22', status: 'open' })).toBe(30);
    expect(left({ due_date: '2026-12-23', status: 'open' })).toBe(0);
    expect(left({ due_date: '2026-12-20', status: 'open' })).toBe(-3);
  });

  it('takes a day at midnight UTC for that day, and a moment for the day it falls on for the reader', () => {
    expect(left({ expires_on: '2026-12-24T00:00:00Z', status: 'sent' }, 'expires_on', 'date_time')).toBe(1);
    expect(left({ expires_on: '2026-12-24T22:00:00Z', status: 'sent' }, 'expires_on', 'date_time')).toBe(2);
  });

  it('tells nothing of a record that is done, or that does not say where it stands', () => {
    expect(left({ due_date: '2026-12-20', status: 'paid' })).toBeNull();
    expect(left({ close_date: '2026-12-20', stage: 'closed_won' }, 'close_date')).toBeNull();
    expect(left({ due_date: '2026-12-20' })).toBeNull();
  });

  it('tells nothing of a day on which nothing has to happen', () => {
    expect(left({ start_date: '2026-12-20', status: 'open' }, 'start_date')).toBeNull();
    expect(left({ due_date: 'soon', status: 'open' }, 'due_date', 'text')).toBeNull();
    expect(left({ due_date: null, status: 'open' })).toBeNull();
  });
});
