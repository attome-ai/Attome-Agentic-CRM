import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { firstValueFrom } from 'rxjs';

import { type StateModel, StateModelsService } from './state-models.service';
import { StateWords } from './state-words';

interface Entered { name: string; type: string | null; field: string | null; starts: string; only: string; reason: string | null; inUse: boolean }

/** Begins a state model, or changes what one is called, where it starts and whether it is in use. */
@Component({
  selector: 'xrm-state-model-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, ModalComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal side testId="model-form" [open]="true" [heading]="(model() ? 'stateModels.settings' : 'stateModels.add') | translate" (closed)="closed.emit()">
      <form id="model-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'stateModels.form.name' | translate }}</span>
          <input required maxlength="200" data-model-name [value]="entered().name" (input)="fill({ name: $any($event.target).value })" /></label>
        @if (!model()) {
          <div class="field"><label for="model-type">{{ 'stateModels.type' | translate }}</label>
            <xrm-type-picker required inputId="model-type" testId="model-type" [value]="entered().type" (valueChange)="fill({ type: $event, field: null, starts: '', only: '', reason: null })" /></div>
        }
        <div class="field"><label for="model-field">{{ 'stateModels.form.field' | translate }}</label>
          <xrm-field-picker required inputId="model-field" testId="model-field" [entity]="entered().type" [types]="choiceOnly" [disabled]="fixed()" [value]="entered().field" (valueChange)="fill({ field: $event, starts: '' })" />
          <span class="hint">{{ (fixed() ? 'stateModels.form.fieldFixed' : 'stateModels.form.fieldHint') | translate }}</span></div>
        @if (states().length) {
          <label class="field"><span>{{ 'stateModels.form.starts' | translate }}</span>
            <select required data-model-starts (change)="fill({ starts: $any($event.target).value })">
              @for (state of states(); track state) { <option [value]="state" [selected]="state === starts()">{{ words.state(about(), state) }}</option> }
            </select></label>
        }
        @if (!model() && kinds().length) {
          <label class="field"><span>{{ 'stateModels.form.only' | translate }}</span>
            <select data-model-only (change)="fill({ only: $any($event.target).value })">
              <option value="" [selected]="!entered().only">{{ 'stateModels.form.all' | translate }}</option>
              @for (kind of kinds(); track kind.code) { <option [value]="kind.code" [selected]="kind.code === entered().only">{{ kind.name }}</option> }
            </select>
            @if (entered().only) { <span class="hint">{{ 'stateModels.form.onlyHint' | translate }}</span> }</label>
        }
        <div class="field"><label for="model-reason">{{ 'stateModels.form.reason' | translate }}</label>
          <xrm-field-picker inputId="model-reason" testId="model-reason" [entity]="entered().type" [types]="reasonTypes" [value]="entered().reason" (valueChange)="fill({ reason: $event })" />
          <span class="hint">{{ 'stateModels.form.reasonHint' | translate }}</span></div>
        <label class="checkbox-row"><input type="checkbox" role="switch" data-model-in-use [checked]="entered().inUse" (change)="fill({ inUse: $any($event.target).checked })" />
          <span>{{ 'stateModels.inUse' | translate }}</span></label>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="model-form" class="btn btn-primary" data-model-save [disabled]="busy()">{{ (model() ? 'stateModels.save' : 'stateModels.form.create') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class StateModelFormComponent {
  private readonly service = inject(StateModelsService);
  protected readonly words = inject(StateWords);

  /** The model to change; without one a new model begins. */
  readonly model = input<StateModel | null>(null);
  readonly saved = output<StateModel>();
  readonly closed = output();

  protected readonly choiceOnly = ['choice'];
  protected readonly reasonTypes = ['choice', 'text'];
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  private readonly typed = signal<Partial<Entered>>({});
  protected readonly entered = computed<Entered>(() => {
    const own = this.model();
    return {
      name: own?.name ?? '', type: own?.entity_logicalname ?? null, field: own?.state_field ?? null, starts: own?.initial_state ?? '', only: own?.record_type ?? '',
      reason: own?.reason_field ?? null, inUse: own?.is_active ?? true, ...this.typed(),
    };
  });

  protected readonly about = computed(() => ({ entity_logicalname: this.entered().type ?? '', state_field: this.entered().field ?? '' }));
  /** Its moves name the choices of this field. */
  protected readonly fixed = computed(() => !!this.model()?.transitions.length);
  protected readonly states = computed(() => {
    const { type, field, starts } = this.entered();
    return type && field ? this.words.offered(this.about(), starts) : [];
  });
  protected readonly starts = computed(() => this.entered().starts || this.states()[0] || '');
  protected readonly kinds = computed(() => (this.entered().type ? this.words.kinds(this.entered().type!) : []));

  protected fill(part: Partial<Entered>): void {
    this.typed.update(typed => ({ ...typed, ...part }));
    this.failed.set(null);
  }

  protected async save(): Promise<void> {
    const [own, { name, type, field, only, reason, inUse }, starts] = [this.model(), this.entered(), this.starts()];
    if (this.busy() || !name.trim() || !type || !field) return;
    if (!starts) { this.failed.set(this.words.say('state.none')); return; }
    // Reasons need the field that keeps them: without it they go too.
    const what = { name: name.trim(), state_field: field, initial_state: starts, is_active: inUse, reason_field: reason, ...(reason ? {} : { reasons: [] }) };
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(own ? this.service.update(own, what) : this.service.create({ ...what, entity_logicalname: type, record_type: only || null })));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'form.taken'));
    } finally {
      this.busy.set(false);
    }
  }
}
