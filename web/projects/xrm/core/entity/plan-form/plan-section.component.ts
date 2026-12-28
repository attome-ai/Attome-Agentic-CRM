import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, viewChildren } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { FieldInputComponent } from '@attome/xrm/core/entity';
import type { FieldSchema } from '@attome/xrm';

import type { PlanRelated } from './plan';
import { gridClass } from './plan';
import { PlanRelatedComponent } from './plan-related.component';

/**
 * One section of a form: its fields in columns, then its lists. It sits in a
 * `formGroup` with a control for every field. The record form and the form
 * designer's preview both draw with it. A list alone in its section goes by
 * the section's name, and starts a new line from there.
 */
@Component({
  selector: 'xrm-plan-section',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldInputComponent, NgTemplateOutlet, PlanRelatedComponent, TranslatePipe],
  template: `
    @if (folded()) {
      <details class="xf-section">
        <summary class="xf-section-header"><h2 class="xf-section-title" dir="auto">{{ heading() }}</h2>&ngsp;<span class="hint" dir="auto">{{ inside() }}</span></summary>
        <ng-container [ngTemplateOutlet]="body" />
      </details>
    } @else {
      <section class="xf-section">
        <div class="xf-section-header">
          <h2 class="xf-section-title" dir="auto">{{ heading() }}</h2>
          @if (adds()) {
            <button type="button" class="btn btn-sm xf-section-header-action" data-testid="line-add" (click)="add()"><i class="las la-plus" aria-hidden="true"></i>{{ 'xrmLines.add' | translate }}</button>
          }
        </div>
        <ng-container [ngTemplateOutlet]="body" />
      </section>
    }
    <ng-template #body>
      <div class="xf-section-body">
        @if (fields().length) {
          <div [class]="grid()">
            @for (field of fields(); track field.id) {
              <attome-field-input [field]="field" [entityName]="entity()" [recordId]="recordId()" />
            }
          </div>
        }
        @for (list of lists(); track $index) {
          <xrm-plan-related [list]="list" [recordId]="recordId()" [bare]="alone()" />
        }
      </div>
    </ng-template>
  `,
  styles: [`:host { display: block; }`],
})
export class PlanSectionComponent {
  private readonly format = inject(LocalFormat);

  readonly heading = input.required<string>();
  /** The columns its fields are laid out in. */
  readonly columns = input<number | undefined>();
  readonly fields = input.required<readonly FieldSchema[]>();
  readonly lists = input<readonly PlanRelated[]>([]);
  /** Its name and what is in it show until somebody opens it. */
  readonly folded = input(false);
  /** The record type on the form, by its API name. */
  readonly entity = input.required<string>();
  /** The record on the form; none while a new one is being filled in. */
  readonly recordId = input<string | null>(null);

  private readonly drawnLists = viewChildren(PlanRelatedComponent);
  protected readonly grid = computed(() => gridClass(this.columns()));
  protected readonly inside = computed(() => this.format.list(this.fields().map(field => field.display_name || field.name)));
  /** Its one list is all it holds. */
  protected readonly alone = computed(() => !this.fields().length && this.lists().length === 1);
  protected readonly adds = computed(() => this.alone() && !!this.drawnLists().at(0)?.canAdd());

  protected add(): void { this.drawnLists().at(0)?.add(); }
}
