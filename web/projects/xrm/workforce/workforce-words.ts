import { Injectable, inject } from '@angular/core';
import { ApiError, LangService, LocalFormat } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { Observable, catchError, throwError } from 'rxjs';
import type { DayCoverage, Offer } from './workforce-api.service';

const ACTIVITIES = ['work', 'break', 'meal', 'training', 'off'];
const PRESENCE = ['available', 'busy', 'on_call', 'after_call_work', 'training', 'break', 'meal', 'away', 'offline'];
const RULES = ['max_day', 'max_week', 'min_rest', 'max_nights', 'days_off', 'ramadan'];

/** Refusals the server writes in English only, by how they start. */
const REFUSALS: readonly (readonly [start: string, key: string])[] = [
  ['to_user_id: not a member', 'notInGroup'],
  ['you are not on shift', 'notOnShift'],
  ['the colleague already works', 'worksThen'],
];

/** A stretch of a day with too few people. */
export interface Gap { from: number; to: number; missing: number }

const MINUTE = 60_000;

/** The hours that are missing on a day: one person short for an hour is one; null when nothing was forecast. */
export function missingHours({ requirement, after }: DayCoverage): number | null {
  if (!requirement.some(needed => needed > 0)) return null;
  const hours = 24 / requirement.length;
  return requirement.reduce((sum, needed, at) => sum + Math.max(0, needed - (after[at] ?? 0)) * hours, 0);
}

/** When on a day there are too few people, and how many are missing then. Coverage counts the hours of the world clock. */
export function gaps({ day, requirement, after }: DayCoverage): Gap[] {
  const start = Date.parse(`${day}T00:00:00Z`);
  const step = (24 * 60 * MINUTE) / Math.max(1, requirement.length);
  const found: Gap[] = [];
  requirement.forEach((needed, at) => {
    const missing = needed - (after[at] ?? 0);
    if (missing <= 0) return;
    const from = start + at * step;
    const last = found.at(-1);
    if (last?.to === from) {
      last.to = from + step;
      last.missing = Math.max(last.missing, missing);
    } else found.push({ from, to: from + step, missing });
  });
  return found;
}

/** What the workforce pages call the things the server names by a code. */
@Injectable({ providedIn: 'root' })
export class WorkforceWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  activity(name: string | null | undefined): string { return this.known(ACTIVITIES, 'activity', name) || this.say('activity.work'); }

  presence(name: string): string { return this.known(PRESENCE, 'presence', name) || name.replace(/_/g, ' '); }

  offer(kind: string | null): string { return this.say(kind === 'vto' ? 'offer.vto' : kind === 'move' ? 'offer.move' : 'offer.overtime'); }

  offerTone(kind: string | null): Tone { return kind === 'overtime' ? 'warning' : 'info'; }

  /** Why an offer was proposed. The server only writes it as an English sentence with the share of the forecast in it. */
  why({ reason }: Offer): string {
    const share = /at (\d+)% of forecast/.exec(reason ?? '')?.[1];
    return share ? this.say('offer.demand', { share: this.format.percent(Number(share) / 100) }) : reason ?? '';
  }

  /** "09:00 – 17:00". */
  times(from: string | number | null | undefined, to: string | number | null | undefined): string {
    return `${this.format.time(from ?? null)} \u2013 ${this.format.time(to ?? null)}`;
  }

  /** "Tue 22 Dec, 09:00 – 17:00". */
  when(from: string | number | null | undefined, to: string | number | null | undefined): string {
    return from ? this.say('when', { day: this.format.weekday(from), times: this.times(from, to) }) : '';
  }

  /** A refusal, or the reason something waits for a planner, in the reader's language. */
  reason(message: string): string {
    const broken = /^rule_breach: (.+)$/.exec(message)?.[1].split(', ') ?? [];
    if (broken.length) return this.say('breaks', { rules: this.format.list(broken.map(code => this.known(RULES, 'rule', code) || code)) });
    const own = REFUSALS.find(([start]) => message.startsWith(start));
    return own ? this.say(own[1]) : message;
  }

  /** Lets a refusal arrive in the reader's language. */
  explained<T>(what: Observable<T>): Observable<T> {
    return what.pipe(catchError((error: ApiError) => throwError(() => error.kind === 'validation' ? { ...error, message: this.reason(error.message) } : error)));
  }

  private known(codes: readonly string[], group: string, code: string | null | undefined): string {
    return code && codes.includes(code) ? this.say(`${group}.${code}`) : '';
  }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.workforce.${key}`, values); }
}
