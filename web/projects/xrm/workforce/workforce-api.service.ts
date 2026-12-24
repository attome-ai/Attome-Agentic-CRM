import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import type { ApiComponents } from '@attome/base';
import { type QueryFilter, QueryService } from '@attome/xrm/core/query/data';
import { Observable, catchError, forkJoin, map, of, switchMap } from 'rxjs';

type Schemas = ApiComponents['schemas'];
export type ScheduleSummary = Schemas['ScheduleSummary'];
export type AssignmentView = Schemas['AssignmentView'];
export type LiveRow = Schemas['LiveRow'];
export type SwapResult = Schemas['SwapResult'];
export type OfferState = Schemas['OfferState'];

/** A team that is planned together. */
export interface PlanningGroup {
  id: string;
  name: string;
  /** During the day extra hours and time off are proposed for it. */
  watched: boolean;
}

/** What a plan is made from: who is in the group, and the shifts they can work. */
export interface PlanBasis { members: number; templates: number }

/** One day of a schedule's coverage, stretch by stretch: how many people are needed and how many there are. */
export interface DayCoverage {
  day: string;
  requirement: number[];
  after: number[];
}

/** A schedule with its shifts and its coverage. */
export interface ScheduleDetail extends ScheduleSummary {
  assignments: AssignmentView[];
  coverage: DayCoverage[];
}

/** A shift somebody wants to give to a colleague. */
export interface Swap {
  id: string;
  shift: string;
  from: string | null;
  to: string | null;
  start: string | null;
  end: string | null;
  reason: string | null;
  asked: string | null;
}

/** Extra hours or time off, proposed or sent to people. */
export interface Offer {
  id: string;
  group: string | null;
  kind: string | null;
  start: string | null;
  end: string | null;
  people: number | null;
  reason: string | null;
}

/** One of a planning group's measures: a percentage, or hours for `overtime`; null when there is nothing to measure it on. */
export interface Measure {
  key: string;
  value: number | null;
  target: number | null;
  /** The address of the page that shows what is behind it. */
  drill: string;
}

type Row = Record<string, unknown>;

/** Most records read for one question. */
const MANY = 1000;

function text(row: Row, name: string): string | null {
  const value = row[name];
  return typeof value === 'string' && value.trim() ? value : null;
}

function different(ids: readonly (string | null)[]): string[] {
  return [...new Set(ids.filter(id => id !== null))];
}

/** The coverage a schedule carries; whatever else stands there is none. */
export function coverageDays(raw: unknown): DayCoverage[] {
  if (!Array.isArray(raw)) return [];
  const counts = (value: unknown): number[] => Array.isArray(value) ? value.map(one => typeof one === 'number' ? one : 0) : [];
  return raw
    .filter((day): day is Row => day !== null && typeof day === 'object')
    .map(day => ({ day: String(day['day'] ?? ''), requirement: counts(day['requirement']), after: counts(day['after']) }));
}

/** Schedules, swaps, offers and measures of the workforce app. */
@Injectable({ providedIn: 'root' })
export class WorkforceApiService {
  private readonly sdk = inject(SdkService);
  private readonly query = inject(QueryService);

  groups(): Observable<PlanningGroup[]> {
    return this.rows('wfm_planning_group', [], 'name').pipe(
      map(rows => rows.map(row => ({ id: String(row['id']), name: text(row, 'name') ?? '', watched: row['intraday_enabled'] === true }))),
    );
  }

  /** The people planned in a group. */
  members(group: string): Observable<string[]> {
    return this.rows('wfm_group_member', [{ field: 'planning_group_ref', op: 'eq', value: group }]).pipe(map(rows => different(rows.map(row => text(row, 'user_ref')))));
  }

  basis(group: string): Observable<PlanBasis> {
    return forkJoin({
      members: this.members(group),
      templates: this.rows('wfm_shift_template', [{ field: 'planning_group_ref', op: 'eq', value: group }]),
    }).pipe(map(found => ({ members: found.members.length, templates: found.templates.length })));
  }

  /** The planning groups a person is in, and everybody else in them. */
  team(person: string): Observable<{ groups: string[]; people: string[] }> {
    return this.rows('wfm_group_member', [{ field: 'user_ref', op: 'eq', value: person }]).pipe(
      map(rows => different(rows.map(row => text(row, 'planning_group_ref')))),
      switchMap(groups => groups.length
        ? this.rows('wfm_group_member', [{ field: 'planning_group_ref', op: 'in', value: groups }]).pipe(
          map(rows => ({ groups, people: different(rows.map(row => text(row, 'user_ref'))).filter(one => one !== person) })),
        )
        : of({ groups, people: [] })),
    );
  }

  /** A group's schedules, the latest first. */
  schedules(group: string): Observable<ScheduleSummary[]> {
    return this.sdk.get<{ items: ScheduleSummary[] }>('/api/v1/workforce/schedules', { query: { group_id: group, page_size: '50' } }).pipe(map(page => page.items));
  }

  schedule(id: string): Observable<ScheduleDetail> {
    return this.sdk.get<Omit<ScheduleDetail, 'coverage'> & { coverage: unknown }>(`/api/v1/workforce/schedules/${id}`).pipe(
      map(found => ({ ...found, coverage: coverageDays(found.coverage) })),
    );
  }

  build(group: string, from: string, to: string): Observable<{ run_id: string }> {
    return this.sdk.post(`/api/v1/workforce/groups/${group}/schedules/build`, { body: { from, to } });
  }

  publish(schedule: ScheduleSummary): Observable<unknown> {
    return this.sdk.post(`/api/v1/workforce/schedules/${schedule.id}/publish`, { body: {}, ifMatch: schedule.row_version });
  }

  move(shift: AssignmentView, change: { user_id?: string; start_at?: string; end_at?: string; reason?: string }): Observable<AssignmentView> {
    return this.sdk.patch(`/api/v1/workforce/assignments/${shift.id}`, { body: change, ifMatch: shift.row_version });
  }

  /** The swaps that wait for a planner, for shifts on the group's schedules. */
  swaps(group: string): Observable<Swap[]> {
    return this.waitingSwaps().pipe(
      switchMap(waiting => waiting.length
        ? forkJoin({
          shifts: this.rows('wfm_shift_assignment', [{ field: 'id', op: 'in', value: different(waiting.map(row => text(row, 'from_assignment_ref'))) }]),
          schedules: this.schedules(group),
        }).pipe(map(({ shifts, schedules }) => {
          const known = new Map(shifts.map(row => [String(row['id']), row]));
          const here = new Set(schedules.map(one => one.id));
          return waiting.map(row => ({ row, shift: known.get(text(row, 'from_assignment_ref') ?? '') }))
            // A shift nobody can read any more belongs to no group: every planner may clear it away.
            .filter(({ shift }) => !shift || here.has(text(shift, 'schedule_ref') ?? ''))
            .map(({ row, shift = {} }) => ({
              id: String(row['id']), shift: text(row, 'from_assignment_ref') ?? '', to: text(row, 'to_user_ref'), reason: text(row, 'reason'), asked: text(row, 'created_at'),
              from: text(shift, 'user_ref'), start: text(shift, 'start_at'), end: text(shift, 'end_at'),
            }));
        }))
        : of([])),
    );
  }

  decide(swap: string, approve: boolean): Observable<SwapResult> {
    return this.sdk.post(`/api/v1/workforce/swaps/${swap}/decide`, { body: { approve } });
  }

  /** What is proposed for a group's day and not sent yet, the soonest first. */
  proposals(group: string): Observable<Offer[]> {
    return this.offers('proposed').pipe(map(all => all.filter(one => one.group === group)));
  }

  send(offer: string): Observable<OfferState> {
    return this.sdk.post(`/api/v1/workforce/offers/${offer}/send`, { body: {} });
  }

  live(group: string): Observable<LiveRow[]> {
    return this.sdk.get('/api/v1/workforce/adherence/live', { query: { group } });
  }

  /** The group's measures from one day to another, at most 31 days. */
  measures(group: string, from: string, to: string): Observable<Measure[]> {
    return this.sdk.get<{ kpis: Measure[] }>(`/api/v1/workforce/groups/${group}/kpis`, { query: { from, to } }).pipe(map(found => found.kpis));
  }

  /** The signed-in person's own published shifts. */
  mySchedule(from: string, to: string): Observable<AssignmentView[]> {
    return this.sdk.get('/api/v1/workforce/me/schedule', { query: { from, to } });
  }

  /** The offers people can still take. */
  openOffers(): Observable<Offer[]> {
    return this.offers('sent');
  }

  /** The shifts that already wait for a planner because somebody wants to give them away; none for whoever may not see swaps. */
  asked(): Observable<string[]> {
    return this.waitingSwaps().pipe(map(rows => different(rows.map(row => text(row, 'from_assignment_ref')))), catchError(() => of([])));
  }

  giveAway(shift: string, to: string, reason: string): Observable<SwapResult> {
    return this.sdk.post('/api/v1/workforce/swaps', { body: { assignment_id: shift, to_user_id: to, reason: reason || null } });
  }

  accept(offer: string): Observable<OfferState> {
    return this.sdk.post(`/api/v1/workforce/offers/${offer}/accept`, { body: {} });
  }

  private waitingSwaps(): Observable<Row[]> {
    return this.rows('wfm_swap_request', [{ field: 'status', op: 'in', value: ['requested', 'accepted'] }]);
  }

  private offers(status: string): Observable<Offer[]> {
    return this.rows('wfm_offer', [{ field: 'status', op: 'eq', value: status }]).pipe(
      map(rows => rows.map(row => ({
        id: String(row['id']), group: text(row, 'planning_group_ref'), kind: text(row, 'kind'), start: text(row, 'start_at'), end: text(row, 'end_at'),
        people: typeof row['people'] === 'number' ? row['people'] : null, reason: text(row, 'reason'),
      })).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))),
    );
  }

  private rows(entity: string, filters: QueryFilter[], order = ''): Observable<Row[]> {
    return this.query.execute({ entity, filters, order_by: order, page_size: MANY }).pipe(map(answer => answer.data.records));
  }
}
