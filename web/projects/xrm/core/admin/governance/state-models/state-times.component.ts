import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';

import { type StateModel, StateModelsService } from './state-models.service';
import { type Stay, staysOf, timeInStates } from './state-stays';
import { StateWords } from './state-words';

/** How long one record was in each of its states, from the history of the field that holds them. */
@Component({
  selector: 'xrm-state-times',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, RecordPickerComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <div class="filter-bar">
      <xrm-record-picker class="search" testId="state-record" [entity]="model().entity_logicalname" [label]="'stateModels.time.record' | translate" [placeholder]="'stateModels.time.start' | translate" [(value)]="record" />
    </div>
    @if (!record()) {
      <div class="card"><base-message kind="empty" icon="las la-stopwatch" [heading]="'stateModels.time.start' | translate" [text]="'stateModels.time.startText' | translate" /></div>
    } @else {
      @if (totals().length) {
        <div class="figures" role="group" data-totals [attr.aria-label]="'stateModels.tab.time' | translate">
          @for (one of totals(); track one.state) {
            <div class="figure" [attr.data-total]="one.state"><span class="figure-name">{{ words.state(model(), one.state) }}</span><span class="figure-value">{{ format.duration(one.ms) }}</span></div>
          }
        </div>
      }
      <base-data-table rowKey="from" testId="stays" [columns]="columns()" [rows]="stays()" [error]="error()" (retry)="turn.set(turn() + 1)" [label]="'stateModels.tab.time' | translate"
                       [emptyHeading]="'stateModels.time.none' | translate" [emptyText]="'stateModels.time.noneText' | translate" />
      @if (cut()) { <p class="hint" data-cut>{{ 'stateModels.time.cut' | translate }}</p> }
    }
  `,
})
export class StateTimesComponent {
  private readonly service = inject(StateModelsService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  protected readonly record = signal<string | null>(null);
  protected readonly turn = signal(0);

  private readonly history = answerTo(
    () => { const record = this.record(); return record ? { record, turn: this.turn() } : null; },
    ({ record }) => this.service.history(this.model().entity_logicalname, record, this.model().state_field),
  );
  /** Nothing of the record before while the answer for this one is on its way. */
  protected readonly stays = computed<Stay[] | null>(() => {
    const changes = this.history.loading() ? null : this.history.value();
    return changes ? staysOf(changes.items, this.model().state_field, Date.now()) : null;
  });
  protected readonly error = computed(() => (this.history.loading() ? null : this.history.error()));
  protected readonly totals = computed(() => timeInStates(this.stays() ?? []));
  protected readonly cut = computed(() => !!this.stays() && !!this.history.value()?.next_cursor);

  protected readonly columns = computed<DataColumn<Stay>[]>(() => {
    const { words, format } = this;
    return [
      { key: 'state', label: words.say('state.name'), value: row => words.state(this.model(), row.state), sortable: false },
      { key: 'from', label: words.say('time.since'), kind: 'moment', sortable: false },
      { key: 'to', label: words.say('time.until'), value: row => (row.to ? format.moment(row.to) : words.say('time.now')), sortable: false },
      { key: 'ms', label: words.say('time.long'), value: row => format.duration(row.ms), sortable: false },
    ];
  });
}
