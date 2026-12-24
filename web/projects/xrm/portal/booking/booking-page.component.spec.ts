import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { BookPageComponent } from './booking-page.component';

const SLOT = { start: '2026-11-03T06:00:00Z', end: '2026-11-03T06:30:00Z' };
const PAGE = {
  name: 'Intro call', description: 'Half an hour to get to know each other', duration_minutes: 30, meeting_type: 'video', video_provider: 'teams', location: null,
  slots: [SLOT, { start: '2026-11-05T09:00:00Z', end: '2026-11-05T09:30:00Z' }], complete_until: '2026-12-01T00:00:00Z', bookable_until: '2026-12-01T00:00:00Z',
};
const refused = (status: number, error: string, message = '') => throwError(() => apiErrorOf(status, { error, message }, null));

describe('BookPageComponent (D20-T2)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-01T08:00:00Z') }));
  afterEach(() => vi.useRealTimers());

  async function open(answers: { page?: () => unknown; book?: () => unknown } = {}) {
    const get = vi.fn((path: string, _query?: unknown): unknown =>
      path === '/api/v1/auth/challenge' ? refused(404, 'not_found') : answers.page?.() ?? of(PAGE));
    const post = vi.fn((_path: string, _body: Record<string, unknown>): unknown => answers.book?.() ?? of({ booking_id: 'b1', ...SLOT, manage_token: 'abc.def' }));
    TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(BookPageComponent);
    fixture.componentRef.setInput('slug', 'intro');
    fixture.componentInstance.zone.set('Asia/Riyadh');
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const at = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return {
      fixture, get, post, root, at,
      press: async (id: string) => {
        at(id)?.click();
        await fixture.whenStable();
        await new Promise(done => setTimeout(done));
        await fixture.whenStable();
      },
      write: async (id: string, value: string) => {
        const field = at(id) as HTMLInputElement;
        field.value = value;
        field.dispatchEvent(new Event('input'));
        await fixture.whenStable();
      },
    };
  }

  /** Chooses the first free time and says who is coming. */
  async function filled(answers: Parameters<typeof open>[0] = {}) {
    const page = await open(answers);
    await page.press('times-slot');
    await page.write('book-name', ' Sara ');
    await page.write('book-email', 'sara@example.sa');
    return page;
  }

  it('says what the meeting is, and books the chosen time in the visitor\'s zone and language', async () => {
    const page = await filled();
    const about = page.at('book-type')?.textContent;
    expect(about).toContain('30 mins');
    expect(about).toContain('book.kind.video');
    expect(about).toContain('book.service.teams');
    expect(page.at('book-when')?.textContent).toContain('09:00');

    await page.press('book-submit');
    expect(page.post).toHaveBeenCalledWith('/api/v1/booking/intro', {
      start: SLOT.start, name: 'Sara', email: 'sara@example.sa', phone: null, notes: null, time_zone: 'Asia/Riyadh', language: 'en', captcha_token: undefined,
    });
    expect(page.at('book-done')?.textContent).toContain('09:00');
    expect(page.root.textContent).toContain('book.sent sara@example.sa');
    expect(page.at('book-manage')?.getAttribute('href')).toBe('/book/manage/abc.def');
    expect(page.at('book-form')).toBeNull();
  });

  // regression: the word that somebody was faster vanished together with the form.
  it('says it and shows what is still free when someone booked the time first', async () => {
    const page = await filled({ book: () => refused(409, 'conflict') });
    await page.press('book-submit');
    expect(page.at('book-taken')).not.toBeNull();
    expect(page.at('times-slot')).not.toBeNull();
    expect(page.get.mock.calls.filter(([path]) => path === '/api/v1/booking/intro').length).toBe(2);
    // What was typed is still there for the next time chosen.
    await page.press('times-slot');
    expect(page.at('book-taken')).toBeNull();
    expect((page.at('book-name') as HTMLInputElement).value).toBe(' Sara ');
  });

  it('keeps the time when the address is wrong, and lets the visitor choose another one', async () => {
    const page = await filled({ book: () => refused(422, 'validation', 'email is not an address') });
    await page.press('book-submit');
    expect(page.at('book-form')?.textContent).toContain('book.badEmail');
    await page.press('book-another');
    expect(page.at('book-form')).toBeNull();
    expect(page.at('times-slot')).not.toBeNull();
  });

  it('says when nothing is free, and when there is no such page', async () => {
    const none = await open({ page: () => of({ ...PAGE, slots: [] }) });
    expect(none.at('book-none')).not.toBeNull();
    TestBed.resetTestingModule();
    const missing = await open({ page: () => refused(404, 'not_found') });
    expect(missing.at('book-missing')).not.toBeNull();
  });
});
