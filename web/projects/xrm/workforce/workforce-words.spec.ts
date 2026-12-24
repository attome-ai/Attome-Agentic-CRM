import { TestBed } from '@angular/core/testing';
import { pageProviders } from '../testing/page-providers';
import { beforeEach, describe, expect, it } from 'vitest';
import { coverageDays } from './workforce-api.service';
import { WorkforceWords, gaps, missingHours } from './workforce-words';

/** A day in half hours: `needed` people from the hour `from` to the hour `to`, `there` of them planned. */
const day = (from: number, to: number, needed: number, there: number) => ({
  day: '2026-11-01',
  requirement: Array.from({ length: 48 }, (_, at) => at >= from * 2 && at < to * 2 ? needed : 0),
  after: Array.from({ length: 48 }, (_, at) => at >= from * 2 && at < to * 2 ? there : 0),
});

describe('what the workforce pages say', () => {
  let words: WorkforceWords;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    words = TestBed.inject(WorkforceWords);
  });

  it('counts the hours that are missing on a day', () => {
    expect(missingHours(day(9, 12, 3, 1))).toBe(6);
    expect(missingHours(day(9, 12, 2, 2))).toBe(0);
    expect(missingHours(day(9, 9, 0, 0))).toBeNull();
  });

  it('joins neighbouring stretches that are short of people', () => {
    const short = day(9, 12, 2, 1);
    short.after[20] = 0;
    short.after[23] = 2;
    expect(gaps(short)).toEqual([{ from: Date.parse('2026-11-01T09:00:00Z'), to: Date.parse('2026-11-01T11:30:00Z'), missing: 2 }]);
  });

  it('takes nothing but days for coverage', () => {
    expect(coverageDays(null)).toEqual([]);
    expect(coverageDays([{ day: '2026-11-01', requirement: [1, 'x'], after: [0] }, null])).toEqual([{ day: '2026-11-01', requirement: [1, 0], after: [0] }]);
  });

  // regression: a refused change of a shift read "rule_breach: max_day, min_rest".
  it('says which rules a change breaks', () => {
    expect(words.reason('rule_breach: max_day, min_rest')).toBe('xrm.workforce.breaks xrm.workforce.rule.max_day and xrm.workforce.rule.min_rest');
    expect(words.reason('to_user_id: not a member of this planning group')).toBe('xrm.workforce.notInGroup');
    expect(words.reason('something else')).toBe('something else');
  });

  it('tells how busy a day is instead of the server’s English sentence', () => {
    const offer = { id: 'o', group: 'g', kind: 'overtime', start: null, end: null, people: 2 };
    expect(words.why({ ...offer, reason: 'Volume is running at 140% of forecast; 2 people short from x to y.' })).toBe('xrm.workforce.offer.demand 140%');
    expect(words.why({ ...offer, reason: 'Asked by the floor manager' })).toBe('Asked by the floor manager');
  });
});
