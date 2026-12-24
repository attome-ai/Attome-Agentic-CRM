import type { LangService, LocalFormat } from '@attome/base';

const DAY = 86_400;
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const PARTS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYHOUR', 'BYMINUTE', 'BYSECOND', 'WKST']);

/** What a schedule repeats by, as far as these words reach. */
interface Repeat {
  unit: 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';
  every: number;
  /** Days of the week, Sunday first. */
  weekdays?: number[];
  /** Days of the month; -1 is the last one. */
  days?: number[];
  /** Minutes after midnight. */
  at?: number;
}

const clock = (hour: string, minute: string) => Number(hour) * 60 + Number(minute);

/** `every 900 s` in its largest whole unit. */
function interval(seconds: number): Repeat {
  if (seconds % DAY === 0) return { unit: 'day', every: seconds / DAY };
  if (seconds % 3600 === 0) return { unit: 'hour', every: seconds / 3600 };
  return seconds % 60 === 0 ? { unit: 'minute', every: seconds / 60 } : { unit: 'second', every: seconds };
}

/** `1-5`, `0,3` or `7` as days of the week. */
function weekdaysOf(field: string): number[] | null {
  const days: number[] = [];
  for (const part of field.split(',')) {
    const range = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!range) return null;
    for (let day = Number(range[1]); day <= Number(range[2] ?? range[1]); day++) days.push(day % 7);
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

function fromCron(code: string): Repeat | null {
  const [minute, hour, day, month, weekday, more] = code.trim().split(/\s+/);
  if (!weekday || more || month !== '*') return null;
  const step = /^\*\/(\d+)$/.exec(minute);
  if (step && hour === '*' && day === '*' && weekday === '*') return { unit: 'minute', every: Number(step[1]) };
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return null;
  const at = clock(hour, minute);
  if (day === '*' && weekday === '*') return { unit: 'day', every: 1, at };
  if (weekday === '*') return /^\d+(,\d+)*$/.test(day) ? { unit: 'month', every: 1, days: day.split(',').map(Number), at } : null;
  const weekdays = day === '*' ? weekdaysOf(weekday) : null;
  return weekdays && { unit: 'week', every: 1, weekdays, at };
}

function fromRule(code: string): Repeat | null {
  const parts = new Map(code.replace(/^RRULE:/, '').split(';').filter(Boolean).map(part => part.split('=', 2) as [string, string]));
  if ([...parts.keys()].some(part => !PARTS.has(part))) return null;
  const unit = ({ HOURLY: 'hour', DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const)[parts.get('FREQ') ?? ''];
  if (!unit) return null;
  const weekdays = parts.get('BYDAY')?.split(',').map(day => DAYS.indexOf(day));
  const days = parts.get('BYMONTHDAY')?.split(',').map(Number);
  const hour = parts.get('BYHOUR');
  if (weekdays?.includes(-1) || days?.some(day => day < -1) || hour?.includes(',')) return null;
  return { unit, every: Number(parts.get('INTERVAL') ?? 1), weekdays, days, at: hour ? clock(hour, parts.get('BYMINUTE') ?? '0') : undefined };
}

/** What a schedule's code says, or null when it says more than these words can. */
export function repeatOf(code: string): Repeat | null {
  const every = /^every (\d+) (s|min)$/.exec(code);
  if (every) return interval(Number(every[1]) * (every[2] === 'min' ? 60 : 1));
  const daily = /^daily at (\d{1,2}):(\d{2})$/.exec(code);
  if (daily) return { unit: 'day', every: 1, at: clock(daily[1], daily[2]) };
  return code.includes('FREQ=') ? fromRule(code) : fromCron(code);
}

/** When a schedule runs, in words: "Every day at 09:00". A code too special for words stays as it was written. */
export function scheduleWords(code: string, lang: Pick<LangService, 'translate' | 'intlLocale'>, format: LocalFormat): string {
  const repeat = repeatOf(code);
  if (!repeat) return code;
  const { unit, every, weekdays, days, at } = repeat;
  let words = lang.translate(`schedules.every.${unit}`, { count: every, n: format.number(every) });
  if (weekdays?.length) {
    // 20 December 2026 was a Sunday.
    const name = new Intl.DateTimeFormat(lang.intlLocale(), { weekday: 'long', timeZone: 'UTC' });
    words = lang.translate('schedules.onWeekdays', { every: words, days: format.list(weekdays.map(day => name.format(Date.UTC(2026, 11, 20 + day)))) });
  }
  if (days?.length) {
    const names = days.map(day => day === -1 ? lang.translate('schedules.lastDay') : format.number(day));
    words = lang.translate('schedules.onDays', { every: words, days: format.list(names) });
  }
  return at === undefined ? words : lang.translate('schedules.at', { every: words, time: format.time(format.at(format.today(), at)) });
}
