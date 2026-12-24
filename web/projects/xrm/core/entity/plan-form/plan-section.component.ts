import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { FieldInputComponent } from '@attome/xrm/core/entity';
import type { FieldSchema } from '@attome/xrm';

import type { PlanRelated } from './plan';
import { gridClass } from './plan';
import { PlanRelatedComponent } from './plan-related.component';

/**
 * One section of a form: its fields in columns, then its lists. It sits in a
 * `formGroup` with a control for every field. The record form and the form
 * designer's preview both draw with it.
 */
@Component({
  selector: 'xrm-plan-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldInputComponent, PlanRelatedComponent],
  template: `
    <section class="xf-section">
      <div class="xf-section-header">
        <div class="xf-section-meta"><h2 class="xf-section-title" dir="auto">{{ heading() }}</h2></div>
      </div>
      <div class="xf-section-body">
        @if (fields().length) {
          <div [class]="grid()">
            @for (field of fields(); track field.id) {
              <attome-field-input [field]="field" [entityName]="entity()" [recordId]="recordId()" />
            }
          </div>
        }
        @for (list of lists(); track $index) {
          <xrm-plan-related [list]="list" [recordId]="recordId()" />
        }
      </div>
    </section>
  `,
  styles: [`:host { display: block; }`],
})
export class PlanSectionComponent {
  readonly heading = input.required<string>();
  /** The columns its fields are laid out in. */
  readonly columns = input<number | undefined>();
  readonly fields = input.required<readonly FieldSchema[]>();
  readonly lists = input<readonly PlanRelated[]>([]);
  /** The record type on the form, by its API name. */
  readonly entity = input.required<string>();
  /** The record on the form; none while a new one is being filled in. */
  readonly recordId = input<string | null>(null);

  protected readonly grid = computed(() => gridClass(this.columns()));
}
