import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { LocalFormat, TranslatePipe, saveFile } from '@attome/base';
import { ModalComponent, OutcomeComponent, pageWork } from '@attome/base/ui';

import { type AuditSearchFilters, AuditSearchService } from '../data/audit-search.service';

/** The most events one pack holds (the server's `MAX_PACK_EVENTS`). */
export const MOST_EVENTS = 2000;

/** Downloads the sealed events of some days, or of one record, with what proves offline that nobody changed them. */
@Component({
  selector: 'xrm-evidence-pack',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, OutcomeComponent, TranslatePipe],
  template: `
    <base-modal testId="evidence-pack" [open]="true" [heading]="'auditSearch.evidence.title' | translate" [lead]="'auditSearch.evidence.lead' | translate" (closed)="closed.emit()">
      @if (covers(); as text) {
        <dl class="facts"><dt>{{ 'auditSearch.evidence.covers' | translate }}</dt><dd>{{ text }}</dd></dl>
        <p class="hint">{{ 'auditSearch.evidence.limit' | translate: { n: format.number(most) } }}</p>
      } @else { <p class="notice" data-tone="info"><i class="las la-info-circle" aria-hidden="true"></i>{{ 'auditSearch.evidence.needs' | translate }}</p> }
      <base-outcome [work]="work" />
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'ui.close' | translate }}</button>
        @if (covers()) { <button type="button" class="btn btn-primary" data-get [disabled]="work.busy()" (click)="get()">{{ 'auditSearch.evidence.get' | translate }}</button> }
      </ng-container>
    </base-modal>
  `,
})
export class EvidencePackComponent {
  private readonly service = inject(AuditSearchService);
  protected readonly format = inject(LocalFormat);

  readonly filters = input.required<AuditSearchFilters>();
  /** What it would hold, in words; nothing while neither days nor a record are chosen. */
  readonly covers = input.required<string | null>();
  readonly closed = output();

  protected readonly most = MOST_EVENTS;
  protected readonly work = pageWork();

  protected async get(): Promise<void> {
    const { date_from, date_to, entity_name, record_id } = this.filters();
    // Of one record the server takes every event, whatever the days.
    const wanted = entity_name && record_id ? { entity_name, record_id } : { from: date_from, to: date_to };
    const done = await this.work.run(this.service.evidencePack(wanted));
    if (!done) return;
    saveFile('audit-evidence-pack.json', JSON.stringify(done.answer, null, 2), 'application/json');
    this.closed.emit();
  }
}
