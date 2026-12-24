import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BucketKey } from '@attome/xrm/dashboard/data';
import { pageProviders } from '../../../testing/page-providers';
import { DashboardWords, metricTone, nameIn } from './dashboard-words';

describe('the words of a dashboard', () => {
  let words: DashboardWords;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    words = TestBed.inject(DashboardWords);
  });

  const plain = (text: string) => text.replace(/\u00a0/g, ' ');

  it('name a group by what it stands for', () => {
    const name = (key: object, told: string | null = null, by = {}) => words.group(key as BucketKey, told, by).label;
    expect(name({ kind: 'value', value: 'closed_won' }, 'closed_won', { field: { name: 'stage', type: 'choice' } })).toBe('Closed won');
    // The server names a record itself; one it does not name is not shown by its id.
    expect(name({ kind: 'value', value: 'a-1' }, 'Najd Cooling', { field: { name: 'account_ref', type: 'lookup' } })).toBe('Najd Cooling');
    expect(name({ kind: 'null' })).toBe('dashboard.viewer.emptyBucket');
    expect(name({ kind: 'bin', low: 1000, high: 2000 })).toBe('1,000 – 2,000');
  });

  // regression: months stood there as 2026-01, and in the clock of London.
  it('name a stretch of time on the clock it was counted on', () => {
    const riyadh = { kind: 'range', start: '2025-12-31T21:00:00Z', end: '2026-01-31T21:00:00Z' } as BucketKey;
    expect(words.group(riyadh, '2026-01', { stretch: 'month', timeZone: 'Asia/Riyadh' })).toEqual({ label: 'Jan 2026', short: 'Jan 2026', scale: true, date: '2026-01-01' });
  });

  it('write a metric with its unit', () => {
    expect(plain(words.metric(1200, 'SAR'))).toBe('SAR 1,200');
    expect(words.metric(42, '%')).toBe('42%');
    expect(words.metric(3.5, 'days')).toBe('3.5 days');
    expect(words.metric(null, 'SAR')).toBe('—');
  });

  it('name the time a value is for', () => {
    expect(words.period({ period: 'month', period_start: '2026-09-01' })).toBe('Sept 2026');
    expect(words.period({ period: 'year', period_start: '2026-01-01' })).toBe('2026');
    // A business year from July has no short name.
    expect(plain(words.period({ period: 'year', period_start: '2026-07-01' }))).toContain('2027');
    expect(words.period({ period: 'month' })).toBe('');
  });

  it('colour a state only when something was measured', () => {
    expect(['on_track', 'at_risk', 'off_track', 'failed', 'no_data', null].map(metricTone)).toEqual(['good', 'warning', 'danger', 'danger', 'neutral', null]);
  });

  it('name a page in the language of its reader', () => {
    const page = { name: 'Overview', name_ar: 'نظرة عامة' };
    expect([nameIn(page, 'en'), nameIn(page, 'ar'), nameIn({ name: 'Overview', name_ar: null }, 'ar')]).toEqual(['Overview', 'نظرة عامة', 'Overview']);
  });
});
