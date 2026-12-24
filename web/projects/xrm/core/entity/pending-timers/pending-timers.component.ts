import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { AgoPipe, ApiError, LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import type { Page } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { choiceText } from '@attome/xrm';
import { EntityNamePipe, RecordNameComponent } from '@attome/xrm/core/shipped-names';

/** M10-T4: one pending timer (`attome_core::timer::PendingTimer`). */
export interface PendingTimer {
  id: string;
  kind: string;
  target_entity: string | null;
  target_id: string | null;
  run_id: string | null;
  due_at: string;
  created_at: string;
}

/** What a timer will do; a kind without a name of its own is written in words. */
function timerName(kind: string, lang: LangService): string {
  const key = `pendingTimers.kinds.${kind}`;
  const text = lang.translate(key);
  return text === key ? choiceText(kind.split('.').pop() ?? kind, null, lang.current()) : text;
}

/** M10-T4: what the platform is waiting to do with one record, and when. Draws nothing when there is nothing. */
@Component({
  selector: 'xrm-pending-timers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, MomentPipe, TranslatePipe],
  styles: ':host { display: contents; }',
  template: `
    @if (timers().length) {
      <section class="card" data-pending-timers>
        <div class="section-header"><h2>{{ 'pendingTimers.recordTitle' | translate }}</h2></div>
        <dl class="facts">
          @for (timer of timers(); track timer.id) {
            <dt [attr.data-pending-timer]="timer.id">{{ nameOf(timer) }}</dt>
            <dd>{{ timer.due_at | moment }} <span class="muted">({{ timer.due_at | ago }})</span></dd>
          }
        </dl>
      </section>
    }
  `,
})
export class PendingTimersComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly entity = input.required<string>();
  readonly recordId = input.required<string>();
  readonly timers = signal<PendingTimer[]>([]);

  constructor() {
    effect(onCleanup => {
      const url = `/api/v1/${this.entity()}/${this.recordId()}/timers`;
      this.timers.set([]);
      const request = this.sdk.get<Page<PendingTimer>>(url).subscribe({
        next: page => this.timers.set(page.items),
        // Nothing to show (or not allowed to see it): the record shows nothing.
        error: () => this.timers.set([]),
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  nameOf(timer: PendingTimer): string {
    return timerName(timer.kind, this.lang);
  }
}

/** M10-T4: everything the platform is waiting to do, for administrators. */
@Component({
  selector: 'xrm-pending-timers-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, EntityNamePipe, PageHeaderComponent, RecordNameComponent, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'pendingTimers.allTitle' | translate" [lead]="'pendingTimers.lead' | translate" />
      <base-data-table testId="pending-timers" sort="due_at" [label]="'pendingTimers.allTitle' | translate" [columns]="columns()" [rows]="timers()"
                       [error]="error()" [emptyHeading]="'pendingTimers.empty' | translate" [emptyText]="'pendingTimers.emptyText' | translate" (retry)="load()">
        <ng-template [baseCell]="timers()" column="record" let-timer>
          @if (timer.target_entity && timer.target_id) {
            <xrm-record-name [entity]="timer.target_entity" [id]="timer.target_id" link />
            <span class="cell-muted">{{ timer.target_entity | entityName }}</span>
          } @else { — }
        </ng-template>
      </base-data-table>
    </div>
  `,
})
export class PendingTimersPageComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);

  readonly timers = signal<PendingTimer[] | null>(null);
  readonly error = signal('');
  readonly columns = computed<DataColumn<PendingTimer>[]>(() => [
    { key: 'kind', label: this.lang.translate('pendingTimers.what'), value: timer => timerName(timer.kind, this.lang) },
    { key: 'record', label: this.lang.translate('pendingTimers.record'), sortable: false },
    { key: 'due_at', label: this.lang.translate('pendingTimers.due'), kind: 'moment' },
    { key: 'created_at', label: this.lang.translate('pendingTimers.since'), kind: 'moment', wideOnly: true },
  ]);

  constructor() { this.load(); }

  load(): void {
    this.error.set('');
    this.timers.set(null);
    this.sdk.get<Page<PendingTimer>>('/api/v1/admin/timers', { query: { page_size: '200' } }).subscribe({
      next: page => this.timers.set(page.items),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
