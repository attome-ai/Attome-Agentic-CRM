import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { ServiceHandoff, ServiceHandoffService, partyEntity } from './service-handoff.service';

/**
 * AI7-T6: my hand-offs (`service/handoffs`): the tickets handed to me or to a
 * queue of mine and still waiting, each with who handed it over. The summary
 * leads to the ticket; "Take it" makes it mine.
 */
@Component({
  selector: 'xrm-service-handoffs-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'serviceHandoff.mine' | translate" [lead]="'serviceHandoff.lead' | translate" />
      @if (refused(); as message) {
        <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
      }
      @if (taken(); as message) {
        <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ message }}</p>
      }
      <base-data-table [label]="'serviceHandoff.mine' | translate" [columns]="columns()" [rows]="items()" [error]="error()" sort="created_at"
                       [emptyHeading]="'serviceHandoff.none' | translate" [emptyText]="'serviceHandoff.noneText' | translate" testId="handoffs" (retry)="load()">
        <ng-template [baseCell]="items()" column="summary" let-h>
          <span class="cell-body">
            <a class="cell-link" dir="auto" [routerLink]="ticket" [queryParams]="{ id: h.ticket_id }">{{ h.summary }}</a>
            <span class="cell-muted" dir="auto">{{ h.reasoning }}</span>
          </span>
        </ng-template>
        <ng-template [baseRowActions]="items()" let-h>
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="accept(h)">{{ 'serviceHandoff.accept' | translate }}</button>
        </ng-template>
      </base-data-table>
    </div>
  `,
})
export class ServiceHandoffsListComponent {
  private readonly handoffs = inject(ServiceHandoffService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);

  /** `null` while they are being fetched. */
  readonly items = signal<ServiceHandoff[] | null>(null);
  readonly error = signal('');
  readonly refused = signal('');
  readonly taken = signal('');
  readonly busy = signal(false);
  protected readonly ticket = entityFormRoute('service_ticket');

  protected readonly columns = computed<DataColumn<ServiceHandoff>[]>(() => [
    { key: 'summary', label: this.lang.translate('serviceHandoff.summary'), note: h => h.reasoning },
    { key: 'from', label: this.lang.translate('serviceHandoff.from'), value: h => this.names.record(partyEntity(h.from_kind), h.from_ref) },
    { key: 'to', label: this.lang.translate('serviceHandoff.to'), value: h => this.names.record(partyEntity(h.to_kind), h.to_ref), wideOnly: true },
    { key: 'created_at', label: this.lang.translate('serviceHandoff.when'), kind: 'ago' },
  ]);

  constructor() {
    this.load();
  }

  protected load(): void {
    this.error.set('');
    this.handoffs.pending().subscribe({
      next: page => this.items.set(page.items),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  accept(h: ServiceHandoff): void {
    this.busy.set(true);
    this.refused.set('');
    this.taken.set('');
    this.handoffs.accept(h).subscribe({
      next: () => {
        this.busy.set(false);
        this.taken.set(this.lang.translate('serviceHandoff.taken', { name: h.summary }));
        this.load();
      },
      error: (e: ApiError) => { this.busy.set(false); this.refused.set(this.lang.errorText(e)); },
    });
  }
}
