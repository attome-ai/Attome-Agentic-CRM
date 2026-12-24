import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Offer, type PlanningGroup, WorkforceApiService } from '../workforce-api.service';
import { WorkforceWords } from '../workforce-words';

/** What is proposed while a day runs: extra hours where people are missing, time off where there are too many. A planner sends it to the people it suits. */
@Component({
  selector: 'xrm-staffing-offers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, OutcomeComponent, RouterLink, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    @if (!group().watched && rows.value()?.length === 0) {
      <base-message kind="empty" icon="las la-stopwatch" data-testid="not-watched" [heading]="'xrm.workforce.offer.off' | translate" [text]="'xrm.workforce.offer.offText' | translate">
        <a class="btn" routerLink="/xrm/entity/wfm_planning_group/form" [queryParams]="{ id: group().id }">{{ 'xrm.workforce.openGroup' | translate }}</a>
      </base-message>
    } @else {
      <base-data-table testId="offers" [columns]="columns()" [rows]="rows.value()" [loading]="rows.loading()" [error]="rows.error()" [label]="'xrm.workforce.tabs.intraday' | translate"
                       [emptyHeading]="'xrm.workforce.offer.none' | translate" [emptyText]="'xrm.workforce.offer.noneText' | translate" (retry)="read()">
        <ng-template [baseRowActions]="rows.value()" let-row>
          @if (maySend()) { <button type="button" class="btn btn-sm" [attr.data-send]="row.id" [disabled]="work.busy()" (click)="send(row)">{{ 'xrm.workforce.offer.send' | translate }}</button> }
        </ng-template>
      </base-data-table>
    }
  `,
})
export class StaffingOffersComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly words = inject(WorkforceWords);

  readonly group = input.required<PlanningGroup>();
  readonly maySend = input(false);

  protected readonly work = pageWork(() => this.read());
  private readonly turn = signal(0);
  protected readonly rows = answerTo(() => ({ group: this.group().id, turn: this.turn() }), ({ group }) => this.api.proposals(group));
  protected readonly columns = computed<DataColumn<Offer>[]>(() => [
    { key: 'kind', label: this.say('offer.what'), kind: 'status', value: row => this.words.offer(row.kind), tone: row => this.words.offerTone(row.kind) },
    { key: 'start', label: this.say('offer.when'), value: row => row.start ?? '', written: row => this.words.when(row.start, row.end) },
    { key: 'people', label: this.say('offer.people'), kind: 'number' },
    { key: 'reason', label: this.say('offer.why'), value: row => this.words.why(row), wideOnly: true },
  ]);

  protected read(): void { this.turn.update(turn => turn + 1); }

  protected async send(offer: Offer): Promise<void> {
    await this.work.run(this.api.send(offer.id), ({ told }) => this.say('offer.sent', { count: told, n: this.format.number(told) }), this.say('offer.gone'));
  }

  private say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`xrm.workforce.${key}`, values); }
}
