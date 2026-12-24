import { TestBed } from '@angular/core/testing';
import { LocalFormat } from '@attome/base';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { scheduleWords } from './schedule-words';
import { type ScheduleItem, SchedulesComponent, quietWindowsOf } from './schedules.component';

const ITEMS: ScheduleItem[] = [
  { kind: 'flow', id: 'd-1:trigger', name: 'Nightly renewals', owner: 'sara', schedule: '0 2 * * *',
    next_run_at: '2026-10-24T02:00:00Z', last_run_at: '2026-10-23T02:00:00Z', last_result: 'started', paused: false, can_pause: true },
  { kind: 'platform', id: 'tag-expiry', name: 'tag-expiry', owner: null, schedule: 'every 86400 s',
    next_run_at: '2026-10-23T12:00:00Z', last_run_at: null, last_result: null, paused: false, can_pause: false },
];

describe('SchedulesComponent', () => {
  async function open() {
    const get = vi.fn((url: string) => of({ items: url.endsWith('/schedules') ? ITEMS : [{ key: 'jobs.quiet_windows', value: [{ start: '08:00', end: '18:00' }] }] }));
    const post = vi.fn((_url: string, _body: unknown) => of({}));
    const put = vi.fn((_url: string, _body: unknown) => of({}));
    TestBed.configureTestingModule({ imports: [SchedulesComponent], providers: pageProviders({ get, post, put }) });
    const fixture = TestBed.createComponent(SchedulesComponent);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    return { page: fixture.nativeElement as HTMLElement, settle, post, put };
  }

  it('names the upkeep in words and lets only flows and reports be paused', async () => {
    const { page, post } = await open();
    const [flow, upkeep] = [...page.querySelectorAll<HTMLElement>('[data-testid="schedules"] tbody tr')];
    expect(flow.textContent).toContain('Nightly renewals');
    expect(flow.textContent).toContain('sara');
    expect(upkeep.textContent).toContain('schedules.every.day 1 1');
    expect(upkeep.textContent).not.toContain('tag-expiry');
    expect(upkeep.querySelector('button')).toBeNull();
    flow.querySelector('button')?.click();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/schedules/flow/d-1%3Atrigger/pause', {});
  });

  it('saves the quiet hours for everybody', async () => {
    const { page, settle, put } = await open();
    const save = page.querySelector<HTMLButtonElement>('[data-testid="quiet-hours"] [type="submit"]');
    expect(save?.disabled).toBe(true);
    page.querySelector<HTMLButtonElement>('[data-testid="quiet-add"]')?.click();
    await settle();
    save?.click();
    await settle();
    expect(put.mock.calls[0][0]).toBe('/api/v1/admin/settings/jobs.quiet_windows');
    expect(put.mock.calls[0][1]).toMatchObject({ scope: 'deployment', value: [{ start: '08:00', end: '18:00' }, { start: '08:00', end: '18:00' }] });
    expect(page.querySelector('[role="status"]')?.textContent).toContain('schedules.quiet.saved');
  });

  it('reads only quiet hours that are times', () => {
    expect(quietWindowsOf([{ start: '23:00', end: '01:00' }, { start: '25:00', end: '01:00' }, 'x', null])).toEqual([{ start: '23:00', end: '01:00' }]);
    expect(quietWindowsOf(null)).toEqual([]);
  });

  it('puts a schedule into words, and leaves a code alone that says more', () => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    const format = TestBed.inject(LocalFormat);
    const lang = { translate: (key: string, values: Record<string, unknown> = {}) => [key.replace('schedules.', ''), ...Object.values(values)].join(' '), intlLocale: () => 'en-GB' };
    const words = (code: string) => scheduleWords(code, lang as never, format);
    expect(words('every 30 s')).toBe('every.second 30 30');
    expect(words('every 900 s')).toBe('every.minute 15 15');
    expect(words('every 120 min')).toBe('every.hour 2 2');
    expect(words('daily at 07:00')).toBe('at every.day 1 1 07:00');
    expect(words('30 9 * * 1-3')).toBe('at onWeekdays every.week 1 1 Monday, Tuesday and Wednesday 09:30');
    expect(words('*/10 * * * *')).toBe('every.minute 10 10');
    expect(words('FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TH')).toBe('onWeekdays every.week 2 2 Sunday and Thursday');
    expect(words('FREQ=MONTHLY;BYMONTHDAY=15,-1')).toBe('onDays every.month 1 1 15 and lastDay');
    for (const special of ['0 9 1 1 *', '0 9-17 * * *', 'FREQ=MONTHLY;BYDAY=-1FR', 'FREQ=DAILY;COUNT=3', 'whenever']) expect(words(special)).toBe(special);
  });
});
