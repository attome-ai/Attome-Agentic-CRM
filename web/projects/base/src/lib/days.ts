/**
 * Calendar days as `YYYY-MM-DD`: no clock and no time zone moves them, so
 * they add, compare and sort as plain text. `atMinute` is the one step from a
 * day to an instant.
 */
const DAY_MS = 86_400_000;
const iso = (at: number): string => new Date(at).toISOString().slice(0, 10);
const midnight = (day: string): number => Date.parse(`${day.slice(0, 10)}T00:00:00Z`);

/** `day` moved by whole days. Pure. */
export function addDays(day: string, by: number): string {
  return iso(midnight(day) + by * DAY_MS);
}

/** Whole days from `from` to `to`; negative when `to` comes first. Pure. */
export function daysBetween(from: string, to: string): number {
  return Math.round((midnight(to) - midnight(from)) / DAY_MS);
}

/** The Sunday on or before `day`: the week as every calendar here shows it. Pure. */
export function weekStart(day: string): string {
  return addDays(day, -new Date(midnight(day)).getUTCDay());
}

/** How far the clocks of `timeZone` are ahead of UTC at `at`, in ms. Pure. */
function offsetAt(at: number, timeZone?: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(at));
  const part = (type: string) => Number(parts.find(p => p.type === type)?.value ?? 0);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - Math.floor(at / 1000) * 1000;
}

/**
 * The instant at which the clocks of `timeZone` (the browser's when absent)
 * show `minutes` after midnight on `day`. Pure.
 */
export function atMinute(day: string, minutes = 0, timeZone?: string | null): Date {
  const zone = timeZone ?? undefined;
  const clock = midnight(day) + minutes * 60_000;
  // The offset is asked twice: the clocks may change between the guess and the answer.
  const guess = clock - offsetAt(clock, zone);
  return new Date(clock - offsetAt(guess, zone));
}
