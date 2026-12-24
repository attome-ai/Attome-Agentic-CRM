import { addDays, atMinute, daysBetween } from '@attome/base';

/** A stretch of days, the last one included. */
export interface DatePeriod { from: string; to: string; }

const monthNumber = (day: string): number => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const monthStart = (month: number): string => new Date(Date.UTC(Math.floor(month / 12), month % 12, 1)).toISOString().slice(0, 10);

/**
 * The period as the compare route takes it (its end is the first moment that
 * no longer counts), or null while a day is missing or they stand the wrong
 * way round. Pure.
 */
export function periodBody({ from, to }: DatePeriod, timeZone?: string | null): { from: string; to: string } | null {
  if (!from || !to || from > to) return null;
  return { from: atMinute(from, 0, timeZone).toISOString(), to: atMinute(addDays(to, 1), 0, timeZone).toISOString() };
}

/** The stretch of the same length right before: February before March, the 1st to the 7th before the 8th to the 14th. Pure. */
export function periodBefore({ from, to }: DatePeriod): DatePeriod {
  const next = addDays(to, 1);
  const wholeMonths = from.endsWith('-01') && next.endsWith('-01');
  const first = wholeMonths
    ? monthStart(2 * monthNumber(from) - monthNumber(next))
    : addDays(from, -daysBetween(from, next));
  return { from: first, to: addDays(from, -1) };
}
