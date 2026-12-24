import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, model } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { FieldPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';

import { targetParts } from './domain-words';

/** What a policy or an exception is about: a record type or one of its fields, as two fields of the form around it. */
@Component({
  selector: 'xrm-policy-target',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldPickerComponent, TranslatePipe, TypePickerComponent],
  template: `
    <div class="field grow"><label [for]="inputId() + '-type'">{{ 'governanceDomains.type' | translate }}</label>
      <xrm-type-picker required [inputId]="inputId() + '-type'" [testId]="inputId() + '-type'" [value]="parts().type || null" (valueChange)="target.set($event ?? '')" /></div>
    @if (fields()) {
      <div class="field grow"><label [for]="inputId() + '-field'">{{ 'governanceDomains.field' | translate }}</label>
        <xrm-field-picker [entity]="parts().type" [inputId]="inputId() + '-field'" [testId]="inputId() + '-field'" [placeholder]="'governanceDomains.wholeType' | translate"
                          [value]="parts().field || null" (valueChange)="target.set($event ? parts().type + '.' + $event : parts().type)" /></div>
    }
  `,
  styles: ':host { display: contents; }',
})
export class PolicyTargetComponent {
  /** `contact`, or `contact.email`. */
  readonly target = model.required<string>();
  /** Whether it can be about one field only. */
  readonly fields = input(false, { transform: booleanAttribute });
  readonly inputId = input.required<string>();
  protected readonly parts = computed(() => targetParts(this.target()));
}
