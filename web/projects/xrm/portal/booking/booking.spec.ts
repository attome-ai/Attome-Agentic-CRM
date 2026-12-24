import { describe, expect, it } from 'vitest';

import { dayIn, groupByDay, meetingTime, timeZones, zoneChoice } from './booking';

const SLOTS = [
  { start: '2026-11-03T06:00:00Z', end: '2026-11-03T06:30:00Z' },
  { start: '2026-11-02T06:30:00Z', end: '2026-11-02T07:00:00Z' },
  { start: '2026-11-02T06:00:00Z', end: '2026-11-02T06:30:00Z' },
];

describe('booking helpers (D20-T2)', () => {
  it('groups slots by the day they start on, in the reader\'s time zone', () => {
    const days = groupByDay(SLOTS, 'en-GB', 'Asia/Riyadh');
    expect(days.map(day => day.key)).toEqual(['2026-11-02', '2026-11-03']);
    expect(days[0].slots.map(slot => slot.label)).toEqual(['09:00', '09:30']);
    expect(days[0].label).toContain('2 November');
    // Late in the evening it is the next day further east.
    const late = { start: '2026-11-02T22:00:00Z', end: '2026-11-02T22:30:00Z' };
    expect(groupByDay([late], 'en-GB', 'Asia/Riyadh')[0].key).toBe('2026-11-03');
    expect(dayIn(new Date(late.start), 'UTC')).toBe('2026-11-02');
  });

  it('writes Arabic days and times in the chosen zone', () => {
    const [day] = groupByDay(SLOTS, 'ar-SA-u-ca-gregory-nu-latn', 'Asia/Riyadh');
    expect(day.slots[0].label).toMatch(/0?9:00/);
    expect(day.label).toContain('نوفمبر');
  });

  it('writes a meeting as one line, and offers zones by their place', () => {
    expect(meetingTime('2026-11-02T06:00:00Z', '2026-11-02T06:30:00Z', 'en-GB', 'Asia/Riyadh')).toMatch(/09:00.* – 09:30/);
    expect(timeZones('Asia/Riyadh', ['Africa/Cairo', 'Asia/Riyadh', 'Europe/London'])).toEqual(['Asia/Riyadh', 'Africa/Cairo', 'Europe/London']);
    expect(zoneChoice('America/Argentina/Buenos_Aires')).toEqual({ value: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires', note: 'America, Argentina' });
    expect(zoneChoice('UTC')).toEqual({ value: 'UTC', label: 'UTC', note: null });
  });
});
