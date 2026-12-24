import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Swap, WorkforceApiService } from '../workforce-api.service';
import { WorkforceWords } from '../workforce-words';

/** The shifts people want to give to a colleague and may not without a planner. */
@Component({
  selector: 'xrm-swap-requests',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, OutcomeComponent, RecordNameComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    <base-data-table testId="swaps" sort="start" [columns]="columns()" [rows]="rows.value()" [loading]="rows.loading()" [error]="rows.error()" [label]="'xrm.workforce.tabs.swaps' | translate"
                     [emptyHeading]="'xrm.workforce.swap.none' | translate" [emptyText]="'xrm.workforce.swap.noneText' | translate" (retry)="read()">
      <ng-template [baseCell]="rows.value()" column="from" let-row><xrm-record-name [id]="row.from" /></ng-template>
      <ng-template [baseCell]="rows.value()" column="to" let-row><xrm-record-name [id]="row.to" /></ng-template>
      <ng-template [baseRowActions]="rows.value()" let-row>
        @if (mayDecide()) {
          <button type="button" class="btn btn-sm" [attr.data-refuse]="row.id" [disabled]="work.busy()" (click)="decide(row, false)">{{ 'xrm.workforce.swap.refuse' | translate }}</button>
          @if (row.start) { <button type="button" class="btn btn-sm" [attr.data-approve]="row.id" [disabled]="work.busy()" (click)="decide(row, true)">{{ 'xrm.workforce.swap.approve' | translate }}</button> }
        }
      </ng-template>
    </base-data-table>
  `,
})
export class SwapRequestsComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly words = inject(WorkforceWords);

  readonly group = input.required<string>();
  readonly mayDecide = input(false);

  protected readonly work = pageWork(() => this.read());
  private readonly turn = signal(0);
  protected readonly rows = answerTo(() => ({ group: this.group(), turn: this.turn() }), ({ group }) => this.api.swaps(group));
  protected readonly columns = computed<DataColumn<Swap>[]>(() => [
    { key: 'start', label: this.say('swap.shift'), value: row => row.start ?? '', written: row => this.words.when(row.start, row.end) },
    { key: 'from', label: this.say('swap.from'), value: row => this.nameOf(row.from) },
    { key: 'to', label: this.say('swap.to'), value: row => this.nameOf(row.to) },
    { key: 'reason', label: this.say('reason') },
    { key: 'asked', label: this.say('swap.asked'), kind: 'ago', wideOnly: true },
  ]);

  protected read(): void { this.turn.update(turn => turn + 1); }

  protected async decide(swap: Swap, approve: boolean): Promise<void> {
    await this.work.run(this.api.decide(swap.id, approve), this.say(approve ? 'swap.approved' : 'swap.refused', { name: this.nameOf(swap.to), when: this.words.when(swap.start, swap.end) }), this.say('swap.gone'));
  }

  private nameOf(id: string | null): string { return id ? this.names.record(PERSON, id) || this.lang.translate('names.person') : ''; }

  private say(key: string, values?: Record<string, string>): string { return this.lang.translate(`xrm.workforce.${key}`, values); }
}
