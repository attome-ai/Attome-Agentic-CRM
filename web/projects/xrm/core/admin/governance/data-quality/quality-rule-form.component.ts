import { ChangeDetectionStrategy, Component, inject, input, linkedSignal, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { ExpressionEditorComponent } from '@attome/xrm/core/admin/expression-editor';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { firstValueFrom } from 'rxjs';

import { DataQualityService, type QualityRule, RULE_KINDS, type RuleKind } from './data-quality.service';
import { QualityWords } from './quality-words';

/** Writes a rule, or changes the condition of one; what it is about stays as it was made. */
@Component({
  selector: 'xrm-quality-rule-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExpressionEditorComponent, FieldPickerComponent, ModalComponent, TranslatePipe, TypePickerComponent],
  template: `
    <base-modal side testId="rule-form" [open]="true" [heading]="(rule() ? 'dataQuality.changeRule' : 'dataQuality.addRule') | translate" (closed)="closed.emit()">
      <form id="rule-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (rule(); as known) {
          <dl class="facts">
            <dt>{{ 'dataQuality.type' | translate }}</dt><dd>{{ words.type(known.entity) }}</dd>
            @if (known.attribute; as field) { <dt>{{ 'dataQuality.field' | translate }}</dt><dd>{{ words.field(known.entity, field) }}</dd> }
            <dt>{{ 'dataQuality.checks' | translate }}</dt><dd>{{ words.dimension($any(known.dimension)) }}</dd>
          </dl>
        } @else {
          <div class="field"><label for="rule-type">{{ 'dataQuality.type' | translate }}</label>
            <xrm-type-picker required inputId="rule-type" testId="rule-type" [(value)]="entity" /></div>
          <fieldset class="choice-cards"><legend>{{ 'dataQuality.checks' | translate }}</legend>
            @for (one of kinds; track one) {
              <label><input type="radio" name="rule-kind" [value]="one" [checked]="kind() === one" (change)="kind.set(one)" /><strong>{{ words.dimension(one) }}</strong><span class="hint">{{ 'dataQuality.ruleKind.' + one | translate }}</span></label>
            }
          </fieldset>
          <div class="field"><label for="rule-field">{{ 'dataQuality.field' | translate }}</label>
            <xrm-field-picker inputId="rule-field" testId="rule-field" [entity]="entity()" [(value)]="field" /><span class="hint">{{ 'dataQuality.ruleFieldHint' | translate }}</span></div>
        }
        <div class="field"><span class="field-label">{{ 'dataQuality.condition' | translate }}</span>
          @if (entity(); as name) { <xrm-expression-editor placeholder="amount >= 0" [entity]="name" [label]="'dataQuality.condition' | translate" [(value)]="expression" /> }
          <span class="hint">{{ (entity() ? 'dataQuality.conditionHint' : 'dataQuality.typeFirst') | translate }}</span></div>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="rule-form" class="btn btn-primary" data-rule-save [disabled]="busy()">{{ (rule() ? 'dataQuality.save' : 'dataQuality.addRule') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class QualityRuleFormComponent {
  private readonly service = inject(DataQualityService);
  protected readonly words = inject(QualityWords);

  /** The rule to change; a new one is written without it. */
  readonly rule = input.required<QualityRule | null>();
  /** The record type a new rule starts with. */
  readonly type = input<string | null>(null);
  readonly saved = output();
  readonly closed = output();

  protected readonly kinds = RULE_KINDS;
  protected readonly entity = linkedSignal<string | null>(() => this.rule()?.entity ?? this.type());
  protected readonly field = linkedSignal<string | null, string | null>({ source: this.entity, computation: () => null });
  protected readonly kind = signal<RuleKind>('validity');
  protected readonly expression = linkedSignal(() => this.rule()?.expression ?? '');
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected async save(): Promise<void> {
    const [rule, entity, expression] = [this.rule(), this.entity(), this.expression().trim()];
    if (this.busy() || !entity) return;
    if (!expression) { this.failed.set(this.words.say('conditionNeeded')); return; }
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(rule ? this.service.updateRule(rule, { expression }) : this.service.createRule({ entity, attribute: this.field(), dimension: this.kind(), expression }));
      this.saved.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error));
    } finally {
      this.busy.set(false);
    }
  }
}
