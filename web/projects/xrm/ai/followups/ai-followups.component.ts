import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, type Tone, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';

/** One of the reader's records that went quiet (`followup_routes::AiFollowupItem`). */
export interface AiFollowupItem {
  id: string;
  entity: string;
  record_id: string;
  reason: string;
  status: string;
  created_at: string;
  row_version: number;
}

const FOLLOW_UPS = '/api/v1/ai/follow-ups';
const TONES: Record<string, Tone> = { open: 'warning', reminded: 'warning', drafted: 'info', sent: 'good', dismissed: 'neutral', resolved: 'good' };

/** The reader's own records that went quiet: deals without activity, late tasks, customers who wait for an answer. */
@Component({
  selector: 'xrm-ai-followups',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'aiFollowups.title' | translate" [lead]="'aiFollowups.lead' | translate" />
      <base-outcome [work]="work" />
      <base-data-table testId="follow-ups" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'aiFollowups.title' | translate"
                       [emptyHeading]="'aiFollowups.none' | translate" [emptyText]="'aiFollowups.noneText' | translate">
        <ng-template [baseRowActions]="found.value()" let-row><button type="button" class="btn-text" data-dismiss [disabled]="work.busy()" (click)="dismiss(row)">{{ 'aiFollowups.dismiss' | translate }}</button></ng-template>
      </base-data-table>
    </section>
  `,
})
export class AiFollowupsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly types = inject(EntityNames);

  private readonly turn = signal(1);
  protected readonly found = answerTo(() => this.turn(), () => this.sdk.getAllPages<AiFollowupItem>(FOLLOW_UPS));
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<AiFollowupItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`aiFollowups.${key}`);
    return [
      {
        key: 'record_id', label: say('record'), value: row => this.names.record(row.entity, row.record_id) || this.lang.translate('names.unnamed'),
        note: row => this.types.label(row.entity), link: row => `/xrm/entity/${row.entity}/form?id=${row.record_id}`,
      },
      { key: 'reason', label: say('why'), value: row => say(`reason.${row.reason}`) },
      { key: 'status', label: say('state'), kind: 'status', value: row => say(`status.${row.status}`), tone: row => TONES[row.status] ?? 'neutral' },
      { key: 'created_at', label: say('since'), kind: 'ago' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async dismiss(item: AiFollowupItem): Promise<void> {
    await this.work.run(this.sdk.post(`${FOLLOW_UPS}/${encodeURIComponent(item.id)}/dismiss`, { body: {} }, { ifMatch: item.row_version }), this.lang.translate('aiFollowups.dismissed'));
  }
}
