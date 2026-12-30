import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { type Observable, concatMap, map, of } from 'rxjs';

/** The record type of a task, a call and a meeting. */
export const ACTIVITY = 'activity';
/** What can be planned, in the server's words: its phone system, its call lists and its booking pages look for exactly these. */
export const PLANS = ['task', 'phone_call', 'meeting'] as const;
export type Plan = (typeof PLANS)[number];
/** The services a video meeting can be held with, as `POST /api/v1/me/meetings` names them. */
export const VIDEO_SERVICES = ['teams', 'meet', 'zoom', 'jitsi'] as const;
export type VideoService = (typeof VIDEO_SERVICES)[number];

/** A meeting's length when nobody says one. */
export const USUAL_MINUTES = 30;
/** The most a record's tab lists. */
const MOST = 200;
/** How early the way into a meeting opens. */
const EARLY = 15 * 60_000;

const ICONS: Readonly<Record<string, string>> = {
  task: 'las la-tasks', phone_call: 'las la-phone', meeting: 'las la-calendar', visit: 'las la-map-marker', email: 'las la-envelope',
};

/** The sign of a kind of activity. */
export function activityIcon(kind: string): string {
  return ICONS[kind] ?? ICONS['task'];
}

/** The record an activity is about. */
export interface About {
  entity: string;
  id: string;
}

export interface Activity {
  id: string;
  version: number;
  kind: string;
  subject: string;
  status: string;
  due: string | null;
  finished: string | null;
  owner: string | null;
  minutes: number | null;
  link: string | null;
}

/** Something still to be done. */
export interface Planned {
  kind: Plan;
  subject: string;
  due: string | null;
  minutes?: number | null;
  /** The service a video meeting is held with. */
  video?: VideoService | null;
  /** The same for a second try: whatever the first one got done is not done again. */
  key: string;
}

/** A call that was made. */
export interface MadeCall {
  subject: string;
  at: string;
  direction: 'inbound' | 'outbound';
  minutes: number | null;
  outcome: string;
  notes: string;
  /** What comes next; empty when nothing does. */
  next: string;
  nextDue: string | null;
  key: string;
}

function activityOf({ id, row_version, data }: EntityRecord): Activity {
  const text = (name: string) => (data[name] == null || data[name] === '' ? null : String(data[name]));
  return {
    id, version: row_version, kind: text('activity_type') ?? 'task', subject: text('subject') ?? '', status: text('status') ?? 'open',
    due: text('due_at'), finished: text('completed_at'), owner: text('owner_ref'), minutes: Number(data['duration_minutes']) || null, link: text('meeting_url'),
  };
}

/** What is still to be done: what is due first on top, what has no day at the end. */
export function toDo(rows: readonly Activity[]): Activity[] {
  const at = ({ due }: Activity) => (Number.isNaN(Date.parse(due ?? '')) ? Infinity : Date.parse(due!));
  return rows.filter(row => row.status === 'open').sort((a, b) => at(a) - at(b) || a.subject.localeCompare(b.subject));
}

/** What is done or called off, the latest first. */
export function over(rows: readonly Activity[]): Activity[] {
  const at = ({ finished }: Activity) => Date.parse(finished ?? '') || 0;
  return rows.filter(row => row.status !== 'open').sort((a, b) => at(b) - at(a));
}

export function isOverdue({ status, due }: Pick<Activity, 'status' | 'due'>, now = Date.now()): boolean {
  return status === 'open' && Date.parse(due ?? '') < now;
}

/** The way into a video meeting, from a quarter of an hour before it starts until it ends; only an address of the web is one. */
export function joinLink({ status, link, due, minutes }: Pick<Activity, 'status' | 'link' | 'due' | 'minutes'>, now = Date.now()): string | null {
  if (status !== 'open' || !link || !URL.canParse(link)) return null;
  const { protocol, href } = new URL(link);
  if (protocol !== 'https:' && protocol !== 'http:') return null;
  const start = Date.parse(due ?? '');
  return Number.isNaN(start) || (now >= start - EARLY && now <= start + (minutes ?? USUAL_MINUTES) * 60_000) ? href : null;
}

/** The tasks, calls and meetings of a record. */
@Injectable({ providedIn: 'root' })
export class Activities {
  private readonly records = inject(EntityService);
  private readonly sdk = inject(SdkService);

  /** What a record has, the newest first, and how much that is in all. */
  of({ entity, id }: About): Observable<{ rows: Activity[]; total: number }> {
    const filters = [{ field: 'entity_name', op: 'eq' as const, value: entity }, { field: 'record_id', op: 'eq' as const, value: id }];
    return this.records.list(ACTIVITY, { filters, sorts: [{ field: 'created_at', dir: 'desc' }], limit: MOST })
      .pipe(map(({ data, meta }) => ({ rows: data.map(activityOf), total: meta.total })));
  }

  /** Plans something. A video meeting is set up with its service first, so that the activity holds the way in. */
  plan({ entity, id }: About, { kind, subject, due, minutes, video, key }: Planned): Observable<unknown> {
    const values = {
      entity_name: entity, record_id: id, activity_type: kind, subject,
      ...(due && { due_at: due }), ...(minutes && { duration_minutes: minutes }), ...(kind === 'phone_call' && { direction: 'outbound' }),
    };
    if (!video || !due) return this.records.create(ACTIVITY, values, { idempotencyKey: key });
    const end = new Date(Date.parse(due) + (minutes ?? USUAL_MINUTES) * 60_000).toISOString();
    return this.sdk.post<{ provider: string; id: string; join_url: string }>('/api/v1/me/meetings', { body: { provider: video, subject, start: due, end } }, { idempotencyKey: `${key}-meeting` }).pipe(
      concatMap(meeting => this.records.create(ACTIVITY, { ...values, meeting_provider: meeting.provider, meeting_id: meeting.id, meeting_url: meeting.join_url }, { idempotencyKey: key })),
    );
  }

  /** Writes down a call that was made: it is over, and what comes next is planned as a task. */
  logCall(about: About, { subject, at, direction, minutes, outcome, notes, next, nextDue, key }: MadeCall): Observable<unknown> {
    return this.records.create(ACTIVITY, {
      entity_name: about.entity, record_id: about.id, activity_type: 'phone_call', subject, direction,
      ...(minutes && { duration_minutes: minutes }), ...(outcome && { outcome }), ...(notes && { description: notes }),
    }, { idempotencyKey: key }).pipe(
      // Every activity starts open; only then can it be finished.
      concatMap(({ id, row_version }) => this.finish({ id, version: row_version }, at, `${key}-done`)),
      concatMap(done => (next ? this.plan(about, { kind: 'task', subject: next, due: nextDue, key: `${key}-next` }) : of(done))),
    );
  }

  finish({ id, version }: Pick<Activity, 'id' | 'version'>, at = new Date().toISOString(), key?: string): Observable<unknown> {
    return this.records.update(ACTIVITY, id, { status: 'completed', completed_at: at }, version, key ? { idempotencyKey: key } : {});
  }
}
