import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, Page, SdkService, TranslatePipe, addDays, daysBetween, weekStart } from '@attome/base';
import { MessageComponent, PageHeaderComponent, PagerComponent, PeriodBarComponent, Tone } from '@attome/base/ui';
import { EntityService, entityFormRoute } from '@attome/xrm/core/entity/data';
import { AddRecordComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { QueryService } from '@attome/xrm/core/query/data';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { Subscription, catchError, finalize, forkJoin, of } from 'rxjs';

import { PlanPlace, layOut, placeBetween } from './plan';

/** The weeks the board shows by default. */
export const BOOKING_WEEKS = 8;

/** The share a click books a person at. */
export const DEFAULT_ALLOCATION_PERCENT = 50;

/** People on one page of the board. */
const PAGE_SIZE = 50;

/** What a project's record type is called on the server. */
const PROJECT = 'attome_project';

/** One person's row: the capacity route's figures (M72). */
export interface BookingPerson {
  resource_id: string;
  resource_name?: string | null;
  capacity_hours: number;
  allocated_hours: number;
  utilization_pct: number;
  over_allocated: boolean;
}

/** A booking: one `resource_allocation` row; its days are `YYYY-MM-DD`. */
export interface Booking {
  id: string;
  userId: string;
  regardingEntity: string | null;
  regardingId: string | null;
  percent: number;
  start: string;
  end: string | null;
  rowVersion: number;
}

/** A leave period: one `resource_availability` row. */
export interface Leave {
  userId: string;
  start: string;
  end: string;
}

/** Where a range of days sits on the board from `from` over `days` days; an open end runs to the board's end. Pure. */
export function spanGeometry(start: string, end: string | null, from: string, days: number): PlanPlace | null {
  return placeBetween(daysBetween(from, start), end ? daysBetween(from, end) + 1 : days + 1, 0, days);
}

/**
 * V4-T1: project bookings: a row per person with how full they are (the
 * capacity route: working hours less leave, against what is booked), their
 * bookings (`resource_allocation`) as bars over the weeks shown, each on a
 * line of its own where two overlap, and their leave
 * (`resource_availability`) shaded behind. A booking is dragged to somebody
 * else, or opened to change it; the change is written with its row version,
 * so a stale board is told to look again. Opened for a project (`projectId`),
 * a click on a week of a person's row books them on it. The weeks run in the
 * reading direction.
 */
@Component({
  selector: 'xrm-booking-board',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AddRecordComponent, MessageComponent, PageHeaderComponent, PagerComponent, PeriodBarComponent, RecordNameComponent, RecordPickerComponent, RouterLink,
    TranslatePipe,
  ],
  templateUrl: './booking-board.component.html',
  styles: '.bb-team { inline-size: 14rem; }',
})
export class BookingBoardComponent {
  private readonly sdk = inject(SdkService);
  private readonly query = inject(QueryService);
  private readonly entities = inject(EntityService);
  private readonly names = inject(RecordNames);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  protected readonly format = inject(LocalFormat);

  /** The week the board starts with, in the address (`?start=2026-10-25`); this week when there is none. */
  readonly start = input<string | undefined>(undefined);
  // The router's component input binding sets an input the address does not
  // name to `undefined`, over its default.
  readonly weeks = input(BOOKING_WEEKS, { transform: (v: number | string | undefined) => Number(v) || BOOKING_WEEKS });
  /** The project a click books people on. */
  readonly projectId = input<string | null | undefined>(null);

  readonly projectType = PROJECT;
  readonly percent = DEFAULT_ALLOCATION_PERCENT;
  readonly pageSize = PAGE_SIZE;
  /** `null` until they were fetched once. */
  readonly people = signal<BookingPerson[] | null>(null);
  readonly total = signal(0);
  readonly bookings = signal<Booking[]>([]);
  readonly leave = signal<Leave[]>([]);
  readonly team = signal<string | null>(null);
  readonly page = signal(1);
  readonly error = signal('');
  readonly said = signal<{ tone: Tone; text: string } | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  private dragged: Booking | null = null;
  private request?: Subscription;

  protected readonly formOf = entityFormRoute;
  private readonly today = this.format.today();
  /** The first day shown: always a Sunday. */
  readonly from = linkedSignal(() => weekStart(this.start() ?? this.today));
  readonly days = computed(() => this.weeks() * 7);
  readonly to = computed(() => addDays(this.from(), this.days() - 1));
  readonly weekStarts = computed(() => Array.from({ length: this.weeks() }, (_, i) => addDays(this.from(), i * 7)));
  protected readonly thisWeek = weekStart(this.today);
  /** The middle of today, when it is on the board. */
  protected readonly todayAt = computed(() => {
    const at = daysBetween(this.from(), this.today) + 0.5;
    return at > 0 && at < this.days() ? (at / this.days()) * 100 : null;
  });
  /** Each person with their bookings laid out, and the weeks they are away. */
  protected readonly rows = computed(() => {
    const from = this.from();
    const days = this.days();
    return (this.people() ?? []).map(person => ({
      person,
      away: this.leave().filter(l => l.userId === person.resource_id).flatMap(l => spanGeometry(l.start, l.end, from, days) ?? []),
      ...layOut(this.bookings().filter(b => b.userId === person.resource_id), b => spanGeometry(b.start, b.end, from, days)),
    }));
  });

  constructor() {
    effect(() => {
      this.from();
      this.to();
      this.team();
      this.page();
      untracked(() => this.load());
    });
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
  }

  /** Starts the board with another week and keeps it in the address. */
  show(week: string): void {
    this.from.set(week);
    void this.router.navigate([], { queryParams: { start: week }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  shift(weeks: number): void {
    this.show(addDays(this.from(), weeks * 7));
  }

  choose(team: string | null): void {
    this.page.set(1);
    this.team.set(team);
  }

  share(percent: number): string {
    return this.format.percent(percent / 100);
  }

  /** "50% · Warehouse move": what the booking is for, once its name is known. */
  label(b: Booking): string {
    const name = this.names.record(b.regardingEntity, b.regardingId);
    return name ? `${this.share(b.percent)} · ${name}` : this.share(b.percent);
  }

  /** The label with its days, for whoever points at the bar. */
  hint(b: Booking): string {
    const days = b.end ? this.format.days(b.start, b.end) : this.lang.translate('bookingBoard.since', { day: this.format.day(b.start) });
    return `${this.label(b)} · ${days}`;
  }

  /** On a project's board: a booking for something else, which only shows how busy the person is. */
  isElsewhere(b: Booking): boolean {
    return !!this.projectId() && b.regardingId !== this.projectId();
  }

  dragStart(b: Booking): void {
    this.dragged = b;
  }

  /** Moves the dragged booking to `person`. */
  drop(event: Event, person: BookingPerson): void {
    event.preventDefault();
    const b = this.dragged;
    this.dragged = null;
    if (!b || b.userId === person.resource_id) return;
    this.begin();
    this.entities.update('resource_allocation', b.id, { user_id: person.resource_id }, b.rowVersion).pipe(finalize(() => this.busy.set(false))).subscribe({
      next: saved => {
        const rowVersion = Number((saved as unknown as { row_version?: number }).row_version ?? b.rowVersion + 1);
        this.bookings.update(list => list.map(x => (x.id === b.id ? { ...x, userId: person.resource_id, rowVersion } : x)));
        this.refreshCapacity();
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  /** Books `person` on the board's project for the week from `week`. */
  book(person: BookingPerson, week: string): void {
    const project = this.projectId();
    if (!project) return;
    this.begin();
    const body = {
      user_id: person.resource_id,
      regarding_entity: PROJECT,
      regarding_id: project,
      allocation_percent: this.percent,
      start_date: week,
      end_date: addDays(week, 6),
    };
    this.entities.create('resource_allocation', body).pipe(finalize(() => this.busy.set(false))).subscribe({
      next: saved => {
        const made = saved as unknown as { id: string; row_version?: number };
        this.bookings.update(list => [...list, {
          id: made.id, userId: person.resource_id, regardingEntity: body.regarding_entity, regardingId: project,
          percent: this.percent, start: week, end: body.end_date, rowVersion: Number(made.row_version ?? 0),
        }]);
        this.refreshCapacity();
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  load(): void {
    const from = this.from();
    const to = this.to();
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    this.request = forkJoin({
      people: this.capacity(),
      // The latest first: with more bookings than one page holds, those of the weeks shown are in it.
      bookings: this.query.execute({
        entity: 'resource_allocation', page: 1, page_size: 500, order_by: 'start_date', order_dir: 'desc',
        filters: [{ field: 'start_date', op: 'lte', value: to }],
      }),
      leave: this.query.execute({
        entity: 'resource_availability', page: 1, page_size: 500,
        filters: [{ field: 'leave_start', op: 'lte', value: to }, { field: 'leave_end', op: 'gte', value: from }],
      }),
    }).subscribe({
      next: found => {
        this.loading.set(false);
        this.people.set(found.people.items);
        this.total.set(found.people.total ?? found.people.items.length);
        this.bookings.set(found.bookings.data.records.map(bookingOf).filter(b => !b.end || b.end >= from));
        this.leave.set(found.leave.data.records.map(r => ({ userId: text(r['user_id']), start: day(r['leave_start']) ?? from, end: day(r['leave_end']) ?? to })));
      },
      error: (e: ApiError) => {
        this.loading.set(false);
        if (this.people()) this.said.set({ tone: 'danger', text: this.lang.errorText(e) });
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  private begin(): void {
    this.busy.set(true);
    this.said.set(null);
  }

  private failed(e: ApiError): void {
    this.said.set(e.status === 409
      ? { tone: 'warning', text: this.lang.translate('bookingBoard.stale') }
      : { tone: 'danger', text: this.lang.errorText(e) });
    if (e.status === 409) this.load();
  }

  private capacity() {
    return this.sdk.get<Page<BookingPerson>>('/api/v1/resources/capacity', { query: {
      from: this.from(), to: this.to(), page: String(this.page()), page_size: String(PAGE_SIZE), ...(this.team() ? { team: this.team()! } : {}),
    } });
  }

  private refreshCapacity(): void {
    this.capacity().pipe(catchError(() => of(null))).subscribe(page => { if (page) this.people.set(page.items); });
  }
}

const text = (value: unknown): string => String(value ?? '');
/** The day of a stored moment that stands for a whole day. */
const day = (value: unknown): string | null => (value ? String(value).slice(0, 10) : null);

function bookingOf(r: Record<string, unknown>): Booking {
  return {
    id: text(r['id']), userId: text(r['user_id']),
    regardingEntity: (r['regarding_entity'] as string | null) ?? null, regardingId: (r['regarding_id'] as string | null) ?? null,
    percent: Number(r['allocation_percent'] ?? 0), start: day(r['start_date']) ?? '', end: day(r['end_date']), rowVersion: Number(r['row_version'] ?? 0),
  };
}
