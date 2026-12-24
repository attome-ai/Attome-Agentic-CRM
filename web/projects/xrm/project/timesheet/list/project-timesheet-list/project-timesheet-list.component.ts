import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService, LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import {
  CellDirective, DataColumn, DataTableComponent, PageHeaderComponent, PagerComponent, RowActionsDirective, Tone, stateText,
} from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { Observable, Subscription, catchError, finalize, map, of, switchMap } from 'rxjs';

import { ProjectService, TimesheetDecisionResponse } from '../../../services/project.service';

const TIMESHEET = 'project_timesheet';
/** The states somebody may look for; none of them means every timesheet. */
const STATES = ['', 'submitted', 'draft', 'approved', 'rejected'] as const;
const PAGE_SIZE = 50;

/** One timesheet; `hours` is empty when this person may not read them. */
interface Row {
  id: string;
  week: string;
  person: string;
  hours: number | null;
  status: string;
  decidedBy: string;
  decidedAt: string;
}

/**
 * Everybody's timesheets this person may see, the newest week first. A week
 * opens with its hours; one's own draft is submitted here, and whoever
 * approves timesheets decides somebody else's (`attome-project`'s
 * timesheet.rs: nobody decides their own).
 */
@Component({
  selector: 'attome-project-timesheet-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, PagerComponent, RecordNameComponent, RouterLink, RowActionsDirective, TranslatePipe],
  templateUrl: './project-timesheet-list.component.html',
})
export class ProjectTimesheetListComponent {
  private readonly lang = inject(LangService);
  private readonly query = inject(QueryService);
  private readonly project = inject(ProjectService);
  private readonly access = inject(AccessService);
  private readonly names = inject(RecordNames);
  private readonly dialog = inject(DialogService);
  private readonly me = inject(AuthService).userId() ?? '';
  protected readonly format = inject(LocalFormat);

  readonly states = STATES;
  readonly status = signal<string>('');
  /** How many timesheets each state has. */
  readonly counts = signal<ReadonlyMap<string, number>>(new Map());
  readonly rows = signal<Row[] | null>(null);
  readonly page = signal(1);
  readonly pageSize = PAGE_SIZE;
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly said = signal<{ tone: Tone; text: string } | null>(null);
  private readonly mayApprove = signal(false);
  private request?: Subscription;

  protected readonly columns = computed((): DataColumn<Row>[] => [
    { key: 'week', label: this.lang.translate('timesheets.week'), sortable: false },
    { key: 'person', label: this.lang.translate('timesheets.person'), sortable: false },
    { key: 'hours', label: this.lang.translate('timesheets.hours'), kind: 'number', sortable: false },
    { key: 'status', label: this.lang.translate('timesheets.status'), kind: 'status', sortable: false },
    { key: 'decidedBy', label: this.lang.translate('timesheets.decided'), sortable: false },
  ]);

  constructor() {
    this.access.ready().subscribe(() => this.mayApprove.set(this.access.hasPrivilege('project_timesheet.approve')));
    effect(() => {
      this.status();
      this.page();
      untracked(() => this.load());
    });
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
  }

  narrow(status: string): void {
    this.page.set(1);
    this.status.set(status);
  }

  stateName(state: string): string {
    return state ? stateText(this.lang, state) : this.lang.translate('timesheets.all');
  }

  count(state: string): number {
    return state ? this.counts().get(state) ?? 0 : [...this.counts().values()].reduce((sum, n) => sum + n, 0);
  }

  weekOf(row: Row): string {
    return this.format.days(row.week, addDays(row.week, 6));
  }

  maySubmit(row: Row): boolean {
    return row.person === this.me && (row.status === 'draft' || row.status === 'rejected') && !!row.hours;
  }

  mayDecide(row: Row): boolean {
    return row.person !== this.me && row.status === 'submitted' && this.mayApprove();
  }

  load(): void {
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set('');
    const status = this.status();
    this.request = this.query.execute({
      entity: TIMESHEET, page: this.page(), page_size: PAGE_SIZE, include_total: true, order_by: 'week_start_date', order_dir: 'desc',
      filters: status ? [{ field: 'status', op: 'eq', value: status }] : [],
    }).pipe(
      switchMap(found => this.withHours(found.data.records).pipe(map(rows => ({ rows, total: found.data.total ?? rows.length })))),
      finalize(() => this.loading.set(false)),
    ).subscribe({
      next: ({ rows, total }) => { this.rows.set(rows); this.total.set(total); },
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
    this.query.groups({ entity: TIMESHEET, group_by: [{ field: 'status' }], aggregates: [{ func: 'count', alias: 'n' }] })
      .pipe(catchError(() => of([])))
      .subscribe(groups => this.counts.set(new Map(groups.map(g => [String(g.keys['status']), Number(g.values['n'])]))));
  }

  submit(row: Row): void {
    this.decide(this.project.submitTimesheet(row.id), 'timesheetGrid.submitted');
  }

  approve(row: Row): void {
    this.decide(this.project.approveTimesheet(row.id), 'timesheetGrid.approved');
  }

  async reject(row: Row): Promise<void> {
    const name = this.names.record(PERSON, row.person) ?? '';
    const sure = await this.dialog.confirm({
      title: this.lang.translate('timesheetGrid.rejectAsk', { name }),
      message: this.lang.translate('timesheetGrid.rejectText', { name }),
      confirmText: this.lang.translate('timesheetGrid.reject'),
      cancelText: this.lang.translate('work.keep'),
      variant: 'danger',
    });
    if (sure) this.decide(this.project.rejectTimesheet(row.id), 'timesheetGrid.rejected');
  }

  private decide(request: Observable<TimesheetDecisionResponse>, done: string): void {
    this.busy.set(true);
    this.said.set(null);
    request.pipe(finalize(() => this.busy.set(false))).subscribe({
      next: answer => {
        this.said.set({ tone: 'good', text: this.lang.translate(answer.approval_pending ? 'timesheetGrid.secondDecision' : done) });
        this.load();
      },
      error: (e: ApiError) => this.said.set({ tone: 'danger', text: this.lang.errorText(e) }),
    });
  }

  /** The timesheets with the hours of each added up by the server. */
  private withHours(records: Record<string, unknown>[]): Observable<Row[]> {
    const text = (value: unknown) => String(value ?? '');
    const rows = records.map((r): Row => ({
      id: text(r['id']), week: text(r['week_start_date']).slice(0, 10), person: text(r['user_id']), hours: null,
      status: text(r['status']), decidedBy: text(r['approved_by']), decidedAt: text(r['approved_at']),
    }));
    if (!rows.length) return of(rows);
    return this.query.groups({
      entity: 'project_time_entry', group_by: [{ field: 'timesheet_id' }], aggregates: [{ func: 'sum', field: 'hours', alias: 'hours' }], page_size: PAGE_SIZE,
      where: { kind: 'and', all: [{ kind: 'compare', field: 'timesheet_id', op: 'in', value: rows.map(r => r.id) }] },
    }).pipe(
      map(groups => {
        const hours = new Map(groups.map(g => [String(g.keys['timesheet_id']), Number(g.values['hours'] ?? 0)]));
        return rows.map(r => ({ ...r, hours: hours.get(r.id) ?? 0 }));
      }),
      catchError(() => of(rows)),
    );
  }
}
