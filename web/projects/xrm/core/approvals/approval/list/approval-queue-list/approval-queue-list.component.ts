import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, AuthService, LangService, TranslatePipe } from '@attome/base';
import {
  CellDirective, DataColumn, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RowActionsDirective,
} from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { ApprovalWords, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { Observable } from 'rxjs';
import { ApprovalRequestItem, ApprovalsAdminService } from '../../../services/approvals-admin.service';

/** The longest reason the decide route keeps, in characters. */
const COMMENT_MAX = 2000;

/** What is declined: one request, or (without an id) every ticked one. */
type Declining = ApprovalRequestItem | { id: '' };

/**
 * Every request of the deployment that still waits (`GET /api/v1/admin/approvals`).
 * An administrator approves or declines one or many, hands a step over to
 * somebody else, and takes back their own; what a request would change is on
 * its own page.
 */
@Component({
  selector: 'xrm-approval-queue-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CellDirective, DataTableComponent, MenuComponent, ModalComponent, PageHeaderComponent, RecordNameComponent, RecordPickerComponent,
    RouterLink, RowActionsDirective, TranslatePipe,
  ],
  templateUrl: './approval-queue-list.component.html',
})
export class ApprovalQueueListComponent implements OnInit {
  private readonly lang = inject(LangService);
  private readonly svc = inject(ApprovalsAdminService);
  private readonly auth = inject(AuthService);
  private readonly words = inject(ApprovalWords);

  readonly items = signal<ApprovalRequestItem[]>([]);
  readonly loading = signal(true);
  /** Why the list could not be loaded. */
  readonly error = signal<string | null>(null);
  /** What went wrong with the last action. */
  readonly failed = signal('');
  readonly notice = signal('');
  readonly busy = signal<string | null>(null);
  readonly picked = signal<ReadonlySet<string>>(new Set());
  /** Why a ticked request was not decided with the others, by id. */
  readonly problems = signal<Readonly<Record<string, string>>>({});
  readonly declining = signal<Declining | null>(null);
  readonly reason = signal('');
  readonly commentMax = COMMENT_MAX;
  /** The request whose step is handed over, and to whom. */
  readonly handOver = signal<ApprovalRequestItem | null>(null);
  readonly deputy = signal<string | null>(null);

  readonly columns = computed<DataColumn<ApprovalRequestItem>[]>(() => {
    const t = (key: string) => this.lang.translate(`approvalQueue.${key}`);
    return [
      { key: 'pick', label: '', sortable: false },
      { key: 'what', label: t('what'), value: row => this.what(row) },
      { key: 'by', label: t('by'), sortable: false },
      { key: 'requested_at', label: t('asked'), kind: 'ago' },
      { key: 'step', label: t('step'), sortable: false, wideOnly: true },
      { key: 'expires_at', label: t('expires'), kind: 'moment', wideOnly: true },
    ];
  });

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.svc.list().subscribe({
      next: page => {
        this.items.set(page.items);
        const waiting = new Set(page.items.map(row => row.id));
        this.picked.update(picked => new Set([...picked].filter(id => waiting.has(id))));
        this.loading.set(false);
      },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  what(row: ApprovalRequestItem): string {
    const title = (row.payload as { process_name?: unknown } | null)?.process_name;
    return this.words.of(row.action_type, typeof title === 'string' ? title : null);
  }

  /** A person never decides what they asked for themselves. */
  isMine(row: ApprovalRequestItem): boolean {
    return row.requested_by === this.auth.userId();
  }

  step(row: ApprovalRequestItem): string {
    return row.plan
      ? this.lang.translate('approvalRequest.stepOf', { step: row.step + 1, count: row.plan.steps.length })
      : this.lang.translate('approvalQueue.needs', { count: row.required_approvals });
  }

  pick(row: ApprovalRequestItem, on: boolean): void {
    this.picked.update(picked => {
      const next = new Set(picked);
      if (on) next.add(row.id);
      else next.delete(row.id);
      return next;
    });
  }

  clearPicked(): void { this.picked.set(new Set()); }

  approve(row: ApprovalRequestItem): void {
    this.settle(row.id, this.svc.approve(row.id, row.row_version), 'work.approved', this.what(row));
  }

  askDecline(row: ApprovalRequestItem | null): void {
    this.reason.set('');
    this.declining.set(row ?? { id: '' });
  }

  decline(): void {
    const row = this.declining();
    this.declining.set(null);
    if (!row) return;
    if (!row.id) this.decidePicked('reject');
    else {
      const request = row as ApprovalRequestItem;
      this.settle(request.id, this.svc.reject(request.id, request.row_version, this.reason()), 'work.declined', this.what(request));
    }
  }

  cancel(row: ApprovalRequestItem): void {
    this.settle(row.id, this.svc.cancel(row.id, row.row_version), 'approvalQueue.withdrawn', this.what(row));
  }

  /** D-421: gives the caller's own place on the step to somebody else. */
  delegate(): void {
    const row = this.handOver();
    const to = this.deputy();
    if (!row || !to) return;
    this.handOver.set(null);
    this.deputy.set(null);
    this.settle(row.id, this.svc.delegate(row.id, to), 'approvalQueue.handedOver', this.what(row));
  }

  /** Decides every ticked request the same way, each at the version shown (N30-T6). */
  decidePicked(decision: 'approve' | 'reject'): void {
    const rows = this.items().filter(row => this.picked().has(row.id)).map(row => ({ id: row.id, row_version: row.row_version }));
    if (!rows.length || this.busy()) return;
    this.start('many');
    this.svc.batchDecide(decision, rows, decision === 'reject' ? this.reason() : null).subscribe({
      next: result => {
        this.busy.set(null);
        this.picked.set(new Set());
        this.problems.set(Object.fromEntries(result.items
          .filter(item => item.error !== null)
          .map(item => [item.id, this.lang.translate('work.failed')])));
        this.notice.set(this.lang.translate('work.decidedMany', { done: result.decided, count: result.decided + result.failed }));
        this.load();
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private settle(id: string, request: Observable<unknown>, said: string, title: string): void {
    if (this.busy()) return;
    this.start(id);
    request.subscribe({
      next: () => {
        this.busy.set(null);
        this.notice.set(this.lang.translate(said, { title }));
        this.load();
      },
      error: (e: ApiError) => this.fail(e),
    });
  }

  private start(what: string): void {
    this.busy.set(what);
    this.failed.set('');
    this.notice.set('');
    this.problems.set({});
  }

  private fail(e: ApiError): void {
    this.busy.set(null);
    this.failed.set(this.lang.errorText(e));
  }
}
