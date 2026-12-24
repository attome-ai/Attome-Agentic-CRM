import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { EntityNames, RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { DomainWords } from './domain-words';
import type { DomainDataRequest, DomainHold, DomainReport } from './domains.service';

/** What privacy asks of a domain: the records a legal matter holds, and the people who asked for their data. */
@Component({
  selector: 'xrm-domain-privacy',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, RecordNameComponent, RouterLink, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="section-header"><h2>{{ 'governanceDomains.holds' | translate }}</h2><a routerLink="/xrm/admin/data-protection/legal-holds">{{ 'governanceDomains.allHolds' | translate }}</a></div>
    <base-data-table testId="domain-holds" sort="-placed_at" [columns]="holdColumns()" [rows]="report()?.legal_holds" [error]="error()" (retry)="retry.emit()"
                     [label]="'governanceDomains.holds' | translate" [emptyHeading]="'governanceDomains.noHolds' | translate" [emptyText]="'governanceDomains.noHoldsText' | translate">
      <ng-template [baseCell]="report()?.legal_holds" column="record" let-row>
        @if (row.record_id) { <xrm-record-name [entity]="row.entity_logicalname" [id]="row.record_id" link /> } @else { {{ 'governanceDomains.everyRecord' | translate }} }
      </ng-template>
    </base-data-table>
    <div class="section-header"><h2>{{ 'governanceDomains.requests' | translate }}</h2><a routerLink="/xrm/admin/data-protection/dsr">{{ 'governanceDomains.allRequests' | translate }}</a></div>
    <base-data-table testId="domain-requests" sort="-requested_at" [columns]="requestColumns()" [rows]="report()?.dsr_requests" [error]="error()" (retry)="retry.emit()"
                     [label]="'governanceDomains.requests' | translate" [emptyHeading]="'governanceDomains.noRequests' | translate" [emptyText]="'governanceDomains.noRequestsText' | translate" />
  `,
})
export class DomainPrivacyComponent {
  private readonly lang = inject(LangService);
  private readonly words = inject(DomainWords);
  private readonly names = inject(EntityNames);

  /** The domain's report, once it is here. */
  readonly report = input.required<DomainReport | null>();
  readonly error = input<string | null | undefined>(null);
  readonly retry = output();

  protected readonly holdColumns = computed<DataColumn<DomainHold>[]>(() => [
    { key: 'matter_reference', label: this.words.say('matter') },
    { key: 'type', label: this.words.say('type'), value: row => this.names.label(row.entity_logicalname) },
    { key: 'record', label: this.words.say('record'), value: row => row.record_id, sortable: false },
    { key: 'state', label: this.words.say('state'), kind: 'status', value: row => (row.released_at ? 'released' : 'active') },
    { key: 'placed_at', label: this.words.say('since'), kind: 'day' },
  ]);

  protected readonly requestColumns = computed<DataColumn<DomainDataRequest>[]>(() => [
    { key: 'subject_reference', label: this.words.say('subject') },
    { key: 'request_type', label: this.words.say('wants'), value: row => this.lang.translate(`dataRequests.kind.${row.request_type}`) },
    { key: 'status', label: this.words.say('state'), kind: 'status' },
    { key: 'requested_at', label: this.words.say('askedOn'), kind: 'day' },
    { key: 'fulfilled_at', label: this.words.say('doneOn'), kind: 'day', wideOnly: true },
  ]);
}
