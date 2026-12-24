import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { CalendarManagerComponent } from './calendar-manager.component';

const HOURS = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu'].map(day => [day, [{ start_minute: 480, end_minute: 960 }]]));
const SAUDI = {
  id: 'cal-sa', name: 'Saudi Arabia', name_ar: 'السعودية', country_code: 'SA', parent_calendar_id: null, description: null, tz: 'Asia/Riyadh',
  working_days: Object.keys(HOURS), hours: HOURS, is_default: true, is_active: true, owner_layer: 'project',
};
const BRANCH = { ...SAUDI, id: 'cal-br', name: 'Jeddah shop', name_ar: null, country_code: null, parent_calendar_id: 'cal-sa', working_days: [], hours: {}, is_default: false };
const FITR = { id: 'r-fitr', calendar_id: 'cal-sa', name: 'Eid al-Fitr', name_ar: 'عيد الفطر', needs_sighting: true, owner_layer: 'project', rule: { kind: 'hijri', month: 10, day: 1, span_days: 4 } };
const RAMADAN = {
  id: 's-ram', calendar_id: 'cal-sa', name: 'Ramadan', name_ar: 'رمضان', owner_layer: 'project',
  definition: { start: { kind: 'hijri', month: 9, day: 1, span_days: 1 }, end: { kind: 'hijri', month: 9, day: 30, span_days: 1 }, hours: { sun: [{ start_minute: 600, end_minute: 900 }] } },
};

describe('CalendarManagerComponent (Z12-T13)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-15T09:00:00Z') }));
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

  async function open(id?: string, tab?: string, over: Record<string, unknown> = {}) {
    const answers: Record<string, unknown> = {
      '/api/v1/admin/calendars/cal-sa': { ...SAUDI, current_version: 1, rules: [FITR], seasons: [RAMADAN] },
      '/api/v1/admin/calendars/cal-br': { ...BRANCH, current_version: 1, rules: [], seasons: [] },
      '/api/v1/admin/calendars/cal-sa/holiday-rules/expanded': {
        from_year: 2026, years: 2, rules: [{ rule_id: 'r-fitr', name: 'Eid al-Fitr', needs_sighting: true, error: null, days: ['2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23', '2027-03-09'].map(date => ({ date })) }],
      },
      '/api/v1/admin/calendars/cal-br/holiday-rules/expanded': { from_year: 2026, years: 2, rules: [] },
      '/api/v1/admin/calendars/packs': [{
        code: 'sa', country_code: 'SA', name: 'Saudi Arabia', name_ar: 'السعودية', tz: 'Asia/Riyadh', holidays: ['Eid al-Fitr', 'Founding Day'], source_url: 'https://hrsd.example', reviewed_for_year: 2026,
      }],
      ...over,
    };
    const api = {
      get: vi.fn((path: string, query?: { year?: string }) => of(path === '/api/v1/calendar-sightings'
        ? (query?.year === '2026' ? [{ calendar_id: 'cal-sa', rule_id: 'r-fitr', rule_name: 'Eid al-Fitr', hijri_year: 1447, expected_start: '2026-03-20', confirmed_start: null }] : [])
        : answers[path] ?? [])),
      getAllPages: vi.fn((path: string) => of(path === '/api/v1/admin/calendars' ? [SAUDI, BRANCH] : answers[path] ?? [])),
      post: vi.fn((..._: unknown[]) => of<unknown>({})), patch: vi.fn((path: string, ..._: unknown[]) => of<unknown>(path.endsWith(SAUDI.id) ? SAUDI : BRANCH)), put: vi.fn((..._: unknown[]) => of<unknown>({})), delete: vi.fn((..._: unknown[]) => of<unknown>(null)),
    };
    const confirm = vi.fn(async () => true);
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm } }] });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(CalendarManagerComponent);
    fixture.componentRef.setInput('id', id);
    fixture.componentRef.setInput('tab', tab);
    const page: HTMLElement = fixture.nativeElement;
    document.body.append(page);
    const settle = async (): Promise<void> => { await fixture.whenStable(); fixture.detectChanges(); };
    await settle();
    const click = async (selector: string): Promise<void> => { page.querySelector<HTMLElement>(selector)!.click(); await settle(); };
    const set = async (selector: string, value: string): Promise<void> => {
      const field = page.querySelector<HTMLInputElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event(field.tagName === 'SELECT' || field.type === 'time' ? 'change' : 'input'));
      await settle();
    };
    const submit = async (form: string): Promise<void> => { page.querySelector(form)!.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };
    const rows = (table: string): string[] => [...page.querySelectorAll(`[data-testid="${table}"] tbody tr`)].map(row => (row.textContent ?? '').replace(/\s+/g, ' ').trim());
    return { api, confirm, navigate, page, click, set, submit, rows };
  }

  it('lists the calendars with the week people work, also one that is taken over', async () => {
    const { rows } = await open();
    const [branch, saudi] = rows('calendars');
    expect(saudi).toContain('Saudi Arabia');
    expect(saudi).toContain('Sun – Thu 08:00 – 16:00');
    expect(saudi).toContain('calendarManager.default');
    expect(branch).toContain('Jeddah shop');
    expect(branch).toContain('Sun – Thu 08:00 – 16:00');
  });

  it('shows a calendar\'s next days off, and confirms the one the moon decides', async () => {
    const { api, page, click, set, submit, rows } = await open('cal-sa');
    expect(rows('calendar-days')).toHaveLength(1);
    expect(rows('calendar-days')[0]).toContain('20 Mar 2026 – 23 Mar 2026');
    expect(rows('calendar-days')[0]).toContain('calendarManager.lasting calendarManager.every 1 Shawwal 4 4');
    expect(page.querySelector('[data-due="r-fitr"]')?.textContent).toContain('calendarManager.due Eid al-Fitr 20 Mar 2026');
    await click('[data-due="r-fitr"] button');
    const field = page.querySelector<HTMLInputElement>('[data-sighted]')!;
    expect([field.min, field.value, field.max]).toEqual(['2026-03-17', '2026-03-20', '2026-03-23']);
    await set('[data-sighted]', '2026-03-21');
    await submit('#sighting-form');
    expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/v1/calendar-sightings', { rule_id: 'r-fitr', hijri_year: 1447, confirmed_start: '2026-03-21' });
  });

  it('shows the days off of the calendar it builds on, which are changed there', async () => {
    const { page, rows } = await open('cal-br');
    expect(rows('calendar-days')[0]).toContain('calendarManager.from Saudi Arabia');
    expect(page.querySelector('[data-testid="day-r-fitr"]')).toBeNull();
    expect(page.querySelector('[data-due]')).toBeNull();
  });

  it('adds a day that comes every year, and one with other hours', async () => {
    const { api, page, click, set, submit } = await open('cal-sa');
    await click('[data-add-day]');
    await set('[data-day-name]', 'National Day');
    await set('[data-day-repeats]', 'fixed');
    await set('[data-day-month]', '9');
    await set('[data-day-day]', '23');
    await submit('#day-form');
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/calendars/cal-sa/holiday-rules', { name: 'National Day', name_ar: null, needs_sighting: false, rule: { kind: 'fixed', month: 9, day: 23, span_days: 1 } });
    expect(page.querySelector('#day-form')).toBeNull();

    await click('[data-add-day]');
    await set('[data-day-name]', 'Stocktaking');
    await set('[data-day-date]', '2026-06-30');
    await click('[data-day-partly]');
    await set('[data-day-closes]', '12:30');
    await submit('#day-form');
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/admin/calendars/cal-sa/exceptions', { name: 'Stocktaking', exception_date: '2026-06-30', ranges: [{ start_minute: 540, end_minute: 750 }] });
  });

  it('does not let a new day off take the place of one with the same name', async () => {
    const { api, page, click, set, submit } = await open('cal-sa');
    await click('[data-add-day]');
    await set('[data-day-name]', 'Eid al-Fitr');
    await set('[data-day-date]', '2026-06-30');
    await submit('#day-form');
    expect(page.querySelector('#day-form [role="alert"]')?.textContent).toContain('calendarManager.dayExists');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('asks before a day off is taken out of every year', async () => {
    const { api, confirm, click } = await open('cal-sa');
    await click('[data-testid="day-r-fitr"]');
    await click('[data-remove]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'calendarManager.removeAsk Eid al-Fitr', message: 'calendarManager.removeEvery' }));
    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/calendars/cal-sa/holiday-rules/r-fitr');
  });

  it('keeps the country and each day\'s own hours when a calendar is saved', async () => {
    const { api, page, click, set, submit } = await open('cal-sa');
    await click('[data-edit]');
    await set('[data-calendar-name]', 'Saudi head office');
    await click('[data-day="thu"] [data-more-hours]');
    await set('[data-day="thu"] input[type="time"]:nth-of-type(2)', '12:00');
    await submit('#calendar-form');
    expect(api.patch).toHaveBeenCalledOnce();
    const [path, body] = api.patch.mock.calls[0] as [string, { hours: Record<string, unknown> }];
    expect(path).toBe('/api/v1/admin/calendars/cal-sa');
    expect(body).toMatchObject({ name: 'Saudi head office', country_code: 'SA', working_days: ['sun', 'mon', 'tue', 'wed', 'thu'], is_default: true });
    expect(body.hours['sun']).toEqual([{ start_minute: 480, end_minute: 960 }]);
    expect(body.hours['thu']).toEqual([{ start_minute: 480, end_minute: 720 }, { start_minute: 1020, end_minute: 1200 }]);
    expect(page.querySelector('[data-done]')?.textContent).toContain('calendarManager.saved');
  });

  it('leaves the week to the calendar it builds on', async () => {
    const { api, page, click, submit } = await open('cal-br', 'hours');
    expect(page.querySelector('[data-week]')?.textContent).toContain('Sunday08:00 – 16:00');
    expect(page.textContent).toContain('calendarManager.from Saudi Arabia');
    await click('[data-change-week]');
    expect(page.querySelector<HTMLInputElement>('[data-calendar-borrows]')?.checked).toBe(true);
    await submit('#calendar-form');
    expect(api.patch.mock.calls[0]?.[1]).toMatchObject({ parent_calendar_id: 'cal-sa', working_days: [], hours: {} });
  });

  it('names a season by its days and its hours, and adds one', async () => {
    const { api, click, set, submit, rows } = await open('cal-sa', 'hours');
    expect(rows('calendar-seasons')[0]).toContain('1 Ramadan – 30 Ramadan');
    expect(rows('calendar-seasons')[0]).toContain('Sun 10:00 – 15:00');
    await click('[data-add-season]');
    await set('[data-season-name]', 'Summer');
    await set('[data-season-dates]', 'fixed');
    await set('[data-month="start"]', '7');
    await set('[data-month="end"]', '8');
    await set('[data-day="end"]', '31');
    await click('#season-form [data-day="fri"] input[type="checkbox"]');
    await submit('#season-form');
    const [path, body] = api.post.mock.calls[0] as [string, { definition: { start: unknown; end: unknown; hours: Record<string, unknown> } }];
    expect(path).toBe('/api/v1/admin/calendars/cal-sa/seasons');
    expect(body.definition.start).toEqual({ kind: 'fixed', month: 7, day: 1, span_days: 1 });
    expect(body.definition.end).toEqual({ kind: 'fixed', month: 8, day: 31, span_days: 1 });
    expect(Object.keys(body.definition.hours).sort()).toEqual(['fri', 'mon', 'sun', 'thu', 'tue', 'wed']);
  });

  it('names who works to a calendar, and takes somebody off it', async () => {
    const { api, confirm, page, click, rows } = await open('cal-sa', 'people', {
      '/api/v1/calendar-assignments': [{ subject_type: 'user', subject_id: 'u-1', calendar_id: 'cal-sa', row_version: 0 }, { subject_type: 'team', subject_id: 't-1', calendar_id: 'cal-sa', row_version: 0 }],
    });
    expect(page.querySelector('[data-everybody]')).not.toBeNull();
    expect(rows('calendar-people')).toEqual([expect.stringContaining('name of t-1'), expect.stringContaining('name of u-1')]);
    await click('[data-take-off="u-1"]');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'calendarManager.takeOffAsk name of u-1' }));
    expect(api.delete).toHaveBeenCalledWith('/api/v1/calendar-assignments/user/u-1');
  });

  it('says in plain words why an online calendar was not read', async () => {
    const { api, page, click, set, submit, rows } = await open('cal-sa', 'feeds', {
      '/api/v1/calendar-feeds': [{ id: 'f-1', calendar_id: 'cal-sa', url: 'https://days.example/sa.ics', enabled: true, last_fetched_at: '2026-03-14T02:00:00Z', last_error: 'HTTP 404' }],
    });
    expect(rows('calendar-feeds')[0]).toContain('calendarManager.feedProblem.gone');
    expect(rows('calendar-feeds')[0]).not.toContain('HTTP');
    await click('[data-add-feed]');
    await set('[data-feed-address]', 'https://10.0.0.1/x.ics');
    api.post.mockReturnValueOnce(throwError(() => apiErrorOf(422, { error: 'validation', message: 'the feed URL must reach a public address' }, null)));
    await submit('#feed-form');
    expect(page.querySelector('#feed-form [role="alert"]')?.textContent).toContain('calendarManager.addressRefused');
    await submit('#feed-form');
    expect(api.post).toHaveBeenLastCalledWith('/api/v1/calendar-feeds', { calendar_id: 'cal-sa', url: 'https://10.0.0.1/x.ics', enabled: true });
  });

  it('brings a country up to date and opens its calendar', async () => {
    const { api, navigate, page, click } = await open();
    await click('[data-open-packs]');
    expect(page.querySelector('[data-pack="sa"]')?.textContent).toContain('Eid al-Fitr and Founding Day');
    expect(page.querySelector('[data-pack="sa"] button')?.textContent).toContain('calendarManager.bringUpToDate');
    api.post.mockReturnValueOnce(of({ calendar_id: 'cal-sa', created: false, rules_changed: 2, seasons_changed: 0 }));
    await click('[data-pack="sa"] button');
    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/calendars/packs/sa/apply', {});
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/calendars'], { queryParams: { id: 'cal-sa' } });
  });

  it('says what is in the way when a calendar is still in use', async () => {
    const { api, page, click } = await open('cal-sa');
    api.delete.mockReturnValueOnce(throwError(() => apiErrorOf(409, { error: 'conflict', message: 'the calendar is used by an active SLA policy' }, null)));
    await click('[data-delete]');
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('calendarManager.inUse');
  });
});
