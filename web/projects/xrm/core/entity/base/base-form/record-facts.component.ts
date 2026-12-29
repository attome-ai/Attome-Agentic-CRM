import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import { fieldShape, isLongText } from '@attome/xrm/core/entity/data';
import { FieldValueComponent } from '@attome/xrm/core/entity/fields';
import { XRM_FIELD_POLICY, isEmptyFieldValue } from '@attome/xrm/core/entity/kit';

/** Values that need the card's whole width, their name above them. */
const WIDE: ReadonlySet<string> = new Set(['rich_text', 'json', 'file', 'image']);
/** A text longer than this is easier to read across the card than in half of it. */
const LONG = 80;

/**
 * Some of a record's fields as a card to read, for `<ng-template xrmAside>`:
 * each name with its value beside it. An empty field is left out, and with
 * nothing filled in there is no card. "Edit" goes to the first of its fields
 * that a person fills in.
 */
@Component({
  selector: 'xrm-record-facts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FieldValueComponent, NgTemplateOutlet, TranslatePipe],
  template: `
    @if (facts().length) {
      @if (folded()) {
        <details class="card">
          <summary><h2 dir="auto">{{ heading() }}</h2>&ngsp;<span class="hint" dir="auto">{{ inside() }}</span></summary>
          <ng-container [ngTemplateOutlet]="list" />
        </details>
      } @else {
        <section class="card">
          <div class="section-header">
            <h2 dir="auto">{{ heading() }}</h2>
            @if (changeable(); as first) {
              <button type="button" class="btn-text" data-testid="facts-edit" [attr.aria-label]="'fieldInput.editNamed' | translate: { field: heading() }" (click)="policy.edit?.(first)">
                <i class="las la-pen" aria-hidden="true"></i>{{ 'xrmForm.edit' | translate }}
              </button>
            }
          </div>
          <ng-container [ngTemplateOutlet]="list" />
        </section>
      }
    }
    <ng-template #list>
      <dl class="facts">
        @for (fact of facts(); track fact.field.id) {
          <dt dir="auto" [class.wide]="fact.wide">{{ fact.field.display_name || fact.field.name }}</dt>
          <dd [class.wide]="fact.wide">
            <xrm-field-value [field]="fact.field" [value]="fact.value" [row]="record()" [entityName]="entity()" [recordId]="recordId()" />
          </dd>
        }
      </dl>
    </ng-template>
  `,
  styles: `
    :host { display: contents; }
    .wide { grid-column: 1 / -1; }
    dt.wide:not(:first-child) { margin-block-start: .25rem; }
    dd.wide { margin-block-start: -.375rem; }
  `,
})
export class RecordFactsComponent {
  private readonly format = inject(LocalFormat);
  protected readonly policy = inject(XRM_FIELD_POLICY);

  readonly heading = input.required<string>();
  readonly fields = input.required<readonly FieldSchema[]>();
  /** Its name and what is in it show until somebody opens it. */
  readonly folded = input(false, { transform: booleanAttribute });
  /** The record's type and id, for a field that holds files. */
  readonly entity = input<string | null>(null);
  readonly recordId = input<string | null>(null);

  protected readonly record = computed(() => this.policy.record?.() ?? {});
  protected readonly facts = computed(() => this.fields()
    .filter(field => this.policy.lock(field.name)?.effect !== 'hidden' && !isEmptyFieldValue(this.record()[field.name]))
    .map(field => {
      const value = this.record()[field.name];
      const long = isLongText(field) && (String(value).length > LONG || String(value).includes('\n'));
      return { field, value, wide: long || WIDE.has(fieldShape(field).type ?? '') };
    }));
  protected readonly inside = computed(() => this.format.list(this.facts().map(({ field }) => field.display_name || field.name)));
  protected readonly changeable = computed(() => this.policy.reading?.() ? this.facts().find(({ field }) => !field.is_read_only)?.field.name : undefined);
}
