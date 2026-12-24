import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { BookManageComponent } from './booking-manage.component';

const BOOKING = { page_name: 'Intro call', slug: 'intro', start: '2026-11-03T06:00:00Z', end: '2026-11-03T06:30:00Z', status: 'booked' };
const MOVED = { start: '2026-11-05T09:00:00Z', end: '2026-11-05T09:30:00Z' };
const TIMES = { slots: [MOVED], complete_until: '2026-12-01T00:00:00Z', bookable_until: '2026-12-01T00:00:00Z' };
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('BookManageComponent (D20-T2)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-01T08:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  async function open(answers: { booking?: () => unknown; times?: () => unknown; post?: (path: string) => unknown; sure?: boolean } = {}) {
    const get = vi.fn((path: string): unknown => (path.endsWith('/times') ? answers.times?.() ?? of(TIMES) : answers.booking?.() ?? of(BOOKING)));
    const post = vi.fn((path: string, _body: Record<string, unknown>): unknown =>
      answers.post?.(path) ?? of(path.endsWith('/cancel') ? { ...BOOKING, status: 'cancelled' } : { ...BOOKING, ...MOVED }));
    const confirm = vi.fn(async () => answers.sure ?? true);
    TestBed.configureTestingModule({ providers: [...pageProviders({ get, post }), { provide: DialogService, useValue: { confirm } }] });
    const fixture = TestBed.createComponent(BookManageComponent);
    fixture.componentRef.setInput('token', 'abc.def');
    fixture.componentInstance.zone.set('Asia/Riyadh');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const at = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { get, post, confirm, root, at, press: async (id: string) => {
      at(id)?.click();
      await fixture.whenStable();
      await fixture.whenStable();
    } };
  }

  it('cancels the meeting, but asks first', async () => {
    const kept = await open({ sure: false });
    expect(kept.at('manage-when')?.textContent).toContain('09:00');
    await kept.press('manage-cancel');
    expect(kept.confirm).toHaveBeenCalled();
    expect(kept.post).not.toHaveBeenCalled();
    TestBed.resetTestingModule();

    const page = await open();
    await page.press('manage-cancel');
    expect(page.post).toHaveBeenCalledWith('/api/v1/booking/manage/abc.def/cancel', { time_zone: 'Asia/Riyadh', language: 'en' });
    expect(page.at('manage-cancelled')?.querySelector('a')?.getAttribute('href')).toBe('/book/intro');
  });

  // regression: it offered the whole team's times, most of which the person the meeting is with was not free for.
  it('moves the meeting to a time the same person is free', async () => {
    const page = await open();
    await page.press('manage-reschedule');
    expect(page.get).toHaveBeenLastCalledWith('/api/v1/booking/manage/abc.def/times');
    await page.press('times-slot');
    expect(page.root.textContent).toContain('book.moveAsk');
    await page.press('manage-move');
    expect(page.post).toHaveBeenCalledWith('/api/v1/booking/manage/abc.def/reschedule', { start: MOVED.start, time_zone: 'Asia/Riyadh', language: 'en' });
    expect(page.at('manage-moved')).not.toBeNull();
    expect(page.at('manage-when')?.textContent).toContain('12:00');
  });

  it('offers the times again when the new one is gone', async () => {
    const page = await open({ post: () => refused(409, 'conflict') });
    await page.press('manage-reschedule');
    await page.press('times-slot');
    await page.press('manage-move');
    expect(page.at('manage-error')?.textContent).toContain('book.taken');
    expect(page.at('times-slot')).not.toBeNull();
    await page.press('manage-keep');
    expect(page.at('manage-reschedule')).not.toBeNull();
  });

  it('offers nothing once the meeting has begun, and shows nobody\'s booking for a wrong link', async () => {
    const over = await open({ booking: () => of({ ...BOOKING, start: '2026-11-01T07:30:00Z' }) });
    expect(over.at('manage-over')).not.toBeNull();
    expect(over.at('manage-cancel')).toBeNull();
    TestBed.resetTestingModule();
    const wrong = await open({ booking: () => refused(404, 'not_found') });
    expect(wrong.at('manage-missing')).not.toBeNull();
    expect(wrong.at('manage-when')).toBeNull();
  });
});
