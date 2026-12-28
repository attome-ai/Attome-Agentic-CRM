import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { FieldInputComponent } from '@attome/xrm/core/entity/fields';
import type { EngineFormBase } from '../xrm-form.base';

/**
 * One part of a form: what it is called, then its fields in columns, then
 * whatever stands between the tags. Draws nothing when the record type has none
 * of the fields, so a form can name those an app adds. A folded one says only
 * its name and what is in it, until somebody opens it.
 *
 * ```html
 * <xrm-form-section [form]="this" heading="ticketForm.work" [names]="['status', 'priority']" />
 * ```
 */
@Component({
  selector: 'xrm-form-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldInputComponent, NgTemplateOutlet, TranslatePipe],
  template: `
    @if (fields().length) {
      @if (folded()) {
        <details class="xf-section">
          <summary class="xf-section-header"><h2 class="xf-section-title">{{ heading() | translate }}</h2>&ngsp;<span class="hint" dir="auto">{{ inside() }}</span></summary>
          <ng-container [ngTemplateOutlet]="body" />
        </details>
      } @else {
        <section class="xf-section">
          <div class="xf-section-header"><h2 class="xf-section-title">{{ heading() | translate }}</h2></div>
          <ng-container [ngTemplateOutlet]="body" />
        </section>
      }
    }
    <ng-template #body>
      <div class="xf-section-body">
        <div [class]="'xf-grid-' + columns()">
          @for (field of fields(); track field.id) {
            <attome-field-input [field]="field" [entityName]="form().name()" [recordId]="form().id()" [hint]="hints()[field.name] ?? ''" />
          }
        </div>
        <ng-content />
      </div>
    </ng-template>
  `,
  styles: [`:host { display: contents; }`],
})
export class FormSectionComponent {
  private readonly format = inject(LocalFormat);

  /** The form it is part of (`[form]="this"`). */
  readonly form = input.required<EngineFormBase>();
  /** Catalog key of its name. */
  readonly heading = input.required<string>();
  /** Its fields, in the order a person fills them in. */
  readonly names = input.required<readonly string[]>();
  /** Of four the first is the widest. */
  readonly columns = input<2 | 3 | 4>(2);
  readonly folded = input(false, { transform: booleanAttribute });
  /** What helps to fill a field in, by the field's name, in the reader's words. */
  readonly hints = input<Readonly<Record<string, string>>>({});

  protected readonly fields = computed(() => this.form().fieldsIn(this.names()));
  protected readonly inside = computed(() => this.format.list(this.fields().map(field => field.display_name || field.name)));
}
