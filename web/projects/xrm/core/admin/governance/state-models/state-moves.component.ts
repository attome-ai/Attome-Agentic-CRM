import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ScreenService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, RowActionsDirective } from '@attome/base/ui';
import { ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { firstValueFrom } from 'rxjs';

import { StateDiagramComponent } from './state-diagram.component';
import { type Move, type StateModel, StateModelsService } from './state-models.service';
import { StateMoveFormComponent } from './state-move-form.component';
import { StateWords } from './state-words';

/** The moves a state model allows, as a picture to draw in and as a list. */
@Component({
  selector: 'xrm-state-moves',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, RowActionsDirective, StateDiagramComponent, StateMoveFormComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (model().transitions.length) {
      <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-new-move (click)="begin()">{{ 'stateModels.move.add' | translate }}</button></div>
    }
    @if (!screen.phone()) {
      <p class="hint">{{ 'stateModels.move.hint' | translate }}</p>
      <xrm-state-diagram [model]="model()" (drawn)="begin($event)" (opened)="open($event)" (erased)="remove($event)" />
    }
    <base-data-table testId="moves" [columns]="columns()" [rows]="moves()" [label]="'stateModels.move.heading' | translate"
                     [emptyHeading]="'stateModels.move.none' | translate" [emptyText]="'stateModels.move.noneText' | translate">
      <ng-template [baseCell]="moves()" column="name" let-row><button type="button" class="btn-link" [attr.data-move]="row.id" (click)="open(row)">{{ words.name(row.name) }}</button></ng-template>
      <ng-template [baseCell]="moves()" column="also" let-row>
        <span class="btn-row-inline">@for (one of words.also(row); track one.key) { <span class="chip" [attr.data-also]="one.key" [title]="one.more">{{ one.words }}</span> }</span>
      </ng-template>
      <ng-template [baseRowActions]="moves()" let-row>
        @if (!locked(row)) {
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate" [testId]="'move-more-' + row.id">
            <button type="button" role="menuitem" data-change (click)="open(row)">{{ 'stateModels.change' | translate }}</button>
            <button type="button" role="menuitem" class="danger" data-delete (click)="remove(row)">{{ 'stateModels.delete' | translate }}</button>
          </base-menu>
        }
      </ng-template>
      <button emptyAction type="button" class="btn btn-primary" data-new-move (click)="begin()">{{ 'stateModels.move.add' | translate }}</button>
    </base-data-table>

    @if (form(); as what) {
      <xrm-state-move-form [model]="model()" [move]="what.move ?? null" [start]="what.start ?? null" [locked]="!!what.move && locked(what.move)" (saved)="saved($event, !what.move)" (closed)="form.set(null)" />
    }
  `,
})
export class StateMovesComponent {
  private readonly service = inject(StateModelsService);
  private readonly dialogs = inject(DialogService);
  private readonly changesets = inject(ChangesetContextService);
  protected readonly screen = inject(ScreenService);
  protected readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  readonly changed = output();

  protected readonly moves = computed(() => [...this.model().transitions].sort((a, b) => a.display_order - b.display_order));
  /** The open form: of a move to change, or of a new one, maybe between two states. */
  protected readonly form = signal<{ move?: Move; start?: { from: string; to: string } } | null>(null);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Move>[]>(() => {
    const [{ words }, model] = [this, this.model()];
    return [
      { key: 'name', label: words.say('move.name') },
      { key: 'from_state', label: words.say('move.from'), value: row => words.state(model, row.from_state) },
      { key: 'to_state', label: words.say('move.to'), value: row => words.state(model, row.to_state) },
      { key: 'required_privilege', label: words.say('move.who'), value: row => words.who(row) },
      { key: 'also', label: words.say('move.also'), value: row => words.also(row).map(one => one.words).join(', '), sortable: false },
    ];
  });

  /** A move that came with an app belongs to that app; moves can still be added beside it. */
  protected locked(move: Move): boolean { return isLockedLayer(this.changesets, move.owner_layer); }

  protected begin(start?: { from: string; to: string }): void { this.show({ start }); }
  protected open(move: Move): void { this.show({ move }); }

  protected saved(move: Move, isNew: boolean): void {
    this.form.set(null);
    this.done.set(isNew ? this.words.say('move.added', { name: this.words.name(move.name) }) : this.words.say('saved'));
    this.changed.emit();
  }

  protected async remove(move: Move): Promise<void> {
    const { words } = this;
    const [name, model] = [words.name(move.name), this.model()];
    this.done.set(null);
    this.failed.set(null);
    if (this.locked(move)) { this.failed.set(words.say('move.shipped', { name })); return; }
    if (!await this.dialogs.confirm({
      title: words.say('move.deleteAsk', { name }), confirmText: words.say('delete'), variant: 'danger',
      message: words.say('move.deleteText', { from: words.state(model, move.from_state), to: words.state(model, move.to_state) }),
    })) return;
    try {
      await firstValueFrom(this.service.removeMove(move), { defaultValue: undefined });
      this.done.set(words.say('move.deleted', { name }));
      this.changed.emit();
    } catch (error) {
      this.failed.set(words.fault(error, 'move.taken'));
    }
  }

  private show(form: { move?: Move; start?: { from: string; to: string } }): void {
    this.done.set(null);
    this.failed.set(null);
    this.form.set(form);
  }
}
