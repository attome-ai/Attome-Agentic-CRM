import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { type ApiError, LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

/** `attome_api::jobs_admin::OperationSummary`. */
export interface OperationSummary {
  id: string;
  kind: 'mass' | 'bulk' | 'bulk_transform' | 'staged_import' | 'import' | 'index_build';
  action?: string | null;
  entity: string;
  status: string;
  rows_done?: number | null;
  estimated_rows?: number | null;
  started_by?: string | null;
  reason?: string | null;
  created_at: string;
  finished_at?: string | null;
  /** A mass operation's row version, sent as `If-Match` by its controls. */
  row_version?: number | null;
  seconds_left?: number | null;
}

interface OperationsPage { items: OperationSummary[]; next_cursor?: string | null }

/** A control on a mass operation (`POST /api/v1/mass/{id}/{control}`). */
export type MassControl = 'pause' | 'resume' | 'cancel' | 'undo';

/** How long the page waits before it looks again while something is working. */
export const OPERATIONS_POLL_MS = 5000;

const WORKING = new Set(['estimating', 'queued', 'pending', 'running', 'processing', 'applying', 'approving', 'undoing', 'staged']);
/** What an operation does, where the page has words for it (`operations.does`). */
const DOES = new Set(['create', 'update', 'upsert', 'delete', 'reassign', 'restore', 'trim', 'upper', 'lower', 'set_to_value']);

export function isWorking(op: OperationSummary): boolean {
  return WORKING.has(op.status);
}

/**
 * What somebody may do with an operation now, as
 * `attome_records::mass::next_status` allows it. Only mass changes are steered
 * here; imports have pages of their own.
 */
export function controlsFor(op: OperationSummary): MassControl[] {
  if (op.kind !== 'mass' || op.row_version === null || op.row_version === undefined) return [];
  switch (op.status) {
    case 'queued':
    case 'running': return ['pause', 'cancel'];
    case 'paused': return ['resume', 'cancel'];
    case 'done':
    case 'cancelled': return ['undo'];
    default: return [];
  }
}

/** Percent done, or `null` while the total is unknown. */
export function progressPercent(op: OperationSummary): number | null {
  const total = op.estimated_rows;
  return total && total > 0 ? Math.min(100, Math.round(((op.rows_done ?? 0) / total) * 100)) : null;
}

/**
 * AA10-T8: every long-running change in one list (mass changes, imports, the
 * indexes being built) with its progress. While one is working the page looks
 * again every few seconds. A control sends the row version the page saw, so a
 * page that is behind gets a refusal instead of acting on what it never showed.
 */
@Component({
  selector: 'xrm-operations',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'operations.title' | translate" [lead]="'operations.lead' | translate" />
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      <base-data-table testId="operations" [columns]="columns()" [rows]="items()" [error]="first.error()"
                       [label]="'operations.title' | translate" [emptyHeading]="'operations.none' | translate" [emptyText]="'operations.noneText' | translate" (retry)="reload()">
        <ng-template [baseCell]="items()" column="progress" let-op>
          @if (percent(op); as done) { <progress max="100" [value]="done" [attr.aria-label]="'operations.progress' | translate"></progress> }
          {{ progress(op) }}
        </ng-template>
        <ng-template [baseRowActions]="items()" let-op>
          @for (control of controls(op); track control) {
            <button type="button" class="btn btn-sm" [class.btn-danger]="control === 'cancel'" [attr.data-control]="control" [disabled]="acting()" (click)="act(op, control)">
              {{ 'operations.control.' + control | translate }}</button>
          }
        </ng-template>
      </base-data-table>
      @if (cursor()) {
        <div class="btn-row-inline"><button type="button" class="btn" data-testid="operations-more" [disabled]="acting()" (click)="more()">{{ 'operations.more' | translate }}</button></div>
      }
    </section>
  `,
})
export class OperationsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly names = inject(RecordNames);
  private readonly dialog = inject(DialogService);

  private readonly turn = signal(0);
  protected readonly first = answerTo(() => this.turn() + 1, () =>
    this.sdk.get<OperationsPage>('/api/v1/admin/operations', { query: { page_size: '200' } }));
  private readonly older = signal<OperationsPage | null>(null);
  protected readonly cursor = computed(() => (this.older() ?? this.first.value())?.next_cursor);
  protected readonly items = computed(() => {
    const newest = this.first.value()?.items;
    if (!newest) return undefined;
    const known = new Set(newest.map(op => op.id));
    return [...newest, ...(this.older()?.items ?? []).filter(op => !known.has(op.id))];
  });
  protected readonly acting = signal(false);
  protected readonly failed = signal<string | null>(null);
  protected readonly controls = controlsFor;
  protected readonly percent = progressPercent;

  protected readonly columns = computed<DataColumn<OperationSummary>[]>(() => {
    const say = (key: string) => this.lang.translate(`operations.${key}`);
    return [
      { key: 'what', label: say('what'), value: op => this.what(op), note: op => this.names.type(op.entity)?.name ?? op.entity },
      { key: 'status', label: say('status'), kind: 'status' },
      { key: 'progress', label: say('progress'), sortable: false },
      { key: 'seconds_left', label: say('left'), kind: 'number', written: op => this.format.duration((op.seconds_left ?? 0) * 1000) },
      { key: 'started_by', label: say('by'), value: op => this.names.record(PERSON, op.started_by), note: op => op.reason },
      { key: 'created_at', label: say('started'), kind: 'moment' },
    ];
  });

  constructor() {
    effect(cleanup => {
      if (!this.first.value()?.items.some(isWorking)) return;
      const timer = setTimeout(() => this.reload(), OPERATIONS_POLL_MS);
      cleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected more(): void {
    const cursor = this.cursor();
    if (!cursor || this.acting()) return;
    this.run(this.sdk.get<OperationsPage>('/api/v1/admin/operations', { query: { page_size: '200', cursor } }), page =>
      this.older.update(older => ({ items: [...(older?.items ?? []), ...page.items], next_cursor: page.next_cursor })));
  }

  protected async act(op: OperationSummary, control: MassControl): Promise<void> {
    if (this.acting() || op.row_version === null || op.row_version === undefined) return;
    if ((control === 'cancel' || control === 'undo') && !await this.dialog.confirm({
      title: this.lang.translate(`operations.ask.${control}`),
      message: this.lang.translate(`operations.ask.${control}Text`),
      confirmText: this.lang.translate(`operations.control.${control}`),
      variant: 'danger',
    })) return;
    this.run(this.sdk.post<unknown>(`/api/v1/mass/${encodeURIComponent(op.id)}/${control}`, { body: {} }, { ifMatch: op.row_version }), () => this.reload());
  }

  protected progress(op: OperationSummary): string {
    const done = op.rows_done;
    if (done === null || done === undefined) return '';
    return op.estimated_rows
      ? this.lang.translate('operations.of', { done: this.format.number(done), total: this.format.number(op.estimated_rows) })
      : this.format.number(done);
  }

  private run<T>(call: ReturnType<typeof this.sdk.get<T>>, then: (answer: T) => void): void {
    this.acting.set(true);
    this.failed.set(null);
    call.subscribe({
      next: answer => {
        this.acting.set(false);
        then(answer);
      },
      error: (e: ApiError) => {
        this.acting.set(false);
        this.failed.set(this.lang.errorText(e));
        this.reload();
      },
    });
  }

  private what({ kind, action }: OperationSummary): string {
    if (kind.endsWith('import') || kind === 'index_build' || !action || !DOES.has(action)) return this.lang.translate(`operations.kind.${kind}`);
    return this.lang.translate(`operations.does.${action}`);
  }
}
