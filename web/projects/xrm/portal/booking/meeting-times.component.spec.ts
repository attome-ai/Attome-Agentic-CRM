import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import type { FreeTimes, Slot } from './booking';
import { MeetingTimesComponent } from './meeting-times.component';

const at = (start: string): Slot => ({ start: `${start}:00Z`, end: new Date(Date.parse(`${start}:00Z`) + 1_800_000).toISOString() });
const free = (until: string, ...starts: string[]): FreeTimes => ({
  slots: starts.map(at), complete_until: `${until}T12:00:00Z`, bookable_until: '2026-12-20T12:00:00Z',
});

describe('MeetingTimesComponent (D20-T2)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-01T08:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  async function open(times: FreeTimes, more = vi.fn(() => of(free('2026-12-20')))) {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    const fixture = TestBed.createComponent(MeetingTimesComponent);
    fixture.componentRef.setInput('times', times);
    fixture.componentRef.setInput('more', more);
    fixture.componentRef.setInput('zone', 'Asia/Riyadh');
    const chosen: Slot[] = [];
    fixture.componentInstance.chosen.subscribe(slot => chosen.push(slot));
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const all = (id: string) => [...root.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`)];
    return {
      fixture, more, chosen, root, all,
      text: (id: string) => all(id).map(each => each.textContent.trim()),
      open: () => all('times-day').filter(day => !day.disabled).map(day => day.dataset['day']),
      press: async (id: string, index = 0) => {
        all(id)[index].click();
        await fixture.whenStable();
      },
    };
  }

  it('shows the month of the first free time, and the times of a day', async () => {
    const page = await open(free('2026-12-20', '2026-11-03T06:00', '2026-11-03T06:30', '2026-11-05T09:00'));
    expect(page.text('times-month')).toEqual(['November 2026']);
    expect(page.all('times-day').length).toBe(30);
    expect(page.open()).toEqual(['2026-11-03', '2026-11-05']);
    expect(page.text('times-slot')).toEqual(['09:00', '09:30']);

    page.root.querySelector<HTMLButtonElement>('[data-day="2026-11-05"]')?.click();
    await page.fixture.whenStable();
    expect(page.text('times-of')[0]).toContain('5 November');
    expect(page.text('times-slot')).toEqual(['12:00']);
    await page.press('times-slot');
    expect(page.chosen.map(slot => slot.start)).toEqual(['2026-11-05T09:00:00Z']);
    expect(page.more).not.toHaveBeenCalled();
  });

  it('writes the times in another zone, on the day they fall on there', async () => {
    const page = await open(free('2026-12-20', '2026-11-03T22:00'));
    expect(page.open()).toEqual(['2026-11-04']);
    page.fixture.componentRef.setInput('zone', 'Europe/London');
    await page.fixture.whenStable();
    expect(page.open()).toEqual(['2026-11-03']);
    expect(page.text('times-slot')).toEqual(['22:00']);
  });

  // regression: only the first two hundred times could be booked, later ones were never asked for.
  it('reads the later times of a month when somebody goes on to it', async () => {
    const more = vi.fn()
      .mockReturnValueOnce(of(free('2026-12-01', '2026-11-20T06:00')))
      .mockReturnValueOnce(of(free('2026-12-10', '2026-12-02T06:00')))
      .mockReturnValueOnce(of(free('2026-12-20', '2026-12-15T06:00')));
    const page = await open(free('2026-11-15', '2026-11-03T06:00'), more);
    // November is not read to its end yet.
    expect(more.mock.calls).toEqual([['2026-11-15T12:00:00Z', '2026-12-01T12:00:00.000Z']]);
    expect(page.open()).toEqual(['2026-11-03', '2026-11-20']);
    expect(page.all('times-back')[0].disabled).toBe(true);

    await page.press('times-on');
    expect(page.text('times-month')).toEqual(['December 2026']);
    expect(more.mock.calls.slice(1).map(call => call[0])).toEqual(['2026-12-01T12:00:00Z', '2026-12-10T12:00:00Z']);
    expect(page.open()).toEqual(['2026-12-02', '2026-12-15']);
    // Nothing can be booked after the twentieth.
    expect(page.all('times-on')[0].disabled).toBe(true);
    await page.press('times-back');
    expect(page.text('times-month')).toEqual(['November 2026']);
  });

  it('says when a month has none, and offers to ask again after a failure', async () => {
    const more = vi.fn().mockReturnValueOnce(throwError(() => new Error('offline'))).mockReturnValue(of(free('2026-12-20')));
    const page = await open(free('2026-12-01', '2026-11-03T06:00'), more);
    await page.press('times-on');
    expect(page.root.textContent).toContain('ui.errorHeading');
    page.root.querySelector<HTMLButtonElement>('base-message button')?.click();
    await page.fixture.whenStable();
    expect(page.text('times-none')).toEqual(['book.noneInMonth December 2026']);
  });

  it('does not ask for ever when an answer reaches no further', async () => {
    const more = vi.fn(() => of(free('2026-11-10')));
    await open(free('2026-11-10', '2026-11-03T06:00'), more);
    expect(more).toHaveBeenCalledTimes(1);
  });
});
