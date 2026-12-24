import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, RowActionsDirective } from '@attome/base/ui';

import type { StateModel } from './state-models.service';
import { StateRulesFormComponent } from './state-rules-form.component';
import { StateWords } from './state-words';

interface StateRow { state: string; name: string; first: boolean; open: string; reasons: string }

/** The states of a model: what can still be changed in each, and the reasons a record needs to get there. */
@Component({
  selector: 'xrm-state-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, RowActionsDirective, StateRulesFormComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table rowKey="state" testId="states" [columns]="columns()" [rows]="rows()" [label]="'stateModels.tab.states' | translate"
                     [emptyHeading]="'stateModels.state.none' | translate" [emptyText]="'stateModels.state.noneText' | translate">
      <ng-template [baseRowActions]="rows()" let-row>
        @if (!locked()) { <button type="button" class="btn btn-sm" [attr.data-change]="row.state" (click)="change(row)">{{ 'stateModels.change' | translate }}</button> }
      </ng-template>
    </base-data-table>
    @if (asked(); as state) { <xrm-state-rules-form [model]="model()" [state]="state" (saved)="saved()" (closed)="asked.set(null)" /> }
  `,
})
export class StateListComponent {
  protected readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  /** The model came with an app, and so did its states. */
  readonly locked = input(false);
  readonly changed = output();

  protected readonly asked = signal<string | null>(null);
  protected readonly done = signal<string | null>(null);

  protected readonly rows = computed<StateRow[]>(() => {
    const [{ words }, model] = [this, this.model()];
    return words.states(model).map(state => {
      const lock = model.locked_states?.find(one => one.state === state);
      const reasons = model.reasons?.find(one => one.state === state)?.reasons ?? [];
      return {
        state, name: words.state(model, state), first: state === model.initial_state,
        open: !lock ? words.say('state.all') : !lock.editable?.length ? words.say('state.nothing') : words.say('state.onlyThese', { fields: words.list(lock.editable.map(field => words.field(model, field))) }),
        reasons: words.list(reasons.map(reason => words.reason(model, reason))),
      };
    });
  });
  protected readonly columns = computed<DataColumn<StateRow>[]>(() => [
    { key: 'name', label: this.words.say('state.name'), note: row => (row.first ? this.words.say('state.first') : '') },
    { key: 'open', label: this.words.say('state.open') },
    { key: 'reasons', label: this.words.say('state.reasons') },
  ]);

  protected change(row: StateRow): void {
    this.done.set(null);
    this.asked.set(row.state);
  }

  protected saved(): void {
    this.asked.set(null);
    this.done.set(this.words.say('saved'));
    this.changed.emit();
  }
}
