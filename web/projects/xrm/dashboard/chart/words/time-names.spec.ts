import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { TimeNames, TimeStretch } from './time-names';

describe('what a chart calls a stretch of time', () => {
  let names: TimeNames;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    names = TestBed.inject(TimeNames);
  });

  it.each<[TimeStretch, string, string, string]>([
    ['day', '2026-04-05', '5 Apr 2026', '5 Apr'],
    ['week', '2026-04-05', 'dashboard.chart.week 5 Apr 2026', '5 Apr'],
    ['month', '2026-04-01', 'Apr 2026', 'Apr 2026'],
    ['quarter', '2026-04-01', 'dashboard.chart.quarter 2 2026', 'dashboard.chart.quarter 2 2026'],
    ['year', '2026-01-01', '2026', '2026'],
  ])('names a %s', (stretch, day, label, short) => {
    expect(names.of(day, stretch)).toEqual({ label, short });
  });

  it('names a Hijri month in its own calendar, whatever the reader reads dates in', () => {
    expect(names.of('2026-09-12', 'hijri_month').label).toMatch(/1448/);
    expect(names.of('2026-09-12', 'hijri_month').label).not.toMatch(/2026/);
    expect(names.of('2026-06-16', 'hijri_year').label).toMatch(/1448/);
  });
});
