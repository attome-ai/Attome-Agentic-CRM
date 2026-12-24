import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

export const SCORECARD = 'metric_scorecard';
const MOST = 200;

/** The scorecards the reader may open. */
@Component({
  selector: 'xrm-scorecards',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, CellDirective, DataTableComponent, PageHeaderComponent, RecordNameComponent, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'metricViews.scorecards.title' | translate" [lead]="'metricViews.scorecards.lead' | translate">
        <xrm-add-record main [entity]="entity" testId="new-scorecard">{{ 'metricViews.scorecards.add' | translate }}</xrm-add-record>
      </base-page-header>
      <base-data-table testId="scorecards" sort="name" [label]="'metricViews.scorecards.title' | translate" [columns]="columns()" [rows]="cards()"
                       [error]="fault()" (retry)="load()" [emptyHeading]="'metricViews.scorecards.empty' | translate"
                       [emptyText]="'metricViews.scorecards.emptyText' | translate">
        <ng-template [baseCell]="cards()" column="owner" let-card>
          @if (card.data['owner_user']; as person) { <xrm-record-name [id]="$any(person)" avatar /> } @else { — }
        </ng-template>
      </base-data-table>
    </div>
  `,
})
export class ScorecardsComponent implements OnInit {
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);

  protected readonly entity = SCORECARD;
  readonly cards = signal<readonly EntityRecord[] | null>(null);
  protected readonly fault = signal('');
  protected readonly columns = computed<DataColumn<EntityRecord>[]>(() => [
    { key: 'name', label: this.lang.translate('metricViews.scorecards.name'), value: card => String(card.data['name'] ?? ''),
      link: card => `/xrm/metric/scorecards/view?id=${card.id}` },
    { key: 'description', label: this.lang.translate('metricViews.scorecards.about'), value: card => String(card.data['description'] ?? ''), sortable: false },
    { key: 'owner', label: this.lang.translate('recordList.columns.owner_ref'), sortable: false, wideOnly: true },
    { key: 'updated_at', label: this.lang.translate('recordList.columns.updated_at'), kind: 'ago', wideOnly: true },
  ]);

  ngOnInit(): void { this.load(); }

  protected load(): void {
    this.fault.set('');
    this.entities.list(SCORECARD, { limit: MOST }).subscribe({
      next: found => this.cards.set(found.data),
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }
}
