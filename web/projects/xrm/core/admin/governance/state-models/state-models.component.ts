import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { StateModelComponent } from './state-model.component';
import { StateModelFormComponent } from './state-model-form.component';
import { type StateModel, type StateModelRow, StateModelsService } from './state-models.service';
import { StateWords } from './state-words';

/** The state models: which states the records of a type go through, and who may move them (M07). `?id=` opens one, `&tab=` one of its parts. */
@Component({
  selector: 'xrm-state-models',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, PageHeaderComponent, StateModelComponent, StateModelFormComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (said(); as text) { <p class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (id()) {
        @if (open(); as model) {
          <xrm-state-model [model]="model" [tab]="tab()" (edit)="form.set({ model })" (changed)="reload()" (removed)="gone(model)" />
        } @else {
          <base-page-header [heading]="'stateModels.title' | translate" [crumb]="'stateModels.title' | translate" crumbLink="/xrm/admin/state-models" />
          @if (detail.loading()) { <base-message kind="loading" /> }
          @else if (missing()) { <div class="card"><base-message kind="empty" icon="las la-project-diagram" [heading]="'stateModels.missing' | translate" [text]="'stateModels.missingText' | translate" /></div> }
          @else if (detail.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
        }
      } @else {
        <base-page-header [heading]="'stateModels.title' | translate" [lead]="'stateModels.lead' | translate">
          @if (models.value()?.length !== 0) { <button type="button" class="btn btn-primary" data-new (click)="form.set({})">{{ 'stateModels.add' | translate }}</button> }
        </base-page-header>
        <base-data-table testId="state-models" sort="entity_logicalname" [columns]="columns()" [rows]="models.value()" [error]="models.error()" (retry)="reload()"
                         [label]="'stateModels.title' | translate" [emptyHeading]="'stateModels.none' | translate" [emptyText]="'stateModels.noneText' | translate">
          <button emptyAction type="button" class="btn btn-primary" data-new (click)="form.set({})">{{ 'stateModels.add' | translate }}</button>
        </base-data-table>
      }
      @if (form(); as what) { <xrm-state-model-form [model]="what.model ?? null" (saved)="saved($event, !what.model)" (closed)="form.set(null)" /> }
    </section>
  `,
})
export class StateModelsComponent {
  private readonly service = inject(StateModelsService);
  private readonly router = inject(Router);
  protected readonly words = inject(StateWords);

  /** The model that is open. */
  readonly id = input<string>();
  readonly tab = input<string>();

  private readonly turn = signal(0);
  protected readonly models = answerTo(() => (this.id() ? null : { turn: this.turn() }), () => this.service.list());
  protected readonly detail = answerTo(() => { const id = this.id(); return id ? { id, turn: this.turn() } : null; }, ({ id }) => this.service.get(id));
  /** The model the address names, never the one that was open before it. */
  protected readonly open = computed(() => { const model = this.detail.value(); return model?.id === this.id() ? model : null; });
  protected readonly missing = computed(() => this.detail.problem()?.kind === 'not_found');
  /** The open form: of a model to change, or of a new one. */
  protected readonly form = signal<{ model?: StateModel } | null>(null);
  /** What was just done, said on the page it belongs to (a model's, or the list) and nowhere after. */
  private readonly done = signal<{ at: string | null; words: string } | null>(null);
  protected readonly said = computed(() => (this.done()?.at === (this.id() ?? null) ? this.done()?.words ?? null : null));

  protected readonly columns = computed<DataColumn<StateModelRow>[]>(() => {
    const { words } = this;
    return [
      { key: 'entity_logicalname', label: words.say('type'), value: row => words.type(row), note: row => words.name(row.name), link: row => `/xrm/admin/state-models?id=${row.id}` },
      { key: 'state_field', label: words.say('field'), value: row => words.field(row) },
      { key: 'initial_state', label: words.say('starts'), value: row => words.state(row, row.initial_state) },
      ...(this.models.value()?.some(row => row.record_type) ? [{ key: 'record_type', label: words.say('only'), value: (row: StateModelRow) => words.kind(row) }] : []),
      { key: 'is_active', label: words.say('inUse'), kind: 'yes-no' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected saved(model: StateModel, isNew: boolean): void {
    this.form.set(null);
    this.reload();
    this.done.set({ at: model.id, words: isNew ? this.words.say('created', { name: this.words.name(model.name) }) : this.words.say('saved') });
    if (this.id() !== model.id) void this.router.navigate(['/xrm/admin/state-models'], { queryParams: { id: model.id } });
  }

  protected gone(model: StateModel): void {
    this.done.set({ at: null, words: this.words.say('deleted', { name: this.words.name(model.name) }) });
    void this.router.navigate(['/xrm/admin/state-models']);
  }
}
