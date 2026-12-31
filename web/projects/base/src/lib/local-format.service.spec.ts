import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTOME_CONFIG } from './config';
import { LangService } from './lang.service';
import { LocalFormat } from './local-format.service';
import { provideAttomeI18n } from './provide';
import { UserPreferencesService } from './user-preferences.service';

/** The invisible marks and hard spaces `Intl` adds, read as plain text. */
const plain = (text: string): string => text.replace(/\u00a0|\u202f/g, ' ').replace(/[\u200e\u200f\u061c]/g, '');

describe('LocalFormat', () => {
  afterEach(() => localStorage.clear());

  function setUp() {
    TestBed.configureTestingModule({
      providers: [{ provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } }, provideAttomeI18n()],
    });
    return { format: TestBed.inject(LocalFormat), prefs: TestBed.inject(UserPreferencesService), lang: TestBed.inject(LangService) };
  }

  it('writes a day with its month in letters', () => {
    const { format } = setUp();
    expect(plain(format.day('2027-04-01'))).toBe('1 Apr 2027');
    expect(format.day(null)).toBe('');
    expect(format.day('not a date')).toBe('');
  });

  // regression: a plain day was read as midnight UTC, so west of Greenwich it showed the day before.
  it('keeps a plain day on its own day in every time zone', () => {
    const { format, prefs } = setUp();
    prefs.setTimezone('America/Los_Angeles');
    expect(plain(format.day('2027-04-01'))).toBe('1 Apr 2027');
    expect(plain(format.moment('2027-04-01'))).toBe('1 Apr 2027');
  });

  it('writes the time in the viewer\'s zone', () => {
    const { format, prefs } = setUp();
    prefs.setTimezone('Asia/Riyadh');
    expect(plain(format.moment('2027-04-01T11:05:00Z'))).toBe('1 Apr 2027, 14:05');
  });

  // regression: a typed time was read on the computer's clock but shown on the viewer's, hours apart.
  it('reads and fills a date and time field on the viewer\'s clock', () => {
    const { format, prefs } = setUp();
    prefs.setTimezone('Asia/Riyadh');
    expect(format.toInput('2027-04-01T21:05:00Z')).toBe('2027-04-02T00:05');
    expect(format.fromInput('2027-04-02T00:05')).toBe('2027-04-01T21:05:00.000Z');
    expect([format.toInput(null), format.toInput('soon')]).toEqual(['', '']);
    expect([format.fromInput(''), format.fromInput('soon'), format.fromInput('2027-04-01T21:05:00Z')]).toEqual([null, null, null]);
  });

  it('lets something last through the chosen day, and shows that day again', () => {
    const { format, prefs } = setUp();
    prefs.setTimezone('Asia/Riyadh');
    expect(format.endOf('2027-04-01')).toBe('2027-04-01T21:00:00.000Z');
    expect(format.lastDay('2027-04-01T21:00:00Z')).toBe('2027-04-01');
    expect([format.endOf(''), format.endOf('soon'), format.lastDay(null)]).toEqual([null, null, '']);
  });

  it('knows the viewer\'s day and its midnight', () => {
    const { format, prefs } = setUp();
    prefs.setTimezone('Asia/Riyadh');
    expect(format.dayOf('2027-04-01T21:30:00Z')).toBe('2027-04-02');
    expect(format.at('2027-04-02').toISOString()).toBe('2027-04-01T21:00:00.000Z');
    expect(plain(format.weekday('2027-04-01'))).toBe('Thu 1 Apr');
    expect(plain(format.shortDay('2027-04-01'))).toBe('1 Apr');
    expect(plain(format.days('2027-04-01', '2027-05-09'))).toBe('1 Apr 2027 \u2013 9 May 2027');
    expect(plain(format.days('2027-04-01', '2027-04-01'))).toBe('1 Apr 2027');
  });

  it('names times, days and months that no time zone moves', async () => {
    const { format, prefs, lang } = setUp();
    prefs.setTimezone('America/Los_Angeles');
    expect([format.clock(540), format.clock(1440)]).toEqual(['09:00', '00:00']);
    expect([format.yearly(9, 23), format.yearly(2, 29)]).toEqual(['23 September', '29 February']);
    expect([format.monthName(5), format.dayName(0), format.dayName(6, true)]).toEqual(['May', 'Sunday', 'Sat']);
    await lang.set('ar');
    prefs.setCalendar('hijri');
    expect(plain(format.yearly(9, 23))).toBe('23 سبتمبر');
  });

  it('writes a length of time in its two largest units', () => {
    const { format } = setUp();
    expect(plain(format.duration(3 * 3_600_000 + 20 * 60_000))).toBe('3 hrs 20 mins');
    expect(plain(format.duration(50 * 3_600_000))).toBe('2 days 2 hrs');
    expect(plain(format.duration(0))).toBe('0 mins');
    expect(format.duration(null)).toBe('');
  });

  it('says how long ago, and the day from a week on', () => {
    const { format } = setUp();
    const now = Date.parse('2027-04-01T12:00:00Z');
    expect(format.ago('2027-04-01T11:55:00Z', now)).toBe('5 minutes ago');
    expect(format.ago('2027-03-31T12:00:00Z', now)).toBe('yesterday');
    expect(plain(format.ago('2027-03-01', now))).toBe('1 Mar 2027');
  });

  it('says how far a day is from today, in the reader\'s language', () => {
    const { format } = setUp();
    expect([30, 1, 0, -1, -3].map(days => plain(format.inDays(days)))).toEqual(['in 30 days', 'tomorrow', 'today', 'yesterday', '3 days ago']);
  });

  it('puts the currency in front and drops decimals that say nothing', () => {
    const { format } = setUp();
    expect(plain(format.money(139000, 'SAR'))).toBe('SAR 139,000');
    expect(plain(format.money(92150.5, 'SAR'))).toBe('SAR 92,150.50');
    expect(plain(format.money(1250.5, 'KWD'))).toBe('KWD 1,250.500');
    expect(plain(format.money(2900, 'SAR', true))).toBe('SAR 2,900.00');
    // regression: a message sold at 0.045 was shown as SAR 0.05, and sold as such.
    expect([plain(format.money('0.045', 'SAR')), plain(format.price('0.045', 'SAR')), plain(format.price(0.1234567, 'SAR'))]).toEqual(['SAR 0.05', 'SAR 0.045', 'SAR 0.123457']);
    expect([plain(format.price(2900, 'SAR')), plain(format.price(2900, 'SAR', true)), plain(format.price(1.5, 'SAR')), format.price('', 'SAR')]).toEqual(['SAR 2,900', 'SAR 2,900.00', 'SAR 1.50', '']);
    expect(plain(format.moneyShort(21_200_000, 'SAR'))).toBe('SAR 21.2M');
    expect(format.money(null, 'SAR')).toBe('');
  });

  it('writes Arabic with one calendar and Western digits until the person chooses otherwise', async () => {
    const { format, prefs, lang } = setUp();
    await lang.set('ar');
    expect(plain(format.day('2027-04-01'))).toBe('1 أبريل 2027');
    expect(plain(format.number(1234))).toBe('1,234');
    prefs.setDigits('arab');
    expect(plain(format.day('2027-04-01'))).toBe('١ أبريل ٢٠٢٧');
    await lang.set('en');
  });

  it('names the other calendar for a tooltip', () => {
    const { format, prefs } = setUp();
    expect(format.otherCalendar('2027-04-01')).toContain('1448');
    prefs.setCalendar('hijri');
    expect(plain(format.otherCalendar('2027-04-01'))).toBe('1 Apr 2027');
  });

  // regression: with both calendars every date said its time twice, and a time alone was given a day.
  it('writes both calendars once each, and adds a day to nothing that has none', async () => {
    const { format, prefs, lang } = setUp();
    prefs.setTimezone('Asia/Riyadh');
    prefs.setCalendar('both');
    expect(plain(format.moment('2027-04-01T11:05:00Z'))).toBe('1 Apr 2027, 14:05 (24 Shawwal 1448)');
    expect(plain(format.shortDay('2027-04-01'))).toBe('1 Apr (24 Shawwal)');
    expect(plain(format.weekday('2027-04-01'))).toBe('Thu 1 Apr (24 Shawwal)');
    expect(plain(format.time('2027-04-01T11:05:00Z'))).toBe('14:05');
    expect(plain(format.month('2027-04-01'))).toBe('Apr 2027');
    prefs.setCalendar('hijri');
    expect(plain(format.moment('2027-04-01T11:05:00Z'))).toBe('24 Shawwal 1448 AH, 14:05');
    expect(plain(format.time('2027-04-01T11:05:00Z'))).toBe('14:05');
    expect(plain(format.month('2027-04-01'))).toBe('Shawwal 1448 AH');
    expect(plain(format.weekday('2027-04-01'))).toBe('Thu 24 Shawwal');
    await lang.set('ar');
    expect(plain(format.moment('2027-04-01T11:05:00Z'))).toBe('24 شوال 1448 هـ، 02:05 م');
    await lang.set('en');
  });

  it('writes a file size in the unit that fits', () => {
    const { format } = setUp();
    expect(format.bytes(812)).toBe('812 B');
    expect(format.bytes(3_400_000)).toBe('3.4 MB');
  });
});
