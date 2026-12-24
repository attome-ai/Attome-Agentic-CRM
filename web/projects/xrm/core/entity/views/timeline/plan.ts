/** Where a stretch of time sits on a time board, in percent of its width. */
export interface PlanPlace { offset: number; width: number }

/** Something on a row of a time board: its place, and the line it stands on. */
export interface PlanBar<T> extends PlanPlace { item: T; lane: number }

/** One row's bars and how many lines they need. */
export interface PlanLine<T> { bars: PlanBar<T>[]; lanes: number }

/** The place of `start`..`end` between `lo` and `hi` (any one unit), or `null` when it lies outside. Pure. */
export function placeBetween(start: number, end: number, lo: number, hi: number): PlanPlace | null {
  if (Number.isNaN(start) || Number.isNaN(end) || end <= lo || start >= hi) return null;
  const from = Math.max(0, (start - lo) / (hi - lo)) * 100;
  const to = Math.min(1, (end - lo) / (hi - lo)) * 100;
  return { offset: from, width: Math.max(1, to - from) };
}

/** Puts a row's things on lines so that none hides another: each on the first line that is free. Pure. */
export function layOut<T>(items: readonly T[], place: (item: T) => PlanPlace | null): PlanLine<T> {
  const free: number[] = [];
  const bars = items
    .flatMap(item => { const at = place(item); return at ? [{ item, ...at, lane: 0 }] : []; })
    .sort((a, b) => a.offset - b.offset || b.width - a.width);
  for (const bar of bars) {
    const found = free.findIndex(end => end <= bar.offset + 1e-6);
    bar.lane = found < 0 ? free.length : found;
    free[bar.lane] = bar.offset + bar.width;
  }
  return { bars, lanes: Math.max(1, free.length) };
}
