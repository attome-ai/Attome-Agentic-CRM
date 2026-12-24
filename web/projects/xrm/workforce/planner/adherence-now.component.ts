import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { type LiveRow, WorkforceApiService } from '../workforce-api.service';
import { WorkforceWords } from '../workforce-words';

/** Presence is written once a minute. */
const EVERY = 60_000;

/** Who does what the schedule says at this moment, and who does not. */
@Component({
  selector: 'xrm-adherence-now',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MessageComponent, RecordNameComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (rows.problem()?.kind === 'forbidden') {
      <base-message kind="denied" [heading]="'xrm.workforce.live.denied' | translate" [text]="'xrm.workforce.live.deniedText' | translate" />
    } @else {
      @if (rows.value()?.length) { <p class="page-lead" data-testid="as-planned">{{ 'xrm.workforce.live.asPlanned' | translate: { n: format.number(kept()), total: format.number(rows.value()!.length) } }}</p> }
      <base-data-table testId="live" rowKey="user_id" [columns]="columns()" [rows]="rows.value()" [loading]="rows.loading()" [error]="rows.error()" [label]="'xrm.workforce.tabs.adherence' | translate"
                       [emptyHeading]="'xrm.workforce.live.none' | translate" [emptyText]="'xrm.workforce.live.noneText' | translate" (retry)="read()">
        <ng-template [baseCell]="rows.value()" column="person" let-row><xrm-record-name [id]="row.user_id" /></ng-template>
      </base-data-table>
    }
  `,
})
export class AdherenceNowComponent {
  private readonly api = inject(WorkforceApiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly words = inject(WorkforceWords);
  protected readonly format = inject(LocalFormat);

  readonly group = input.required<string>();

  private readonly turn = signal(0);
  protected readonly rows = answerTo(() => ({ group: this.group(), turn: this.turn() }), ({ group }) => this.api.live(group));
  protected readonly kept = computed(() => (this.rows.value() ?? []).filter(row => row.in_adherence).length);
  protected readonly columns = computed<DataColumn<LiveRow>[]>(() => [
    { key: 'person', label: this.say('person'), value: row => this.names.record(PERSON, row.user_id) ?? '' },
    { key: 'scheduled', label: this.say('live.planned'), value: row => this.words.activity(row.scheduled) },
    { key: 'actual', label: this.say('live.now'), value: row => this.words.presence(row.actual) },
    { key: 'in_adherence', label: this.say('live.kept'), kind: 'status', value: row => this.say(row.in_adherence ? 'live.yes' : 'live.no'), tone: row => row.in_adherence ? 'good' : 'danger', choose: this.say('live.all') },
  ]);

  constructor() {
    effect(onCleanup => {
      if (this.rows.loading() || this.rows.error()) return;
      const timer = setTimeout(() => this.read(), EVERY);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected read(): void { this.turn.update(turn => turn + 1); }

  private say(key: string): string { return this.lang.translate(`xrm.workforce.${key}`); }
}
