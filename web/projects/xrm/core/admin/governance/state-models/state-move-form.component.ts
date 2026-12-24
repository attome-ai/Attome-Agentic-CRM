import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { type ComboOption, ModalComponent } from '@attome/base/ui';
import { OrderedChoiceComponent } from '@attome/xrm/canvas';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { ApprovalStepsComponent, type StepDraft, draftOf, missingIn, stepOf } from '@attome/xrm/core/approvals';
import { PrivilegePickerComponent } from '@attome/xrm/core/entity/pickers';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { actionWords } from '@attome/xrm/core/shipped-names';
import { firstValueFrom } from 'rxjs';

import { type Move, type StateModel, StateModelsService } from './state-models.service';
import { StateWords } from './state-words';

interface Entered {
  from: string;
  to: string;
  name: string;
  who: string | null;
  when: string;
  approval: boolean;
  steps: readonly StepDraft[];
  waiting: string;
  refused: string;
  auto: boolean;
  autoWhen: string;
  runs: readonly string[];
  place: number;
}

/** Allows a move from one state to another, or changes what one asks for and does. */
@Component({
  selector: 'xrm-state-move-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ApprovalStepsComponent, ExpressionEditorComponent, ModalComponent, OrderedChoiceComponent, OwnerLayerBadgeComponent, PrivilegePickerComponent, TranslatePipe],
  template: `
    <base-modal side testId="move-form" [open]="true" [heading]="move() ? (locked() ? words.name(move()!.name) : words.say('move.edit', { name: words.name(move()!.name) })) : words.say('move.add')" (closed)="closed.emit()">
      <form id="move-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (locked()) { <p class="notice"><i class="las la-info-circle" aria-hidden="true"></i>{{ words.say('move.shipped', { name: words.name(move()!.name) }) }}</p> <xrm-owner-layer-badge [layer]="move()!.owner_layer" /> }
        <fieldset class="bare field-stack" [disabled]="locked()">
          <div class="form-row-2">
            @for (end of ends; track end) {
              <label class="field"><span>{{ 'stateModels.move.' + end | translate }}</span>
                <select required [attr.data-move-end]="end" (change)="fill(end === 'from' ? { from: $any($event.target).value } : { to: $any($event.target).value })">
                  <option value="" [selected]="!entered()[end]"></option>
                  @for (state of states(); track state) { <option [value]="state" [selected]="state === entered()[end]">{{ words.state(model(), state) }}</option> }
                </select></label>
            }
          </div>
          <label class="field"><span>{{ 'stateModels.move.name' | translate }}</span>
            <input required maxlength="200" data-move-name [value]="entered().name" (input)="fill({ name: $any($event.target).value })" />
            <span class="hint">{{ 'stateModels.move.nameHint' | translate }}</span></label>
          <div class="field"><label for="move-who">{{ 'stateModels.move.who' | translate }}</label>
            <xrm-privilege-picker inputId="move-who" testId="move-who" [placeholder]="'stateModels.move.everybody' | translate" [value]="entered().who" (valueChange)="fill({ who: $event })" />
            <span class="hint">{{ 'stateModels.move.whoHint' | translate }}</span></div>
          <div class="field"><span class="field-label">{{ 'stateModels.move.when' | translate }}</span>
            <xrm-expression-editor [entity]="model().entity_logicalname" [rows]="2" [preview]="false" [disabled]="locked()" [label]="'stateModels.move.when' | translate" [value]="entered().when" (valueChange)="fill({ when: $event })" />
            <span class="hint">{{ 'stateModels.move.whenHint' | translate }}</span></div>

          <label class="checkbox-row"><input type="checkbox" role="switch" data-move-approval [checked]="entered().approval" (change)="fill({ approval: $any($event.target).checked })" />
            <span>{{ 'stateModels.move.approval' | translate }}</span></label>
          @if (entered().approval) {
            <xrm-approval-steps [steps]="entered().steps" (stepsChange)="fill({ steps: $event })" />
            <div class="form-row-2">
              <label class="field"><span>{{ 'stateModels.move.waiting' | translate }}</span>
                <select required data-move-waiting (change)="fill({ waiting: $any($event.target).value })">
                  <option value="" [selected]="!entered().waiting"></option>
                  @for (state of waitingStates(); track state) { <option [value]="state" [selected]="state === entered().waiting">{{ words.state(model(), state) }}</option> }
                </select></label>
              <label class="field"><span>{{ 'stateModels.move.refused' | translate }}</span>
                <select data-move-refused (change)="fill({ refused: $any($event.target).value })">
                  <option value="" [selected]="!entered().refused">{{ 'stateModels.move.asBefore' | translate }}</option>
                  @for (state of states(); track state) { @if (state !== entered().waiting) { <option [value]="state" [selected]="state === entered().refused">{{ words.state(model(), state) }}</option> } }
                </select></label>
            </div>
          }

          <label class="checkbox-row"><input type="checkbox" role="switch" data-move-auto [checked]="entered().auto" (change)="fill({ auto: $any($event.target).checked })" />
            <span>{{ 'stateModels.move.auto' | translate }}</span></label>
          @if (entered().auto) {
            <div class="field"><span class="field-label">{{ 'stateModels.move.autoWhen' | translate }}</span>
              <xrm-expression-editor [entity]="model().entity_logicalname" [rows]="2" [preview]="false" [disabled]="locked()" [label]="'stateModels.move.autoWhen' | translate" [value]="entered().autoWhen" (valueChange)="fill({ autoWhen: $event })" />
              <span class="hint">{{ 'stateModels.move.autoHint' | translate }}</span></div>
          }

          <details [open]="stored().runs.length > 0">
            <summary>{{ 'stateModels.move.more' | translate }}</summary>
            <div class="field-stack">
              <xrm-ordered-choice testId="move-runs" [label]="'stateModels.move.runs' | translate" [adding]="'stateModels.move.runsAdd' | translate" [usual]="'stateModels.move.runsNone' | translate"
                                  [options]="actions()" [chosen]="entered().runs" (changed)="fill({ runs: $event })" />
              <label class="field"><span>{{ 'stateModels.move.place' | translate }}</span>
                <input type="number" step="1" data-move-place [value]="entered().place" (input)="fill({ place: $any($event.target).valueAsNumber || 0 })" />
                <span class="hint">{{ 'stateModels.move.placeHint' | translate }}</span></label>
            </div>
          </details>
        </fieldset>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ (locked() ? 'ui.close' : 'work.keep') | translate }}</button>
        @if (!locked()) { <button type="submit" form="move-form" class="btn btn-primary" data-move-save [disabled]="busy()">{{ (move() ? 'stateModels.save' : 'stateModels.move.create') | translate }}</button> }
      </ng-container>
    </base-modal>
  `,
  styles: 'details > .field-stack { margin-block-start: 1rem; }',
})
export class StateMoveFormComponent {
  private readonly service = inject(StateModelsService);
  private readonly lang = inject(LangService);
  protected readonly words = inject(StateWords);

  readonly model = input.required<StateModel>();
  /** The move to change; without one a new move begins. */
  readonly move = input<Move | null>(null);
  /** The two states a new move was drawn between. */
  readonly start = input<{ from: string; to: string } | null>(null);
  /** Only to look at: the move came with an app. */
  readonly locked = input(false);
  readonly saved = output<Move>();
  readonly closed = output();

  protected readonly ends = ['from', 'to'] as const;
  protected readonly states = computed(() => this.words.states(this.model()));
  /** A record cannot wait in the state it comes from, in the one it goes to, or in the first of all. */
  protected readonly waitingStates = computed(() => {
    const { from, to } = this.entered();
    return this.states().filter(state => ![from, to, this.model().initial_state].includes(state));
  });
  private readonly runnable = answerTo(() => 'actions', () => this.service.actions());
  protected readonly actions = computed<ComboOption[]>(() => {
    const locale = this.lang.intlLocale();
    return (this.runnable.value() ?? []).map(one => ({ value: one.id, label: actionWords(one.id), note: one.description })).sort((a, b) => a.label.localeCompare(b.label, locale));
  });

  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  private readonly typed = signal<Partial<Entered>>({});
  protected readonly stored = computed<Entered>(() => {
    const own = this.move();
    const steps = own?.approval_plan?.steps ?? [];
    return {
      from: own?.from_state ?? this.start()?.from ?? '', to: own?.to_state ?? this.start()?.to ?? '', name: own?.name ?? '',
      who: own?.required_privilege ?? null, when: own?.guard_expression ?? '',
      approval: !!own?.approval_plan, steps: steps.length ? steps.map(step => draftOf(step)) : [draftOf(null)], waiting: own?.pending_state ?? '',
      refused: own?.on_reject_state && own.on_reject_state !== own.from_state ? own.on_reject_state : '',
      auto: !!own?.auto_condition, autoWhen: own?.auto_condition ?? '',
      runs: own ? [...own.exit_actions, ...own.entry_actions] : [],
      place: own?.display_order ?? this.model().transitions.reduce((last, one) => Math.max(last, one.display_order), 0) + 10,
    };
  });
  protected readonly entered = computed<Entered>(() => ({ ...this.stored(), ...this.typed() }));

  protected fill(part: Partial<Entered>): void {
    this.typed.update(typed => ({ ...typed, ...part }));
    this.failed.set(null);
  }

  /** What the form still needs. */
  private missing(): string | null {
    const { from, to, approval, steps, waiting, auto, autoWhen } = this.entered();
    if (from === to) return this.words.say('move.same');
    if (approval) {
      const step = missingIn(steps);
      if (step) return this.lang.translate(`approvalPolicies.${step}`);
      if (!this.waitingStates().includes(waiting)) return this.words.say('move.needsWaiting');
    }
    return auto && !autoWhen.trim() ? this.words.say('move.needsWhen') : null;
  }

  protected async save(): Promise<void> {
    const [own, now] = [this.move(), this.entered()];
    if (this.busy() || this.locked() || !now.name.trim() || !now.from || !now.to) return;
    const missing = this.missing();
    if (missing) { this.failed.set(missing); return; }
    const body = {
      from_state: now.from, to_state: now.to, name: now.name.trim(), required_privilege: now.who || null, guard_expression: now.when.trim() || null,
      approval_plan: now.approval ? { steps: now.steps.map(stepOf) } : null, pending_state: now.approval ? now.waiting : null, on_reject_state: (now.approval && now.refused) || null,
      auto_condition: (now.auto && now.autoWhen.trim()) || null, exit_actions: [], entry_actions: [...now.runs], display_order: now.place,
    };
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(own ? this.service.updateMove(own, body) : this.service.addMove(this.model().id, body)));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'move.taken'));
    } finally {
      this.busy.set(false);
    }
  }
}
