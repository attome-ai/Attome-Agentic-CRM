import { inject, isDevMode, Pipe, PipeTransform } from '@angular/core';
import { LangService } from './lang.service';
import { formatHijri, toHijri } from './hijri';
import { DisplayCalendar, DisplayDigits, UserPreferencesService } from './user-preferences.service';

/**
 * P-i18n-a11y §4.2 — locale-aware date formatting (Intl.DateTimeFormat).
 * Consumed across `@attome/xrm`: the record activity/timeline panels, the
 * governance change feed, data catalog and data quality screens, file
 * versions, knowledge coverage/drafts, agent sessions and the SLA badge all
 * render dates through it (in templates and through
 * `declarative-widget-renderer.component.ts`).
 *
 * D-404 / M83 Phase 1: when the viewer has a stored timezone preference
 * (`UserPreferencesService.timezone`, set from `user_account
 * .timezone`), it is used in place of the browser's implicit local
 * timezone — the platform's dates are always UTC on the wire, so which
 * timezone renders them is purely a display choice. A caller that passes
 * its own `options.timeZone` still wins (explicit beats preference beats
 * browser default); the common case of no `options` at all now renders in
 * the viewer's stored zone when they have one.
 *
 * With no `options` it writes the day, "1 Apr 2027".
 *
 * NGB-F26 / OD-11: a pipe must never throw on data. A missing or unparseable
 * value renders `''` (matching Angular's own `DatePipe` for `null`), and an
 * `Intl` refusal — an unknown IANA zone, most often — falls back to the
 * browser's own zone rather than taking the whole view down with a
 * `RangeError`. Invalid values warn once in development only.
 *
 * AG1-T8: the viewer's calendar (`gregorian`, `hijri` = Umm al-Qura, or
 * `both`, which shows the Gregorian date and then the Hijri day in brackets:
 * "1 Apr 2027, 14:05 (24 Shawwal 1448)") and digits
 * (`latn`, `arab`). An attribute's own `display_calendar` is the third
 * argument and wins over the viewer's. Hijri dates come from the same
 * Umm al-Qura table the server uses (`hijri.ts`), the day being the one the
 * viewer's time zone shows, with the time (when asked for) from `Intl`.
 * Unset, the language's default applies.
 */
@Pipe({ name: 'localDate', pure: false, standalone: true })
export class LocalDatePipe implements PipeTransform {
  private readonly lang  = inject(LangService);
  private readonly prefs = inject(UserPreferencesService);

  transform(
    value: Date | string | number | null | undefined,
    options?: Intl.DateTimeFormatOptions,
    displayCalendar?: DisplayCalendar | null,
  ): string {
    const date = toDate(value);
    if (!date) {
      if (isDevMode()) console.warn('[attome] LocalDatePipe received an invalid date value:', value);
      return '';
    }

    const preferredZone = this.prefs.timezone();
    return dateText(date, preferredZone && !options?.timeZone ? { ...options, timeZone: preferredZone } : options, {
      locale: this.lang.intlLocale(),
      lang: this.lang.current(),
      calendar: displayCalendar ?? this.prefs.calendar(),
      digits: this.prefs.digits(),
    });
  }
}

/** Whose eyes a date is written for. */
export interface DateReader {
  /** The language's `intl` tag. */
  readonly locale: string;
  readonly lang: string;
  readonly calendar: DisplayCalendar | null;
  readonly digits: DisplayDigits | null;
}

/**
 * `value` as text for `reader`: "1 Apr 2027" unless `options` asks for
 * something else, `''` for a missing or unreadable value.
 */
export function dateText(
  value: Date | string | number | null | undefined,
  options: Intl.DateTimeFormatOptions | undefined,
  reader: DateReader,
): string {
  const date = toDate(value);
  if (!date) return '';
  const { locale, calendar, digits } = reader;
  const wanted = spelledOut(options);
  try {
    if (calendar === 'hijri' || calendar === 'both') {
      if (calendar === 'hijri') return hijriText(date, reader, wanted);
      const day = besideText(date, reader, wanted);
      const first = new Intl.DateTimeFormat(localeTag(locale, 'gregorian', digits), wanted).format(date);
      // A line may break between the two calendars, not within the second one.
      return day ? `${first} (${day.replaceAll(' ', '\u00a0')})` : first;
    }
    return new Intl.DateTimeFormat(localeTag(locale, calendar, digits), wanted).format(date);
  } catch {
    // An unusable `timeZone` (or any other `Intl` refusal) is a display
    // problem, not a data problem: render in the browser's own zone.
    if (!wanted.timeZone) return '';
    const { timeZone: _unusable, ...rest } = wanted;
    try {
      return new Intl.DateTimeFormat(locale, rest).format(date);
    } catch {
      return '';
    }
  }
}

/** A written date without the second calendar's day in brackets: for a list, where many stand under one another. */
export function inOneCalendar(text: string): string {
  return text.replace(/ \([^()]*\)$/, '');
}

/**
 * The one spelling of a date: the month in letters ("1 Apr 2027"), because
 * 01/04 and 04/01 read differently in different countries. `dateStyle`
 * "medium" and "short" both mean it; "long" and "full" stay `Intl`'s own.
 */
function spelledOut(options: Intl.DateTimeFormatOptions | undefined): Intl.DateTimeFormatOptions {
  const { dateStyle, timeStyle, ...rest } = options ?? {};
  const names = Object.keys(rest).filter(k => k !== 'timeZone' && k !== 'hour12');
  if (!dateStyle && !timeStyle) {
    return names.length ? { ...rest } : { ...rest, day: 'numeric', month: 'short', year: 'numeric' };
  }
  if (dateStyle === 'long' || dateStyle === 'full') return { ...options };
  return {
    ...rest,
    ...(dateStyle ? { day: 'numeric', month: 'short', year: 'numeric' } : {}),
    ...(timeStyle ? { hour: '2-digit', minute: '2-digit', ...(timeStyle === 'short' ? {} : { second: '2-digit' }) } : {}),
  };
}

/**
 * The Hijri date (and the time, when `options` asks for one) from the
 * Umm al-Qura table; `Intl`'s own Umm al-Qura calendar past its ends.
 */
function hijriText(date: Date, reader: DateReader, options: Intl.DateTimeFormatOptions): string {
  const { locale, lang, digits } = reader;
  const hijri = toHijri(localDay(date, options.timeZone));
  if (!hijri) return new Intl.DateTimeFormat(localeTag(locale, 'hijri', digits), options).format(date);
  const { hour, minute, second, hour12, timeZone, timeStyle, dateStyle, weekday } = options;
  const own = (parts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(localeTag(locale, null, digits), { ...parts, timeZone }).format(date);
  const day = formatHijri(hijri, lang, digitsOf(reader), { ...asked(options), era: true });
  const named = weekday ?? (dateStyle === 'full' ? 'long' : undefined);
  const time = hour !== undefined || minute !== undefined || timeStyle !== undefined ? own({ hour, minute, second, hour12, timeStyle }) : '';
  return [[...(named ? [own({ weekday: named })] : []), ...(day ? [day] : [])].join(' '), time].filter(Boolean).join(lang === 'ar' ? '، ' : ', ');
}

/**
 * The Hijri day that stands in brackets after the Gregorian date. Only the
 * day: its time was just written, and a month or a year has no single other
 * name.
 */
function besideText(date: Date, reader: DateReader, options: Intl.DateTimeFormatOptions): string {
  const shown = asked(options);
  const hijri = shown.day ? toHijri(localDay(date, options.timeZone)) : null;
  return hijri ? formatHijri(hijri, reader.lang, digitsOf(reader), shown) : '';
}

/** The digits of the rest of the date: what the viewer chose, else what the language names for itself. */
function digitsOf({ digits, locale }: DateReader): DisplayDigits | null {
  return digits ?? (/(?:^|-)nu-latn/.test(locale) ? 'latn' : null);
}

/** Which parts of the day `options` asks for. */
function asked(options: Intl.DateTimeFormatOptions): { day: boolean; month: boolean; year: boolean } {
  const whole = options.dateStyle !== undefined;
  return { day: whole || options.day !== undefined, month: whole || options.month !== undefined, year: whole || options.year !== undefined };
}

/**
 * `locale` with the calendar and digits the viewer chose
 * (`en-GB-u-ca-islamic-umalqura-nu-arab`); an unchosen one stays what the
 * language names for itself.
 */
export function localeTag(locale: string, calendar: DisplayCalendar | null, digits: DisplayDigits | null): string {
  const [plain, own = ''] = locale.split('-u-');
  const ca = calendar === 'hijri' ? 'islamic-umalqura' : calendar === 'gregorian' ? 'gregory' : /(?:^|-)ca-(\w+(?:-(?!nu-)\w+)*)/.exec(own)?.[1];
  const nu = digits ?? /(?:^|-)nu-(\w+)/.exec(own)?.[1];
  const extensions = [...(ca ? [`ca-${ca}`] : []), ...(nu ? [`nu-${nu}`] : [])];
  return extensions.length ? `${plain}-u-${extensions.join('-')}` : plain;
}

/**
 * The Gregorian day `date` falls on in `timeZone` (the browser's when
 * absent), as `yyyy-mm-dd`.
 */
export function localDay(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** `null` for a missing or unparseable value; a `Date` otherwise. */
function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
