import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LiveChannel, LiveRecords, LocalFormat, SdkService, TranslatePipe, addDays } from '@attome/base';
import { MessageComponent, ModalComponent, PageHeaderComponent, PeriodBarComponent, StatusComponent, Tone } from '@attome/base/ui';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { QueryService } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { Observable, catchError, concatMap, finalize, forkJoin, from, map, of, tap } from 'rxjs';

import { MapPoint, PointsMapComponent } from '../map/points-map.component';
import { PlanPlace, layOut, placeBetween } from './plan';

/** The hours of the day the board shows, unless a job lies outside them. */
export const DAY_FROM_HOUR = 6;
export const DAY_TO_HOUR = 20;

const HOUR = 3_600_000;

/** A technician row: the technician profile and the user it names. */
export interface BoardTechnician {
  profileId: string;
  userId: string;
  name: string;
  /** I3-T2: where the technician starts the day (`base_latitude`/`base_longitude`). */
  baseLat?: number | null;
  baseLng?: number | null;
  /** I3-T2: the technician's last check-in today, only when they consented
   * to share their location with it (`activity.location_consent`). */
  lastLat?: number | null;
  lastLng?: number | null;
}

/** I3-T2: each user's latest consented check-in among `activities` (newest
 * first): an activity counts only when `location_consent` is true and both
 * coordinates are present. Pure. */
export function lastKnownLocations(activities: Record<string, unknown>[]): Map<string, { lat: number; lng: number }> {
  const out = new Map<string, { lat: number; lng: number }>();
  for (const a of activities) {
    const owner = a['owner_id'];
    if (typeof owner !== 'string' || out.has(owner) || a['location_consent'] !== true) continue;
    const lat = coordinate(a['check_in_latitude']);
    const lng = coordinate(a['check_in_longitude']);
    if (lat != null && lng != null) out.set(owner, { lat, lng });
  }
  return out;
}

/** A job on the board (`work_order`). */
export interface BoardJob {
  id: string;
  title: string;
  start: string | null;
  end: string | null;
  assignedTo: string | null;
  rowVersion: number;
  account?: string | null;
  priority?: string | null;
  status?: string | null;
  /** I3-T2: the job site (`site_latitude`/`site_longitude`). */
  lat?: number | null;
  lng?: number | null;
}

/** A coordinate a record field holds, or `null`. Pure. */
export function coordinate(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** I3-T2: the board's map points: each job at its site (waiting jobs in the
 * warning tone) and each technician at their base. Pure. */
export function boardPoints(
  jobs: BoardJob[], technicians: BoardTechnician[], baseLabel: (name: string) => string,
  lastLabel: (name: string) => string = baseLabel,
): MapPoint[] {
  const points: MapPoint[] = [];
  for (const j of jobs) {
    if (j.lat == null || j.lng == null || Math.abs(j.lat) > 90 || Math.abs(j.lng) > 180) continue;
    points.push({ id: j.id, label: j.title, lat: j.lat, lng: j.lng, tone: j.assignedTo ? 'primary' : 'warning' });
  }
  for (const t of technicians) {
    if (t.baseLat == null || t.baseLng == null || Math.abs(t.baseLat) > 90 || Math.abs(t.baseLng) > 180) continue;
    points.push({ id: `technician:${t.profileId}`, label: baseLabel(t.name), lat: t.baseLat, lng: t.baseLng, tone: 'success' });
  }
  for (const t of technicians) {
    if (t.lastLat == null || t.lastLng == null || Math.abs(t.lastLat) > 90 || Math.abs(t.lastLng) > 180) continue;
    points.push({ id: `technician-now:${t.profileId}`, label: lastLabel(t.name), lat: t.lastLat, lng: t.lastLng, tone: 'primary' });
  }
  return points;
}

/** A proposed visit from the day plan (I2-T2's `Ghost`). */
export interface BoardGhost {
  work_order_id: string;
  technician_id: string;
  sequence: number;
  start: string;
  end: string;
  travel_minutes: number;
}

/** Where a visit sits between two instants; without an end it counts as an hour. Pure. */
export function barGeometry(start: string | null, end: string | null, lo: number, hi: number): PlanPlace | null {
  const s = start ? Date.parse(start) : NaN;
  return placeBetween(s, end ? Date.parse(end) : s + HOUR, lo, hi);
}

/** The hours the board shows: the working day, longer where a job starts
 * before it or ends after it. `midnight` is the day's start. Pure. */
export function boardHours(stretches: readonly { start: string | null; end: string | null }[], midnight: number): number[] {
  let lo = DAY_FROM_HOUR;
  let hi = DAY_TO_HOUR;
  for (const s of stretches) {
    if (!s.start) continue;
    const start = (Date.parse(s.start) - midnight) / HOUR;
    const end = s.end ? (Date.parse(s.end) - midnight) / HOUR : start + 1;
    if (Number.isNaN(start) || start < 0 || start >= 24) continue;
    lo = Math.min(lo, Math.floor(start));
    hi = Math.max(hi, Math.min(24, Math.ceil(end)));
  }
  return Array.from({ length: hi - lo }, (_, i) => lo + i);
}

interface CandidateList { work_order_id: string; rules: string[]; candidates: { user_id: string }[] }

/** One bar on a technician's row: a job, or a visit the planner proposes. */
interface Visit { id: string; start: string | null; end: string | null; job?: BoardJob; ghost?: BoardGhost }

/** What the board says after an action, or when one was refused. */
interface Said { tone: Tone; text: string }

const RULES: readonly string[] = ['skills', 'parts', 'hours', 'territory'];

/**
 * I3-T1: the dispatch board: a row per technician (`technician_profile`), the
 * day's work orders as bars on it, and the ones nobody has beside it. A job is
 * dragged onto a technician, or opened to choose one. Either way the hard
 * rules (I2-T1: skills, area, hours, van parts) are asked first and somebody
 * who does not fit is refused; the assignment is written with the job's row
 * version, so the server checks again and a stale board is told so. "Propose
 * the day" asks the planner (I2-T2) for visits, each taken or dropped on its
 * own or all at once. Times are the reader's own, and run in the reading
 * direction.
 */
@Component({
  selector: 'xrm-resource-board',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddRecordComponent, AppMissingComponent, MessageComponent, ModalComponent, PageHeaderComponent, PeriodBarComponent, PointsMapComponent,
    RecordNameComponent, RouterLink, StatusComponent, TranslatePipe,
  ],
  templateUrl: './resource-board.component.html',
  styles: `
    .rb-step { flex: none; inline-size: 1.5rem; block-size: 1.5rem; padding: 0; border: 0; border-radius: var(--radius); background: none; color: inherit; cursor: pointer; }
    .rb-step:hover { background: var(--color-accent-soft); }
    .rb-jobs li { cursor: grab; }
  `,
})
export class ResourceBoardComponent {
  private readonly sdk = inject(SdkService);
  private readonly query = inject(QueryService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly live = inject(LiveChannel);
  private readonly router = inject(Router);
  protected readonly format = inject(LocalFormat);

  /** The day in the address (`?day=2026-12-23`); today when there is none. */
  readonly day = input<string | undefined>(undefined);

  readonly date = linkedSignal(() => this.day() ?? this.format.today());
  readonly missing = signal(false);
  readonly error = signal('');
  /** `null` until they were fetched once. */
  readonly technicians = signal<BoardTechnician[] | null>(null);
  readonly jobs = signal<BoardJob[]>([]);
  readonly ghosts = signal<BoardGhost[]>([]);
  readonly said = signal<Said | null>(null);
  readonly busy = signal(false);
  /** The job whose panel is open, who fits it, and who was picked. */
  readonly opened = signal<string | null>(null);
  readonly fits = signal<CandidateList | null>(null);
  readonly picked = signal('');
  private readonly now = signal(Date.now());
  private dragged: BoardJob | null = null;
  private readonly candidates = new Map<string, CandidateList>();
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly formOf = entityFormRoute;
  protected readonly isToday = computed(() => this.date() === this.format.today());
  private readonly midnight = computed(() => this.format.at(this.date()).getTime());
  protected readonly hours = computed(() => boardHours([...this.jobs(), ...this.ghosts()], this.midnight()));
  private readonly range = computed(() => {
    const hours = this.hours();
    return { lo: this.format.at(this.date(), hours[0] * 60).getTime(), hi: this.format.at(this.date(), (hours[hours.length - 1] + 1) * 60).getTime() };
  });
  readonly unassigned = computed(() => this.jobs().filter(j => !j.assignedTo));
  /** Each technician with their jobs and proposed visits, laid out over the day. */
  protected readonly rows = computed(() => {
    const { lo, hi } = this.range();
    const jobs = this.jobs();
    const ghosts = this.ghosts();
    return (this.technicians() ?? []).map(technician => {
      const own = jobs.filter(j => j.assignedTo === technician.userId);
      const visits: Visit[] = [
        ...own.map(job => ({ id: job.id, start: job.start, end: job.end, job })),
        ...ghosts.filter(g => g.technician_id === technician.userId).map(ghost => ({ id: ghost.work_order_id, start: ghost.start, end: ghost.end, ghost })),
      ];
      return { technician, count: own.length, ...layOut(visits, v => barGeometry(v.start, v.end, lo, hi)) };
    });
  });
  protected readonly job = computed(() => this.jobs().find(j => j.id === this.opened()) ?? null);
  /** The technicians who fit the open job. */
  protected readonly fitting = computed(() => {
    const ids = new Set(this.fits()?.candidates.map(c => c.user_id));
    return (this.technicians() ?? []).filter(t => ids.has(t.userId));
  });
  /** How far the day has gone, on today's board. */
  protected readonly nowAt = computed(() => {
    const { lo, hi } = this.range();
    const at = this.now();
    return at > lo && at < hi ? ((at - lo) / (hi - lo)) * 100 : null;
  });
  /** I3-T2: jobs and technicians on the map. */
  readonly mapPoints = computed(() =>
    boardPoints(this.jobs(), this.technicians() ?? [],
      name => this.lang.translate('resourceBoard.base', { name }),
      name => this.lang.translate('resourceBoard.lastSeen', { name })));

  constructor() {
    effect(() => {
      const date = this.date();
      untracked(() => { this.ghosts.set([]); this.opened.set(null); this.load(date); });
    });
    // I3-T2: a work order or technician changed anywhere: the board reloads
    // (once a second at most), so the map and the rows follow live.
    const unwatch = ['work_order', 'technician_profile', 'activity'].map(entity => this.live.watch(entity));
    const sub = this.live.records.subscribe(frame => this.onLive(frame));
    const clock = setInterval(() => this.now.set(Date.now()), 60_000);
    inject(DestroyRef).onDestroy(() => {
      unwatch.forEach(stop => stop());
      sub.unsubscribe();
      clearInterval(clock);
      if (this.reloadTimer) clearTimeout(this.reloadTimer);
    });
  }

  /** Shows a day and keeps it in the address. */
  show(day: string): void {
    if (!day) return;
    this.said.set(null);
    this.date.set(day);
    void this.router.navigate([], { queryParams: { day }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  shift(days: number): void {
    this.show(addDays(this.date(), days));
  }

  hour(h: number): string {
    return this.format.time(this.format.at(this.date(), h * 60));
  }

  times(stretch: { start: string | null; end: string | null }): string {
    if (!stretch.start) return '';
    return stretch.end ? `${this.format.time(stretch.start)} \u2013 ${this.format.time(stretch.end)}` : this.format.time(stretch.start);
  }

  titleOf(jobId: string): string {
    return this.jobs().find(j => j.id === jobId)?.title ?? this.lang.translate('names.unnamed');
  }

  dragStart(job: BoardJob): void {
    this.dragged = job;
  }

  /** Gives the dragged job to `tech` once the hard rules allow it. */
  drop(event: Event, tech: BoardTechnician): void {
    event.preventDefault();
    const job = this.dragged;
    this.dragged = null;
    if (!job || job.assignedTo === tech.userId) return;
    this.said.set(null);
    this.candidatesOf(job.id).subscribe(list => {
      if (!list) return;
      if (list.candidates.some(c => c.user_id === tech.userId)) this.run(this.assign(job, tech.userId));
      else this.said.set({ tone: 'warning', text: this.lang.translate('resourceBoard.refused', { name: tech.name, rules: this.rules(list.rules) }) });
    });
  }

  /** Opens a job to give it to somebody without dragging. */
  open(job: BoardJob): void {
    this.said.set(null);
    this.fits.set(null);
    this.picked.set(job.assignedTo ?? '');
    this.opened.set(job.id);
    this.candidatesOf(job.id).subscribe(list => { if (this.opened() === job.id) this.fits.set(list ?? { work_order_id: job.id, rules: [], candidates: [] }); });
  }

  give(): void {
    const job = this.job();
    const who = this.picked();
    if (!job || !who) return;
    this.run(this.assign(job, who).pipe(tap(done => { if (done) this.opened.set(null); })));
  }

  /** The rules that were checked, in words. */
  rules(names: readonly string[]): string {
    return this.format.list(names.filter(name => RULES.includes(name)).map(name => this.lang.translate(`resourceBoard.rule.${name}`)));
  }

  /** Puts a proposed visit on the board for real. */
  accept(g: BoardGhost): void {
    this.run(this.take(g));
  }

  acceptAll(): void {
    this.run(from([...this.ghosts()]).pipe(concatMap(g => this.take(g))));
  }

  reject(g: BoardGhost): void {
    this.ghosts.update(list => list.filter(x => x.work_order_id !== g.work_order_id));
  }

  /** Asks the planner for the day's visits. */
  propose(): void {
    this.said.set(null);
    this.run(this.sdk.post<{ assignments: BoardGhost[]; unassigned: string[] }>('/api/v1/service/day-plans/propose', { body: { date: this.date() } }).pipe(
      tap(plan => {
        this.ghosts.set(plan.assignments);
        if (!plan.assignments.length) this.said.set({ tone: 'info', text: this.lang.translate('resourceBoard.nothingProposed') });
      }),
      catchError((e: ApiError) => this.failed(e)),
    ));
  }

  /** I3-T2: one reload a second at most while changes arrive. */
  onLive(frame: LiveRecords): void {
    const relevant = 'overflow' in frame
      || frame.changes.some(c => c.entity === 'work_order' || c.entity === 'technician_profile' || c.entity === 'activity');
    if (!relevant || this.reloadTimer) return;
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.load(this.date());
    }, 1000);
  }

  protected retry(): void {
    this.load(this.date());
  }

  private run(work: Observable<unknown>): void {
    this.busy.set(true);
    work.pipe(finalize(() => this.busy.set(false))).subscribe();
  }

  private take(g: BoardGhost): Observable<boolean> {
    const job = this.jobs().find(j => j.id === g.work_order_id);
    if (!job) return of(false);
    return this.assign(job, g.technician_id, { scheduled_start: g.start, scheduled_end: g.end }).pipe(tap(done => { if (done) this.reject(g); }));
  }

  private candidatesOf(jobId: string): Observable<CandidateList | null> {
    const cached = this.candidates.get(jobId);
    if (cached) return of(cached);
    return this.sdk.get<CandidateList>(`/api/v1/service/work-orders/${encodeURIComponent(jobId)}/candidates`).pipe(
      tap(list => this.candidates.set(jobId, list)),
      catchError((e: ApiError) => this.failed(e).pipe(map(() => null))),
    );
  }

  private assign(job: BoardJob, userId: string, times: { scheduled_start?: string; scheduled_end?: string } = {}): Observable<boolean> {
    return this.entities.update('work_order', job.id, { assigned_to: userId, ...times }, job.rowVersion).pipe(
      map(saved => {
        const rowVersion = Number((saved as unknown as { row_version?: number }).row_version ?? job.rowVersion + 1);
        this.jobs.update(list => list.map(j => (j.id === job.id
          ? { ...j, assignedTo: userId, rowVersion, start: times.scheduled_start ?? j.start, end: times.scheduled_end ?? j.end }
          : j)));
        return true;
      }),
      catchError((e: ApiError) => {
        if (e.status !== 409) return this.failed(e);
        this.said.set({ tone: 'warning', text: this.lang.translate('resourceBoard.stale') });
        this.load(this.date());
        return of(false);
      }),
    );
  }

  private failed(e: ApiError): Observable<boolean> {
    this.said.set({ tone: 'danger', text: this.lang.errorText(e) });
    return of(false);
  }

  private load(date: string): void {
    const lo = this.format.at(date).toISOString();
    const hi = this.format.at(addDays(date, 1)).toISOString();
    this.error.set('');
    this.candidates.clear();
    forkJoin({
      techs: this.query.execute({ entity: 'technician_profile', page: 1, page_size: 200, filters: [] }),
      jobs: this.query.execute({
        entity: 'work_order', page: 1, page_size: 200,
        filters: [{ field: 'scheduled_start', op: 'gte', value: lo }, { field: 'scheduled_start', op: 'lt', value: hi }],
      }),
      // The day's check-ins: a technician who consented shows where they last
      // checked in. Optional: a deployment without activities still loads.
      checkins: this.query.execute({
        entity: 'activity', page: 1, page_size: 200, order_by: 'modified_at', order_dir: 'desc',
        filters: [{ field: 'modified_at', op: 'gte', value: lo }, { field: 'modified_at', op: 'lt', value: hi }],
      }).pipe(catchError(() => of(null))),
    }).subscribe({
      next: res => {
        if (date !== this.date()) return;
        const seen = lastKnownLocations(res.checkins?.data.records ?? []);
        this.technicians.set(res.techs.data.records.filter(r => r['user_ref']).map(r => technician(r, seen)));
        this.jobs.set(res.jobs.data.records.map(r => jobOf(r)));
      },
      error: (e: ApiError) => {
        if (e.status === 404) this.missing.set(true);
        else if (this.technicians()) this.said.set({ tone: 'danger', text: this.lang.errorText(e) });
        else this.error.set(this.lang.errorText(e));
      },
    });
  }
}

function technician(r: Record<string, unknown>, seen: Map<string, { lat: number; lng: number }>): BoardTechnician {
  const userId = String(r['user_ref']);
  return {
    profileId: String(r['id']), userId, name: String(r['name'] ?? ''),
    baseLat: coordinate(r['base_latitude']), baseLng: coordinate(r['base_longitude']),
    lastLat: seen.get(userId)?.lat ?? null, lastLng: seen.get(userId)?.lng ?? null,
  };
}

function jobOf(r: Record<string, unknown>): BoardJob {
  const text = (field: string): string | null => (r[field] ? String(r[field]) : null);
  return {
    id: String(r['id']), title: text('title') ?? text('work_order_number') ?? '',
    start: text('scheduled_start'), end: text('scheduled_end'), assignedTo: text('assigned_to'), rowVersion: Number(r['row_version'] ?? 0),
    account: text('account_ref'), priority: text('priority'), status: text('status'),
    lat: coordinate(r['site_latitude']), lng: coordinate(r['site_longitude']),
  };
}
