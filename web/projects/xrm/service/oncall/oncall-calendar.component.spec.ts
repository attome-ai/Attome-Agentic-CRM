import { TestBed } from '@angular/core/testing';
import { atMinute } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { OncallCalendarComponent } from './oncall-calendar.component';
import { byDay, type OnCallStretch } from './oncall-calendar.service';

const stretch = (start: string, end: string, user: string, via = 'layer', layer: number | null = 0): OnCallStretch => ({
  start, end, user_id: user, user_name: `name-${user}`, via, layer,
});

describe('byDay (H7-T2)', () => {
  it('splits stretches by day, clipped to each day', () => {
    const days = byDay([stretch('2026-11-02T09:00:00Z', '2026-11-03T09:00:00Z', 'u1')],
      ['2026-11-02', '2026-11-03', '2026-11-04'], day => atMinute(day, 0, 'UTC'));
    expect(days.map(d => d.stretches.length)).toEqual([1, 1, 0]);
    expect(days[0].stretches[0].end).toBe('2026-11-03T00:00:00.000Z');
    expect(days[1].stretches[0].start).toBe('2026-11-03T00:00:00.000Z');
    expect(days[1].stretches[0].end).toBe('2026-11-03T09:00:00.000Z');
  });

  // regression: the days were London's, so a night shift in Riyadh stood on two of them.
  it('counts a day from the reader\'s own midnight', () => {
    const night = stretch('2026-11-02T21:00:00Z', '2026-11-03T05:00:00Z', 'u1');
    const days = byDay([night], ['2026-11-02', '2026-11-03'], day => atMinute(day, 0, 'Asia/Riyadh'));
    expect(days.map(d => d.stretches.length)).toEqual([0, 1]);
  });
});

describe('OncallCalendarComponent (H7-T2)', () => {
  function create(list = vi.fn((..._: unknown[]): unknown => of({ data: [{ id: 's1', data: { name: 'Network' } }] }))) {
    const get = vi.fn((path: string, _query?: unknown) => of(path.endsWith('/oncall/pages') ? { items: [] } : { items: [
      stretch('2026-11-02T09:00:00Z', '2026-11-02T18:00:00Z', 'u1'),
      stretch('2026-11-02T18:00:00Z', '2026-11-03T06:00:00Z', 'u9', 'override', null),
    ] }));
    vi.useFakeTimers({ now: new Date('2026-11-04T10:00:00Z'), toFake: ['Date'] });
    TestBed.configureTestingModule({
      imports: [OncallCalendarComponent],
      providers: [...pageProviders({ get }), { provide: EntityService, useValue: { list } }],
    });
    const fixture = TestBed.createComponent(OncallCalendarComponent);
    fixture.detectChanges();
    vi.useRealTimers();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, get };
  }

  it('shows this week of the first schedule and marks who stands in', () => {
    const { el, get } = create();
    expect(get).toHaveBeenCalledWith('/api/v1/service/oncall/schedules/s1/calendar', {
      from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:00.000Z',
    });
    const monday = el.querySelector('[data-day="2026-11-02"]');
    expect(monday?.querySelectorAll('[data-user]').length).toBe(2);
    expect(monday?.querySelector('[data-via="override"]')?.textContent).toContain('name-u9');
    expect(monday?.querySelector('[data-via="override"]')?.textContent).toContain('oncallCalendar.override');
    expect(monday?.textContent).toContain('09:00');
    expect(el.querySelector('[data-day="2026-11-03"] [data-user="u9"]')).not.toBeNull();
    expect(el.querySelector('[data-day="2026-11-05"]')?.textContent).toContain('oncallCalendar.nobody');
  });

  it('moves a week at a time', () => {
    const { page, get } = create();
    page.shift(1);
    expect(get).toHaveBeenLastCalledWith('/api/v1/service/oncall/schedules/s1/calendar', {
      from: '2026-11-08T00:00:00.000Z', to: '2026-11-15T00:00:00.000Z',
    });
    page.shift(-2);
    expect(page.from()).toBe('2026-10-25');
  });

  // regression: a red error stood above controls that could not work.
  it('says only that the app is missing where it is not installed', () => {
    const { el } = create(vi.fn(() => throwError(() => ({ status: 404 }))));
    expect(el.querySelector('[data-testid="app-missing"]')).not.toBeNull();
    expect(el.querySelector('button, select')).toBeNull();
  });
});
