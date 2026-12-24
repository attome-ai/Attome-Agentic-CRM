import type { HistoryChange } from './state-models.service';

/** One stretch a record spent in a state; `to` is `null` while it is still there. */
export interface Stay { state: string; from: string; to: string | null; ms: number }

/**
 * A record's stays from the history of its state field, the latest first. The
 * first change's old value is left out: nothing says when that state began. A
 * masked change withholds its value, so it ends a stay and starts none. Pure.
 */
export function staysOf(changes: readonly HistoryChange[], field: string, now: number): Stay[] {
  const turns = changes
    .flatMap(change => change.fields.filter(one => one.field_name === field).map(one => ({ at: change.changed_on, state: one.masked ? null : one.new_value ?? null })))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return turns.flatMap((turn, i) => {
    if (turn.state === null) return [];
    const to = turns[i + 1]?.at ?? null;
    return [{ state: turn.state, from: turn.at, to, ms: (to ? Date.parse(to) : now) - Date.parse(turn.at) }];
  }).reverse();
}

/** The whole time in each state, the longest first. Pure. */
export function timeInStates(stays: readonly Stay[]): { state: string; ms: number }[] {
  const total = new Map<string, number>();
  for (const stay of stays) total.set(stay.state, (total.get(stay.state) ?? 0) + stay.ms);
  return [...total].map(([state, ms]) => ({ state, ms })).sort((a, b) => b.ms - a.ms);
}
