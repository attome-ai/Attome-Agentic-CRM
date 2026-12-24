import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { FieldsPickerComponent } from '@attome/xrm/core/entity/pickers';
import { firstValueFrom } from 'rxjs';

import { type StateModel, StateModelsService } from './state-models.service';
import { StateWords } from './state-words';

/** What holds while a record is in one state: which fields stay open, and the reasons it needs to get there. */
@Component({
  selector: 'xrm-state-rules-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldsPickerComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="state-form" [open]="true" [heading]="words.state(model(), state())" (closed)="closed.emit()">
      <form id="state-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="checkbox-row"><input type="checkbox" role="switch" data-state-lock [checked]="lock()" (change)="lock.set($any($event.target).checked)" />
          <span class="row-text">{{ 'stateModels.state.lock' | translate }}<span class="row-note">{{ 'stateModels.state.lockHint' | translate }}</span></span></label>
        @if (lock()) {
          <div class="field"><label for="state-fields">{{ 'stateModels.state.except' | translate }}</label>
            <xrm-fields-picker inputId="state-fields" testId="state-fields" [entity]="model().entity_logicalname" [(names)]="editable" /></div>
        }
        <label class="checkbox-row"><input type="checkbox" role="switch" data-state-ask [checked]="ask()" [disabled]="!model().reason_field" (change)="ask.set($any($event.target).checked)" />
          <span class="row-text">{{ 'stateModels.state.ask' | translate }}<span class="row-note">{{ (model().reason_field ? 'stateModels.state.askHint' : 'stateModels.state.askFirst') | translate }}</span></span></label>
        @if (ask()) {
          @if (offered(); as choices) {
            <fieldset class="field-stack"><legend>{{ 'stateModels.state.reasons' | translate }}</legend>
              @for (one of choices; track one) {
                <label class="checkbox-row"><input type="checkbox" [attr.data-reason]="one" [checked]="reasons().includes(one)" (change)="turn(one, $any($event.target).checked)" /><span>{{ words.reason(model(), one) }}</span></label>
              }
            </fieldset>
          } @else {
            <div class="field"><label for="state-reason">{{ 'stateModels.state.reasons' | translate }}</label>
              @if (reasons().length) {
                <ul class="chip-list">
                  @for (one of reasons(); track one) {
                    <li class="chip">{{ one }}<button type="button" class="chip-remove" [attr.aria-label]="'pickers.remove' | translate: { name: one }" (click)="turn(one, false)"><i class="las la-times" aria-hidden="true"></i></button></li>
                  }
                </ul>
              }
              <div class="with-buttons">
                <input id="state-reason" maxlength="200" data-new-reason [value]="typed()" (input)="typed.set($any($event.target).value)" (keydown.enter)="$event.preventDefault(); add()" />
                <button type="button" class="btn" data-add-reason [disabled]="!typed().trim()" (click)="add()">{{ 'stateModels.state.addReason' | translate }}</button>
              </div></div>
          }
        }
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="state-form" class="btn btn-primary" data-state-save [disabled]="busy()">{{ 'stateModels.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class StateRulesFormComponent {
  private readonly service = inject(StateModelsService);
  protected readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  readonly state = input.required<string>();
  readonly saved = output();
  readonly closed = output();

  private readonly held = computed(() => {
    const [model, state] = [this.model(), this.state()];
    return { lock: model.locked_states?.find(one => one.state === state), reasons: model.reasons?.find(one => one.state === state)?.reasons ?? [] };
  });
  protected readonly lock = linkedSignal(() => !!this.held().lock);
  protected readonly editable = linkedSignal<readonly string[]>(() => this.held().lock?.editable ?? []);
  protected readonly ask = linkedSignal(() => this.held().reasons.length > 0);
  protected readonly reasons = linkedSignal<readonly string[]>(() => this.held().reasons);
  /** What the reasons can be, when the field that keeps them offers choices: also one that is asked for but no longer offered. */
  protected readonly offered = computed(() => {
    const choices = this.words.reasonChoices(this.model());
    return choices?.length ? [...new Set([...choices, ...this.held().reasons])] : null;
  });
  protected readonly typed = signal('');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected turn(reason: string, on: boolean): void {
    this.reasons.update(all => (on ? [...all, reason] : all.filter(one => one !== reason)));
    this.failed.set(null);
  }

  /** Takes over what stands in the box. */
  protected add(): void {
    const reason = this.typed().trim();
    this.typed.set('');
    if (reason && !this.reasons().includes(reason)) this.turn(reason, true);
  }

  protected async save(): Promise<void> {
    if (this.busy()) return;
    if (this.ask() && !this.offered()) this.add();
    const [model, state, reasons] = [this.model(), this.state(), this.ask() ? this.reasons() : []];
    if (this.ask() && !reasons.length) { this.failed.set(this.words.say('state.needsReason')); return; }
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.update(model, {
        locked_states: [...(model.locked_states ?? []).filter(one => one.state !== state), ...(this.lock() ? [{ state, editable: [...this.editable()] }] : [])],
        reasons: [...(model.reasons ?? []).filter(one => one.state !== state), ...(reasons.length ? [{ state, reasons: [...reasons] }] : [])],
      }));
      this.saved.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'form.taken'));
    } finally {
      this.busy.set(false);
    }
  }
}
