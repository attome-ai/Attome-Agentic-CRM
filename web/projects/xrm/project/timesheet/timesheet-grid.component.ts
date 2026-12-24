import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, linkedSignal, signal, untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { ApiError, AuthService, LangService, LocalFormat, SdkService, TranslatePipe, addDays, weekStart } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { ComboOption, MessageComponent, PageHeaderComponent, PeriodBarComponent, StatusComponent, Tone } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable, Subject, Subscription, catchError, concatMap, finalize, forkJoin, map, of, switchMap, tap } from 'rxjs';

import { ProjectService, TimesheetDecisionResponse } from '../services/project.service';

const TIMESHEET = 'project_timesheet';
const ENTRY = 'project_time_entry';
const WORK_ITEM = 'project_work_item';
/** What its owner may still change. */
const OPEN = new Set(['draft', 'rejected']);
/** Hours one box may hold. */
const MAX_HOURS = 24;

/** The week on screen as the server holds it; without an id nobody entered hours yet. */
interface Sheet {
  id: string | null;
  owner: string;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
}

/** The hours on one work item on one day, as saved. */
interface Entry {
  id: string;
  rowVersion: number;
  item: string;
  day: string;
  hours: number;
}

/** Hours somebody typed, on their way to the server. */
interface Change {
  week: string;
  item: string;
  day: string;
  hours: number;
}

/** `GET /api/v1/hr/availability`: the days a person is away on approved leave. */
interface Availability { away: string[] }

const key = (item: string, day: string): string => `${item}|${day}`;
const dayOf = (value: unknown): string => String(value ?? '').slice(0, 10);

/**
 * V3-T1: a week's timesheet: a row per work item, a column per day, hours in
 * each box. What is typed is saved box after box while the person goes on:
 * the week's `project_timesheet` is created with the first hours, and each
 * box is one `project_time_entry`. Days on approved leave take no hours.
 * Submitting sends the week for approval; from then on it can only be read,
 * unless it is rejected. With `?sheet=<id>` it shows that timesheet, and
 * whoever approves timesheets decides it here.
 */
@Component({
  selector: 'xrm-timesheet-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, PeriodBarComponent, RecordNameComponent, RecordPickerComponent, StatusComponent, TranslatePipe],
  templateUrl: './timesheet-grid.component.html',
  styles: `
    .ts-hours { inline-size: 4.5rem; text-align: end; }
    .ts-item { inline-size: 20rem; }
    td[data-today] { background: var(--color-accent-soft); }
    tfoot > tr > * { border-block-start: 1px solid var(--color-border); font-weight: 600; }
  `,
})
export class TimesheetGridComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly entities = inject(EntityService);
  private readonly project = inject(ProjectService);
  private readonly access = inject(AccessService);
  private readonly dialog = inject(DialogService);
  private readonly router = inject(Router);
  private readonly root = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly me = inject(AuthService).userId() ?? '';
  protected readonly format = inject(LocalFormat);

  /** A day of the week to show, in the address; this week when there is none. */
  readonly week = input<string | undefined>(undefined);
  /** The timesheet to show, whoever's it is. */
  readonly sheet = input<string | undefined>(undefined);

  readonly maxHours = MAX_HOURS;
  readonly workItem = WORK_ITEM;
  protected readonly today = this.format.today();
  protected readonly thisWeek = weekStart(this.today);
  readonly start = linkedSignal(() => weekStart(this.week() ?? this.today));
  readonly days = computed(() => Array.from({ length: 7 }, (_, i) => addDays(this.start(), i)));

  /** `null` until the week was fetched. */
  readonly current = signal<Sheet | null>(null);
  readonly entries = signal<ReadonlyMap<string, Entry>>(new Map());
  /** What was typed and is not saved yet. */
  private readonly typed = signal<ReadonlyMap<string, number>>(new Map());
  /** The work items on screen; one stays while the page is open, even when its last hours were cleared. */
  readonly items = signal<readonly string[]>([]);
  readonly away = signal<ReadonlySet<string>>(new Set());
  readonly loading = signal(false);
  /** The week shown was fetched. */
  readonly ready = signal(false);
  readonly busy = signal(false);
  readonly waiting = signal(0);
  readonly saved = signal(false);
  readonly error = signal('');
  readonly said = signal<{ tone: Tone; text: string } | null>(null);
  private readonly mayApprove = signal(false);

  /** The timesheet of each of this person's weeks, once it is known. */
  private readonly mine = new Map<string, string>();
  private readonly changes = new Subject<Change>();
  private request?: Subscription;

  readonly own = computed(() => this.current()?.owner === this.me);
  readonly editable = computed(() => this.ready() && this.own() && OPEN.has(this.current()?.status ?? ''));
  readonly canDecide = computed(() => this.current()?.status === 'submitted' && !this.own() && this.mayApprove());
  protected readonly heading = computed(() => {
    const owner = this.current()?.owner;
    if (!owner || this.own()) return this.lang.translate('timesheetGrid.title');
    return this.lang.translate('timesheetGrid.titleOf', { name: this.names.record(PERSON, owner) ?? '' });
  });
  /** What the week's state means for whoever looks at it. */
  protected readonly note = computed<{ tone: Tone; text: string } | null>(() => {
    const sheet = this.current();
    if (sheet?.status === 'approved' && sheet.decidedBy) {
      const name = this.names.record(PERSON, sheet.decidedBy);
      return name ? { tone: 'good', text: this.lang.translate('timesheetGrid.approvedBy', { name, day: this.format.day(sheet.decidedAt) }) } : null;
    }
    if (sheet?.status === 'rejected' && this.own()) return { tone: 'warning', text: this.lang.translate('timesheetGrid.sentBack') };
    if (sheet?.status === 'submitted' && this.own()) return { tone: 'info', text: this.lang.translate('timesheetGrid.waiting') };
    return null;
  });
  /** What the boxes show: the saved hours, with what was just typed on top. */
  readonly hours = computed(() => {
    const days = new Set(this.days());
    const shown = new Map<string, number>();
    for (const e of this.entries().values()) if (days.has(e.day)) shown.set(key(e.item, e.day), e.hours);
    for (const [at, value] of this.typed()) if (days.has(at.slice(-10))) shown.set(at, value);
    return shown;
  });
  readonly total = computed(() => this.sum(() => true));

  constructor() {
    this.access.ready().subscribe(() => this.mayApprove.set(this.access.hasPrivilege('project_timesheet.approve')));
    // One after the other: the second hours of a new week must find the timesheet the first ones made.
    this.changes.pipe(
      concatMap(change => this.write(change).pipe(
        catchError((e: ApiError) => { this.failed(e); this.load(); return of(null); }),
        finalize(() => this.settle(change)),
      )),
    ).subscribe();
    effect(() => {
      // A timesheet asked for by its id says itself which week it is.
      if (!this.sheet()) this.start();
      untracked(() => { this.items.set([]); this.ready.set(false); this.said.set(null); this.saved.set(false); this.load(); });
    });
    inject(DestroyRef).onDestroy(() => {
      this.request?.unsubscribe();
      // What was typed last is still written.
      this.changes.complete();
    });
  }

  /** Shows another week and keeps it in the address. */
  show(week: string): void {
    this.start.set(week);
    void this.router.navigate([], { queryParams: { week }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  shift(weeks: number): void {
    this.show(addDays(this.start(), weeks * 7));
  }

  at(item: string, day: string): number | null {
    return this.hours().get(key(item, day)) || null;
  }

  amount(value: number): string {
    return this.format.number(value, { maximumFractionDigits: 2 });
  }

  itemTotal(item: string): number {
    return this.sum(at => at.startsWith(`${item}|`));
  }

  dayTotal(day: string): number {
    return this.sum(at => at.endsWith(`|${day}`));
  }

  nameOf(item: string): string {
    return this.names.record(WORK_ITEM, item) ?? '';
  }

  /** Takes the hours of one box; empty or nought removes them. */
  take(item: string, day: string, box: HTMLInputElement): void {
    const hours = Number(box.value.trim() || 0);
    if (box.validity.badInput || !(hours >= 0 && hours <= MAX_HOURS)) {
      this.said.set({ tone: 'danger', text: this.lang.translate('timesheetGrid.invalidHours', { max: MAX_HOURS }) });
      box.value = String(this.at(item, day) ?? '');
      return;
    }
    this.said.set(null);
    this.typed.update(typed => new Map(typed).set(key(item, day), hours));
    this.waiting.update(n => n + 1);
    this.changes.next({ week: this.start(), item, day, hours });
  }

  /** Enter goes on to the next work item's box of the same day. */
  down(event: Event): void {
    event.preventDefault();
    const box = event.target as HTMLInputElement;
    const boxes = [...this.root.querySelectorAll<HTMLInputElement>(`input[data-cell$="${(box.dataset['cell'] ?? '').slice(-11)}"]`)];
    const next = boxes[boxes.indexOf(box) + 1];
    box.blur();
    (next ?? box).focus();
  }

  /** Puts a work item on the week and goes to its first box. */
  add(chosen: ComboOption | null): void {
    if (!chosen) return;
    this.items.update(items => [...new Set([...items, chosen.value])]);
    afterNextRender(() => this.root.querySelector<HTMLInputElement>(`[data-row="${chosen.value}"] input`)?.focus(), { injector: this.injector });
  }

  /** Puts the work items of the week before on this one, without their hours. */
  repeat(): void {
    this.busy.set(true);
    this.entities.list(ENTRY, {
      filters: [
        { field: 'user_id', op: 'eq', value: this.me },
        { field: 'entry_date', op: 'gte', value: addDays(this.start(), -7) },
        { field: 'entry_date', op: 'lte', value: addDays(this.start(), -1) },
      ],
      limit: 200,
    }).pipe(finalize(() => this.busy.set(false))).subscribe({
      next: found => {
        const before = found.data.map(r => String(r.data['work_item_id'] ?? '')).filter(Boolean);
        if (!before.length) this.said.set({ tone: 'info', text: this.lang.translate('timesheetGrid.nothingBefore') });
        this.items.update(items => [...new Set([...items, ...before])]);
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  submit(): void {
    const id = this.current()?.id;
    if (id) this.decide(this.project.submitTimesheet(id), 'timesheetGrid.submitted');
  }

  approve(): void {
    const id = this.current()?.id;
    if (id) this.decide(this.project.approveTimesheet(id), 'timesheetGrid.approved');
  }

  async reject(): Promise<void> {
    const sheet = this.current();
    if (!sheet?.id) return;
    const name = this.names.record(PERSON, sheet.owner) ?? '';
    const sure = await this.dialog.confirm({
      title: this.lang.translate('timesheetGrid.rejectAsk', { name }),
      message: this.lang.translate('timesheetGrid.rejectText', { name }),
      confirmText: this.lang.translate('timesheetGrid.reject'),
      cancelText: this.lang.translate('work.keep'),
      variant: 'danger',
    });
    if (sure) this.decide(this.project.rejectTimesheet(sheet.id), 'timesheetGrid.rejected');
  }

  load(): void {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    this.request = this.find().pipe(
      switchMap(sheet => forkJoin({ sheet: of(sheet), away: this.awayDays(sheet.owner), entries: this.entriesOf(sheet.id) })),
      finalize(() => this.loading.set(false)),
    ).subscribe({
      next: ({ sheet, away, entries }) => {
        this.away.set(away);
        this.entries.set(new Map(entries.map(e => [key(e.item, e.day), e])));
        this.items.update(items => [...new Set([...items, ...entries.map(e => e.item)])]);
        this.current.set(sheet);
        this.ready.set(true);
      },
      error: (e: ApiError) => {
        if (this.ready()) this.failed(e);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** The timesheet the address names, or this person's own for the week shown. */
  private find(): Observable<Sheet> {
    const id = this.sheet();
    const read = (from: { id: string; data: unknown }): Sheet => {
      const data = from.data as Record<string, unknown>;
      const owner = String(data['user_id'] ?? '');
      const week = dayOf(data['week_start_date']);
      if (owner === this.me) this.mine.set(week, from.id);
      return {
        id: from.id, owner, status: String(data['status'] ?? 'draft'),
        decidedBy: (data['approved_by'] as string | null) ?? null, decidedAt: (data['approved_at'] as string | null) ?? null,
      };
    };
    if (id) {
      return this.entities.get(TIMESHEET, id).pipe(tap(record => this.start.set(dayOf((record.data as Record<string, unknown>)['week_start_date']))), map(read));
    }
    return this.entities.list(TIMESHEET, {
      filters: [{ field: 'user_id', op: 'eq', value: this.me }, { field: 'week_start_date', op: 'eq', value: this.start() }],
      limit: 1,
    }).pipe(map(found => found.data.length ? read(found.data[0]) : { id: null, owner: this.me, status: 'draft', decidedBy: null, decidedAt: null }));
  }

  private entriesOf(timesheet: string | null): Observable<Entry[]> {
    if (!timesheet) return of([]);
    return this.entities.list(ENTRY, {
      filters: [{ field: 'timesheet_id', op: 'eq', value: timesheet }],
      sorts: [{ field: 'entry_date', dir: 'asc' }],
      limit: 500,
    }).pipe(map(found => found.data.map(r => ({
      id: r.id, rowVersion: r.row_version, item: String(r.data['work_item_id'] ?? ''), day: dayOf(r.data['entry_date']), hours: Number(r.data['hours'] ?? 0),
    }))));
  }

  /** Without the right to read people's leave, or without the app that keeps it, there is none to show. */
  private awayDays(owner: string): Observable<ReadonlySet<string>> {
    const days = this.days();
    return this.sdk.get<Availability>('/api/v1/hr/availability', { query: { user_id: owner, from: days[0], to: days[6] } }).pipe(
      map(found => new Set(found.away)),
      catchError(() => of(new Set<string>())),
    );
  }

  private write({ week, item, day, hours }: Change): Observable<unknown> {
    const at = key(item, day);
    const before = this.entries().get(at);
    const keep = (entry: Entry | null) => this.entries.update(entries => {
      const next = new Map(entries);
      if (entry) next.set(at, entry); else next.delete(at);
      return next;
    });
    if (!hours) return before ? this.entities.delete(ENTRY, before.id).pipe(tap(() => keep(null))) : of(null);
    if (before) {
      return this.entities.update(ENTRY, before.id, { hours }, before.rowVersion).pipe(tap(r => keep({ ...before, hours, rowVersion: r.row_version })));
    }
    return this.timesheetFor(week).pipe(
      switchMap(timesheet => this.entities.create(ENTRY, { timesheet_id: timesheet, work_item_id: item, user_id: this.me, entry_date: day, hours })),
      tap(r => keep({ id: r.id, rowVersion: r.row_version, item, day, hours })),
    );
  }

  /** The week's timesheet, made with its first hours; the server gives it its first state. */
  private timesheetFor(week: string): Observable<string> {
    const known = this.mine.get(week);
    if (known) return of(known);
    return this.entities.create(TIMESHEET, { user_id: this.me, week_start_date: week }).pipe(map(made => {
      this.mine.set(week, made.id);
      this.current.update(sheet => (sheet && week === this.start() ? { ...sheet, id: made.id } : sheet));
      return made.id;
    }));
  }

  /** One change is dealt with: its box shows the saved hours again, unless something newer was typed. */
  private settle({ item, day, hours }: Change): void {
    this.waiting.update(n => n - 1);
    this.saved.set(true);
    this.typed.update(typed => {
      if (typed.get(key(item, day)) !== hours) return typed;
      const next = new Map(typed);
      next.delete(key(item, day));
      return next;
    });
  }

  private decide(request: Observable<TimesheetDecisionResponse>, done: string): void {
    this.busy.set(true);
    this.said.set(null);
    request.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: answer => {
        this.said.set({ tone: 'good', text: this.lang.translate(answer.approval_pending ? 'timesheetGrid.secondDecision' : done) });
        this.load();
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  private failed(e: ApiError): void {
    this.said.set({ tone: 'danger', text: this.lang.errorText(e) });
  }

  private sum(counts: (at: string) => boolean): number {
    let sum = 0;
    for (const [at, hours] of this.hours()) if (counts(at)) sum += hours;
    return sum;
  }
}
