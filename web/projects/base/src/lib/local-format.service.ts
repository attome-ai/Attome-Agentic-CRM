import { inject, Injectable, Pipe, PipeTransform } from '@angular/core';
import { CurrencyService, PRICE_DECIMALS, formatAmount } from './currency.service';
import { addDays, atMinute } from './days';
import { LangService } from './lang.service';
import { dateText, localDay, localeTag } from './local-date.pipe';
import { UserPreferencesService } from './user-preferences.service';

/** A value as the server sends it: an instant, a plain day, or nothing. */
export type DateValue = Date | string | number | null | undefined;

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TYPED_MOMENT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * One way to write each kind of value, for every screen: "1 Apr 2027",
 * "1 Apr 2027, 14:05", "SAR 139,000", "21.2M", "3.4 MB". Lists, boards,
 * records and figures all print through it, so the same value never looks
 * different in two places.
 */
@Injectable({ providedIn: 'root' })
export class LocalFormat {
  private readonly lang = inject(LangService);
  private readonly prefs = inject(UserPreferencesService);
  private readonly currency = inject(CurrencyService);

  /** The day alone. A plain `2027-04-01` is that day everywhere, never the evening before. */
  day(value: DateValue): string {
    return this.date(value, { dateStyle: 'medium' });
  }

  /** The day written out, with its weekday: "Tuesday 22 December 2026". */
  fullDay(value: DateValue): string {
    return this.date(value, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  /** The day inside a week or a year that is already named: "Tue 22 Dec". */
  weekday(value: DateValue): string {
    return this.date(value, { weekday: 'short', day: 'numeric', month: 'short' });
  }

  /** The day inside a year that is already named: "22 Dec". */
  shortDay(value: DateValue): string {
    return this.date(value, { day: 'numeric', month: 'short' });
  }

  /**
   * The month of a day, where many months stand side by side: "Mar 2027".
   * What was counted by the months of one calendar is named in that calendar.
   */
  month(value: DateValue, calendar = this.prefs.calendar()): string {
    return this.date(value, { month: 'short', year: 'numeric' }, calendar);
  }

  year(value: DateValue, calendar = this.prefs.calendar()): string {
    return this.date(value, { year: 'numeric' }, calendar);
  }

  /** The first and the last day of a stretch: "20 Dec 2026 – 13 Feb 2027". */
  days(from: string, to: string): string {
    return from === to ? this.day(from) : `${this.day(from)} \u2013 ${this.day(to)}`;
  }

  /** The day it is now for the viewer, `YYYY-MM-DD`. */
  today(): string {
    return this.dayOf(new Date());
  }

  /** The day an instant falls on for the viewer, `YYYY-MM-DD`. */
  dayOf(value: Date | string | number): string {
    return localDay(new Date(value), this.prefs.timezone() ?? undefined);
  }

  /** The instant the viewer's clock shows `minutes` after midnight on `day`. */
  at(day: string, minutes = 0): Date {
    return atMinute(day, minutes, this.prefs.timezone());
  }

  /** The moment a chosen last day is over; null while none is chosen. */
  endOf(day: string | null | undefined): string | null {
    return day && DAY_ONLY.test(day) ? this.at(addDays(day, 1)).toISOString() : null;
  }

  /** The last day before something ends, `YYYY-MM-DD`: for what `endOf` made, the day that was chosen. Empty without an end. */
  lastDay(end: string | null | undefined): string {
    return end ? this.dayOf(Date.parse(end) - 1) : '';
  }

  /** A moment as a `datetime-local` field holds it, on the viewer's clock: `2027-04-01T14:05`. */
  toInput(value: DateValue): string {
    const at = value === null || value === undefined || value === '' ? NaN : new Date(value).getTime();
    if (Number.isNaN(at)) return '';
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone: this.prefs.timezone() ?? undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return `${this.dayOf(at)}T${clock.format(at)}`;
  }

  /** The moment a `datetime-local` field holds, read on the viewer's clock; null while it is empty. */
  fromInput(typed: string): string | null {
    const [, day, hours, minutes] = TYPED_MOMENT.exec(typed) ?? [];
    return day ? this.at(day, Number(hours) * 60 + Number(minutes)).toISOString() : null;
  }

  /** Day and time, for the values where the time matters. */
  moment(value: DateValue): string {
    return typeof value === 'string' && DAY_ONLY.test(value)
      ? this.day(value)
      : this.date(value, { dateStyle: 'medium', timeStyle: 'short' });
  }

  time(value: DateValue): string {
    return this.date(value, { timeStyle: 'short' });
  }

  /** A time of day by its minutes after midnight, the same in every time zone: 540 is 09:00. */
  clock(minutes: number): string {
    return this.fixed(minutes * MINUTE, { timeStyle: 'short' });
  }

  /** The same day of every Gregorian year: "23 September". */
  yearly(month: number, day: number): string {
    return this.fixed(Date.UTC(2024, month - 1, day), { day: 'numeric', month: 'long' });
  }

  /** A month's name: 5 is "May". */
  monthName(month: number): string {
    return this.fixed(Date.UTC(2024, month - 1, 1), { month: 'long' });
  }

  /** A day of the week by its number, Sunday first: 1 is "Monday", or "Mon". */
  dayName(day: number, short = false): string {
    return this.fixed(Date.UTC(2023, 0, 1 + day), { weekday: short ? 'short' : 'long' });
  }

  /** A part of a date or a time that no time zone and no calendar moves. */
  private fixed(at: number, options: Intl.DateTimeFormatOptions): string {
    return dateText(new Date(at), { ...options, timeZone: 'UTC' }, {
      locale: this.lang.intlLocale(), lang: this.lang.current(), calendar: 'gregorian', digits: this.prefs.digits(),
    });
  }

  /** "5 minutes ago", "yesterday"; from a week on, the day. */
  ago(value: DateValue, now = Date.now()): string {
    const at = value === null || value === undefined || value === '' ? NaN : new Date(value).getTime();
    if (Number.isNaN(at)) return '';
    const gone = now - at;
    const far = Math.abs(gone);
    if (far >= 7 * DAY) return this.day(value);
    const text = new Intl.RelativeTimeFormat(this.locale(), { numeric: 'auto' });
    if (far < MINUTE) return text.format(0, 'second');
    if (far < HOUR) return text.format(-Math.round(gone / MINUTE), 'minute');
    if (far < DAY) return text.format(-Math.round(gone / HOUR), 'hour');
    return this.inDays(-Math.round(gone / DAY));
  }

  /** A day by how far it is from today: "in 30 days", "tomorrow", "3 days ago". */
  inDays(days: number): string {
    return new Intl.RelativeTimeFormat(this.locale(), { numeric: 'auto' }).format(days, 'day');
  }

  /** A length of time in its two largest units: 2 days 4 hrs, 3 hrs 20 mins, 5 mins. */
  duration(length: number | null | undefined): string {
    if (length === null || length === undefined || !Number.isFinite(length)) return '';
    const minutes = Math.round(Math.abs(length) / MINUTE);
    const unit = (n: number, name: string) => this.number(n, { style: 'unit', unit: name, unitDisplay: 'short' });
    const parts = minutes * MINUTE >= DAY
      ? [[Math.floor(minutes / 1440), 'day'], [Math.floor((minutes % 1440) / 60), 'hour']] as const
      : [[Math.floor(minutes / 60), 'hour'], [minutes % 60, 'minute']] as const;
    return parts.filter(([n]) => n > 0).map(([n, name]) => unit(n, name)).join(' ') || unit(0, 'minute');
  }

  /** The same day in the calendar that is not shown, for a tooltip. */
  otherCalendar(value: DateValue): string {
    const shown = this.prefs.calendar();
    if (shown === 'both') return '';
    return this.date(value, { dateStyle: 'medium' }, shown === 'hijri' ? 'gregorian' : 'hijri');
  }

  number(value: number | null | undefined, options?: Intl.NumberFormatOptions): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '';
    return new Intl.NumberFormat(this.locale(), options ?? { maximumFractionDigits: 2 }).format(value);
  }

  /** A large number in few letters: 21.2M (British English would write 21.2m). */
  compact(value: number | null | undefined): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '';
    const locale = this.lang.current() === 'en' ? localeTag('en-US', null, this.prefs.digits()) : this.locale();
    return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  }

  /** `share` as a part of one: 0.12 is 12%. */
  percent(share: number | null | undefined, digits = 0): string {
    return this.number(share, { style: 'percent', maximumFractionDigits: digits });
  }

  /**
   * An amount with its currency in front. Whole amounts drop their decimals
   * unless `exact`, which a price list or a document line asks for so that a
   * column of amounts lines up.
   */
  money(amount: number | string | null | undefined, code?: string | null, exact = false): string {
    return this.inCurrency(amount, code, exact);
  }

  /** The price of one, like `money`, with all the decimals it has: SAR 0.045. */
  price(amount: number | string | null | undefined, code?: string | null, exact = false): string {
    return this.inCurrency(amount, code, exact, PRICE_DECIMALS);
  }

  private inCurrency(amount: number | string | null | undefined, code: string | null | undefined, exact: boolean, most?: number): string {
    const value = typeof amount === 'string' ? Number(amount) : amount;
    if (value === null || value === undefined || amount === '' || !Number.isFinite(value)) return '';
    const info = this.currency.info(code);
    return `${info.code}\u00a0${formatAmount(value, exact || !Number.isInteger(value) ? info.decimals : 0, most)}`;
  }

  /** A large amount in few letters: SAR 21.2M. */
  moneyShort(amount: number | null | undefined, code?: string | null): string {
    if (amount === null || amount === undefined || !Number.isFinite(amount)) return '';
    return Math.abs(amount) < 100_000 ? this.money(Math.round(amount), code) : `${this.currency.info(code).code}\u00a0${this.compact(amount)}`;
  }

  /** Words one after another: "skills, area and working hours", or with `any`: "open, sent or paid". */
  list(words: readonly string[], any = false): string {
    return new Intl.ListFormat(this.lang.intlLocale(), { type: any ? 'disjunction' : 'conjunction' }).format(words);
  }

  /** A file's size: 812 B, 3.4 MB. */
  bytes(size: number | null | undefined): string {
    if (size === null || size === undefined || !Number.isFinite(size)) return '';
    const units = ['B', 'kB', 'MB', 'GB', 'TB'];
    let value = size;
    let unit = 0;
    while (Math.abs(value) >= 1000 && unit < units.length - 1) {
      value /= 1000;
      unit += 1;
    }
    return `${this.number(value, { maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0 })} ${units[unit]}`;
  }

  private locale(): string {
    return localeTag(this.lang.intlLocale(), null, this.prefs.digits());
  }

  private date(value: DateValue, options: Intl.DateTimeFormatOptions, calendar = this.prefs.calendar()): string {
    const zone = typeof value === 'string' && DAY_ONLY.test(value) ? 'UTC' : this.prefs.timezone() ?? undefined;
    return dateText(value, zone ? { ...options, timeZone: zone } : options, {
      locale: this.lang.intlLocale(), lang: this.lang.current(), calendar, digits: this.prefs.digits(),
    });
  }
}

/** `{{ value | day }}`: 1 Apr 2027. */
@Pipe({ name: 'day', pure: false, standalone: true })
export class DayPipe implements PipeTransform {
  private readonly format = inject(LocalFormat);
  transform(value: DateValue): string { return this.format.day(value); }
}

/** `{{ value | moment }}`: 1 Apr 2027, 14:05. */
@Pipe({ name: 'moment', pure: false, standalone: true })
export class MomentPipe implements PipeTransform {
  private readonly format = inject(LocalFormat);
  transform(value: DateValue): string { return this.format.moment(value); }
}

/** `{{ value | ago }}`: 5 minutes ago. */
@Pipe({ name: 'ago', pure: false, standalone: true })
export class AgoPipe implements PipeTransform {
  private readonly format = inject(LocalFormat);
  transform(value: DateValue): string { return this.format.ago(value); }
}

/** `{{ amount | money: 'SAR' }}`: SAR 139,000. */
@Pipe({ name: 'money', pure: false, standalone: true })
export class MoneyPipe implements PipeTransform {
  private readonly format = inject(LocalFormat);
  transform(amount: number | string | null | undefined, code?: string | null, exact = false): string {
    return this.format.money(amount, code, exact);
  }
}

/** `{{ size | bytes }}`: 3.4 MB. */
@Pipe({ name: 'bytes', pure: false, standalone: true })
export class BytesPipe implements PipeTransform {
  private readonly format = inject(LocalFormat);
  transform(size: number | null | undefined): string { return this.format.bytes(size); }
}
