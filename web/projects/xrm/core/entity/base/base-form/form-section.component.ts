import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { FieldInputComponent } from '@attome/xrm/core/entity/fields';
import type { EngineFormBase } from '../xrm-form.base';

/**
 * One part of a form: what it is called, then its fields in two columns, then
 * whatever stands between the tags. Draws nothing when the record type has none
 * of the fields, so a form can name those an app adds.
 *
 * ```html
 * <xrm-form-section [form]="this" heading="ticketForm.work" [names]="['status', 'priority']" />
 * ```
 */
@Component({
  selector: 'xrm-form-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldInputComponent, TranslatePipe],
  template: `
    @if (fields().length) {
      <section class="xf-section">
        <div class="xf-section-header"><h2 class="xf-section-title">{{ heading() | translate }}</h2></div>
        <div class="xf-section-body">
          <div class="xf-grid-2">
            @for (field of fields(); track field.id) {
              <attome-field-input [field]="field" [entityName]="form().name()" [recordId]="form().id()" />
            }
          </div>
          <ng-content />
        </div>
      </section>
    }
  `,
  styles: [`:host { display: contents; }`],
})
export class FormSectionComponent {
  /** The form it is part of (`[form]="this"`). */
  readonly form = input.required<EngineFormBase>();
  /** Catalog key of its name. */
  readonly heading = input.required<string>();
  /** Its fields, in the order a person fills them in. */
  readonly names = input.required<readonly string[]>();

  protected readonly fields = computed(() => this.form().fieldsIn(this.names()));
}
