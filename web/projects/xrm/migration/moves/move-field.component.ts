import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ModalComponent } from '@attome/base/ui';

import { type FieldMapping, KINDS, fitsAsName } from './model-mapping';
import { MoveWords } from './move-words';

/** What a new field is, or which choice here each value of a choice field becomes. */
@Component({
  selector: 'xrm-move-field',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalComponent, TranslatePipe],
  template: `
    <base-modal side testId="move-field" [open]="true" [heading]="field().source_label" [lead]="isNew() ? words.say('newFieldLead', { name: field().source_label }) : words.say('valuesLead')" (closed)="closed.emit()">
      <form id="move-field-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        @if (isNew()) {
          <label class="field"><span>{{ 'moves.kind' | translate }}</span>
            <select data-kind (change)="kind.set($any($event.target).value)">
              @for (one of kinds(); track one) { <option [value]="one" [selected]="kind() === one">{{ words.kind(one) }}</option> }
            </select></label>
          <label class="field"><span>{{ 'moves.apiName' | translate }}</span>
            <input required dir="ltr" maxlength="48" autocomplete="off" spellcheck="false" data-name [value]="name()" (input)="name.set($any($event.target).value)" [attr.aria-invalid]="name() && !nameFits() ? true : null" />
            @if (name() && !nameFits()) { <span class="field-error">{{ 'moves.nameRule' | translate }}</span> } @else { <span class="hint">{{ 'moves.nameHint' | translate }}</span> }</label>
        } @else {
          @for (value of values(); track value.source; let i = $index) {
            <label class="field"><span dir="auto">{{ value.source }}</span>
              <select [attr.data-value]="value.source" (change)="send(i, $any($event.target).value)">
                <option value="" [selected]="!value.target">{{ 'moves.addChoice' | translate: { name: value.source } }}</option>
                @for (choice of choices(); track choice) { <option [value]="choice" [selected]="value.target === choice">{{ labelOf(choice) }}</option> }
              </select></label>
          }
        }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="move-field-form" class="btn btn-primary" data-take [disabled]="isNew() && !nameFits()">{{ 'moves.take' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class MoveFieldComponent {
  protected readonly words = inject(MoveWords);

  readonly field = input.required<FieldMapping>();
  /** The record type here the field goes into. */
  readonly type = input('');
  /** The choices of the field here. */
  readonly choices = input<readonly string[]>([]);
  readonly saved = output<Partial<FieldMapping>>();
  readonly closed = output();

  protected readonly isNew = computed(() => this.field().action === 'create');
  protected readonly kinds = computed(() => (this.field().lookup_target ? [...KINDS, 'lookup'] : KINDS));
  protected readonly kind = linkedSignal(() => this.field().field_type);
  protected readonly name = linkedSignal(() => this.field().target);
  protected readonly nameFits = computed(() => fitsAsName(this.name()));
  protected readonly values = linkedSignal(() => this.field().choices);

  protected labelOf(choice: string): string { return this.words.choice(this.type(), this.field().target, choice); }

  protected send(at: number, choice: string): void {
    this.values.update(values => values.map((value, i) => (i === at ? { ...value, target: choice || null } : value)));
  }

  protected save(): void {
    if (this.isNew() && !this.nameFits()) return;
    this.saved.emit(this.isNew() ? { field_type: this.kind(), target: this.name() } : { choices: this.values() });
  }
}
