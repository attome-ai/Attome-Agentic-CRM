import { inject, Injectable } from '@angular/core';
import { addDays, type ApiError, daysBetween, hijriMonthName, LangService, LocalFormat } from '@attome/base';
import type {
  CalendarAdminItem, CalendarException, CalendarExpandedRules, CalendarFull, CalendarHoliday, CalendarMutation, CalendarRule,
  CalendarRuleBody, CalendarSeason, CalendarSighting, CalendarTimeRange,
} from '@attome/xrm/core/admin/data';

/** The days of a week by the server's codes, Sunday first. */
export const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type WeekDay = (typeof WEEK)[number];

/**
 * The hours of each day of a week. A day that is not named is a day off (in a
 * season it keeps its usual hours); a day with no hours is closed.
 */
export type WeekHours = Partial<Record<WeekDay, readonly CalendarTimeRange[]>>;

/** `attome_calendar::rules::HolidayRule`: when a day off comes back. */
export type DayRule =
  | { kind: 'one_off'; date: string; span_days: number }
  | { kind: 'fixed'; month: number; day: number; span_days: number }
  | { kind: 'hijri'; month: number; day: number; span_days: number }
  | { kind: 'nth_weekday'; month: number; weekday: WeekDay; n: number; span_days: number };
export type Repeats = DayRule['kind'];

/** `attome_calendar::rules::Season`: from the day `start` falls on to the day `end` falls on. */
export interface SeasonHours { start: DayRule; end: DayRule; hours: WeekHours }

/** What one calendar itself says about its days off. */
export interface CalendarDates {
  calendar: CalendarFull;
  holidays: readonly CalendarHoliday[];
  exceptions: readonly CalendarException[];
  expanded: CalendarExpandedRules;
}

/** One line of the table of days off, whichever of its three ways the server keeps it in. */
export interface DayOff {
  key: string;
  id: string;
  kind: 'rule' | 'holiday' | 'exception';
  calendar_id: string;
  name: string;
  name_ar?: string | null;
  /** The days that are running or come next; the last ones when all are over. */
  from: string | null;
  to: string | null;
  over: boolean;
  /** The hours of a day that is open for part of it. */
  ranges: readonly CalendarTimeRange[];
  rule: CalendarRule | null;
  /** The moon sighting its first day waits for. */
  sighting: CalendarSighting | null;
  owner_layer?: string | null;
}

/** A first day can move by this much once the moon was sighted. */
export const SIGHTING_DAYS = 3;

export const ruleOf = (rule: CalendarRule): DayRule => rule.rule as unknown as DayRule;
export const seasonOf = (season: CalendarSeason): SeasonHours => season.definition as unknown as SeasonHours;

/** Everything a save of the calendar has to say again, with what changed. Pure. */
export function calendarBody(calendar: CalendarAdminItem, changes: Partial<CalendarMutation> = {}): CalendarMutation {
  const { name, name_ar, parent_calendar_id, country_code, description, tz, working_days, hours, is_default } = calendar;
  return { name, name_ar, parent_calendar_id, country_code, description, tz, working_days, hours, is_default, ...changes };
}

/** The week people work by this calendar: its own, else that of the calendars it builds on (`chain`, itself first). Pure. */
export function weekOf(chain: readonly CalendarAdminItem[]): WeekHours {
  const days = chain.find(one => one.working_days.length)?.working_days ?? [];
  const hours = chain.find(one => Object.values(one.hours ?? {}).some(ranges => ranges.length))?.hours ?? {};
  return Object.fromEntries(WEEK.filter(day => days.includes(day)).map(day => [day, hours[day] ?? []]));
}

/** Whether a calendar says nothing about the week itself. Pure. */
export function borrowsWeek(calendar: Pick<CalendarAdminItem, 'working_days' | 'hours'>): boolean {
  return !calendar.working_days.length && !Object.keys(calendar.hours ?? {}).length;
}

/** A week as the server keeps it on a calendar. Pure. */
export function weekBody(week: WeekHours): Pick<CalendarMutation, 'working_days' | 'hours'> {
  const days = WEEK.filter(day => week[day]?.length);
  return { working_days: days, hours: Object.fromEntries(days.map(day => [day, [...week[day] ?? []]])) };
}

/** The calendar with the ones it builds on, itself first. Pure. */
export function chainOf(calendar: CalendarAdminItem, all: readonly CalendarAdminItem[]): CalendarAdminItem[] {
  const chain = [calendar];
  for (let next = calendar.parent_calendar_id; next;) {
    const parent = all.find(one => one.id === next && !chain.includes(one));
    if (!parent) break;
    chain.push(parent);
    next = parent.parent_calendar_id;
  }
  return chain;
}

/** Days next to each other as one stretch. Pure. */
export function stretches(days: readonly string[]): { from: string; to: string }[] {
  const found: { from: string; to: string }[] = [];
  for (const day of [...days].sort()) {
    const last = found.at(-1);
    if (last && day <= addDays(last.to, 1)) last.to = day > last.to ? day : last.to;
    else found.push({ from: day, to: day });
  }
  return found;
}

/** A calendar's days off as the table shows them. Pure. */
export function daysOff({ calendar, holidays, exceptions, expanded }: CalendarDates, sightings: readonly CalendarSighting[], today: string): DayOff[] {
  const rules = calendar.rules.map((rule): DayOff => {
    const seen = sightings.filter(one => one.rule_id === rule.id);
    const all = stretches((expanded.rules.find(one => one.rule_id === rule.id)?.days ?? []).map(day => day.date)).map(days => {
      const sighting = seen.find(one => one.expected_start === days.from) ?? null;
      const moved = sighting?.confirmed_start ? daysBetween(sighting.expected_start, sighting.confirmed_start) : 0;
      return { from: addDays(days.from, moved), to: addDays(days.to, moved), sighting };
    });
    // Until it was confirmed, a first day may still move past its expected days.
    const waits = (one: (typeof all)[number]) => (rule.needs_sighting && !one.sighting?.confirmed_start ? SIGHTING_DAYS : 0);
    const next = all.find(one => addDays(one.to, waits(one)) >= today) ?? null;
    const shown = next ?? all.at(-1) ?? null;
    const own = ruleOf(rule);
    const once = own.kind === 'one_off' ? { from: own.date, to: addDays(own.date, own.span_days - 1) } : null;
    return {
      key: `rule:${rule.id}`, id: rule.id, kind: 'rule', calendar_id: calendar.id, name: rule.name, name_ar: rule.name_ar,
      from: shown?.from ?? once?.from ?? null, to: shown?.to ?? once?.to ?? null, over: once ? once.to < today : false,
      ranges: [], rule, sighting: next?.sighting ?? null, owner_layer: rule.owner_layer,
    };
  });
  const single = (kind: 'holiday' | 'exception', { id, name, owner_layer }: CalendarHoliday | CalendarException, day: string, ranges: readonly CalendarTimeRange[]): DayOff =>
    ({ key: `${kind}:${id}`, id, kind, calendar_id: calendar.id, name, from: day, to: day, over: day < today, ranges, rule: null, sighting: null, owner_layer });
  return [
    ...rules,
    ...holidays.map(one => single('holiday', one, one.holiday_date, [])),
    ...exceptions.map(one => single('exception', one, one.exception_date, one.ranges)),
  ];
}

/** Whether somebody should confirm the first day now: it is near, and nobody did. Pure. */
export function awaitsMoon(day: DayOff, today: string, ahead = 14): boolean {
  if (!day.sighting || day.sighting.confirmed_start) return false;
  const away = daysBetween(today, day.sighting.expected_start);
  return away <= ahead && away >= -SIGHTING_DAYS;
}

/** What the form for a day off holds. */
export interface DayDraft {
  name: string;
  name_ar: string;
  repeats: Repeats;
  date: string;
  month: number;
  day: number;
  weekday: WeekDay;
  n: number;
  span: number;
  sighting: boolean;
  /** Only a day that comes once can be open for part of it. */
  partly: boolean;
  opens: number;
  closes: number;
}

export const NEW_DAY: DayDraft = {
  name: '', name_ar: '', repeats: 'one_off', date: '', month: 1, day: 1, weekday: 'mon', n: 1, span: 1, sighting: false, partly: false, opens: 540, closes: 780,
};

/** The form for a rule that exists. Pure. */
export function draftOf(rule: CalendarRule): DayDraft {
  const own = ruleOf(rule);
  const { kind: repeats, span_days: span, ...when } = own;
  return { ...NEW_DAY, ...when, name: rule.name, name_ar: rule.name_ar ?? '', repeats, span, sighting: rule.needs_sighting };
}

/** What `POST …/holiday-rules` takes. Pure. */
export function ruleBody(draft: DayDraft): CalendarRuleBody {
  const { date, month, day, weekday, n } = draft;
  const span_days = Math.max(1, Math.min(15, Math.trunc(draft.span) || 1));
  const rule = ((): DayRule => {
    switch (draft.repeats) {
      case 'one_off': return { kind: 'one_off', date, span_days };
      case 'fixed': return { kind: 'fixed', month, day, span_days };
      case 'hijri': return { kind: 'hijri', month, day, span_days };
      case 'nth_weekday': return { kind: 'nth_weekday', month, weekday, n, span_days };
    }
  })();
  return {
    name: draft.name.trim(), name_ar: draft.name_ar.trim() || null,
    needs_sighting: draft.repeats === 'hijri' && draft.sighting, rule: rule as unknown as CalendarRuleBody['rule'],
  };
}

/** How many days a month can have at most. Pure. */
export function longest(repeats: Repeats, month: number): number {
  return repeats === 'hijri' ? 30 : new Date(Date.UTC(2024, month, 0)).getUTCDate();
}

/** `09:30` as minutes after midnight, or `null` while it is not a time. Pure. */
export function minutesOf(typed: string): number | null {
  const [, hours, minutes] = /^(\d{2}):(\d{2})/.exec(typed) ?? [];
  return hours ? Number(hours) * 60 + Number(minutes) : null;
}

/** Minutes after midnight as a time field holds them; the end of the day is `00:00`. Pure. */
export function typedTime(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60) % 24, minutes % 60];
  return `${String(hours).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/** Calendars, their weeks and their days off in words. */
@Injectable({ providedIn: 'root' })
export class CalendarWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  private say(key: string, params?: Record<string, unknown>): string { return this.lang.translate(`calendarManager.${key}`, params); }

  name(item: { name: string; name_ar?: string | null }): string {
    return (this.lang.current() === 'ar' && item.name_ar) || item.name;
  }

  /** "09:00 – 13:00 and 14:00 – 17:00", or "Closed". */
  hours(ranges: readonly CalendarTimeRange[]): string {
    if (!ranges.length) return this.say('closed');
    return this.format.list(ranges.map(({ start_minute, end_minute }) => `${this.format.clock(start_minute)} – ${this.format.clock(end_minute)}`));
  }

  /** "Sun – Thu 08:00 – 16:00"; days with other hours follow. */
  week(week: WeekHours): string {
    const groups: { first: number; last: number; hours: string }[] = [];
    WEEK.forEach((day, at) => {
      const ranges = week[day];
      if (!ranges?.length) return;
      const [hours, last] = [this.hours(ranges), groups.at(-1)];
      if (last?.hours === hours && last.last === at - 1) last.last = at;
      else groups.push({ first: at, last: at, hours });
    });
    return groups.map(({ first, last, hours }) => {
      const days = [...new Set([first, last])].map(day => this.format.dayName(day, true)).join(' – ');
      return `${days} ${hours}`;
    }).join(this.lang.current() === 'ar' ? '، ' : ', ');
  }

  /** The day a rule names: "23 September", "1 Shawwal". */
  day(rule: DayRule): string {
    switch (rule.kind) {
      case 'one_off': return this.format.day(rule.date);
      case 'fixed': return this.format.yearly(rule.month, rule.day);
      case 'hijri': return `${this.format.number(rule.day)} ${hijriMonthName(rule.month, this.lang.current())}`;
      case 'nth_weekday': return this.say('nthDay', {
        nth: this.say(`nth.${rule.n < 0 ? 'last' : rule.n}`, { weekday: rule.weekday }),
        day: this.format.dayName(WEEK.indexOf(rule.weekday)), month: this.format.monthName(rule.month),
      });
    }
  }

  /** "Every year on 1 Shawwal, 4 days", or "Once". */
  when(rule: DayRule | null): string {
    const when = !rule || rule.kind === 'one_off' ? this.say('once') : this.say('every', { day: this.day(rule) });
    const count = rule?.span_days ?? 1;
    return count > 1 ? this.say('lasting', { when, count, n: this.format.number(count) }) : when;
  }

  /** "1 Ramadan – 30 Ramadan". */
  season({ start, end }: SeasonHours): string { return `${this.day(start)} – ${this.day(end)}`; }

  /** Why a change was refused; `conflict` names what it means when something else is in the way. */
  fault(error: unknown, conflict: string): string {
    const { kind, code } = error as ApiError;
    return kind === 'conflict' && (!code || code === 'conflict') ? this.say(conflict) : this.lang.errorText(error as ApiError);
  }
}
