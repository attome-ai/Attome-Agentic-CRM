import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LangService, TranslatePipe, newId } from '@attome/base';
import { choiceText } from '@attome/xrm';
import { targetOf } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { choicesOf } from '@attome/xrm/core/entity/shared';
import type { DashboardParameter } from '@attome/xrm/dashboard/data';
import { nameIn } from '../words/dashboard-words';
import { TypeWords } from '../words/type-words';
import { Days, NarrowedField, daysOf, daysText } from './filter-values';

/**
 * One filter of a dashboard. What it offers follows the field it narrows: the
 * field's own choices, a record to find by name, or yes and no; days and
 * numbers have their own kinds of field, and only what is left is typed.
 */
@Component({
  selector: 'xrm-dashboard-filter',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordPickerComponent, TranslatePipe],
  template: `
    @if (parameter().parameter_type === 'date_range') {
      <span class="inline-field" role="group" [attr.aria-label]="name()">
        <span>{{ name() }}</span>
        <input type="date" data-edge="from" [attr.aria-label]="'dashboard.viewer.from' | translate: { name: name() }" [value]="days().from"
               (change)="setDay('from', $any($event.target).value)" />
        <span aria-hidden="true">–</span>
        <input type="date" data-edge="to" [attr.aria-label]="'dashboard.viewer.to' | translate: { name: name() }" [value]="days().to"
               (change)="setDay('to', $any($event.target).value)" />
      </span>
    } @else if (record(); as entity) {
      <span class="inline-field">
        <label [attr.for]="fieldId">{{ name() }}</label>
        <xrm-record-picker [entity]="entity" [inputId]="fieldId" [placeholder]="'dashboard.viewer.filterAllPlaceholder' | translate"
                           [value]="value() || null" (valueChange)="changed.emit($event ?? '')" />
      </span>
    } @else if (choices(); as options) {
      <label class="inline-field"><span>{{ name() }}</span>
        <select (change)="changed.emit($any($event.target).value)">
          <option value="" [selected]="!value()">{{ 'dashboard.viewer.filterAllPlaceholder' | translate }}</option>
          @for (one of options; track one.value) { <option [value]="one.value" [selected]="one.value === value()">{{ one.label }}</option> }
        </select>
      </label>
    } @else {
      <label class="inline-field"><span>{{ name() }}</span>
        <input [type]="parameter().parameter_type === 'number' ? 'number' : 'text'" step="any" [value]="value()"
               [placeholder]="'dashboard.viewer.filterAllPlaceholder' | translate" (change)="changed.emit($any($event.target).value)" />
      </label>
    }
  `,
  styles: `
    :host { min-inline-size: 0; max-inline-size: 100%; }
    .inline-field { flex-wrap: wrap; max-inline-size: 100%; }
    input, select { inline-size: auto; max-inline-size: 14rem; }
    input:is([type='text'], [type='number']) { inline-size: 9rem; }
    xrm-record-picker { inline-size: 14rem; }
  `,
})
export class DashboardFilterComponent {
  private readonly lang = inject(LangService);

  readonly parameter = input.required<DashboardParameter>();
  readonly value = input('');
  /** The field it narrows, as far as the page's widgets say. */
  readonly narrows = input<NarrowedField | null>(null);
  readonly changed = output<string>();

  protected readonly fieldId = `filter-${newId()}`;
  private readonly type = new TypeWords(() => (this.parameter().parameter_type === 'date_range' ? null : this.narrows()?.entity));
  private readonly field = computed(() => this.type.fields().get(this.narrows()?.field ?? ''));

  /** Its own name; one that was written like a code reads as words. */
  readonly name = computed(() => {
    const name = nameIn(this.parameter(), this.lang.current());
    return choiceText(name, null, 'en');
  });
  protected readonly days = computed(() => daysOf(this.value()));
  /** The kind of record it asks for. */
  protected readonly record = computed(() => {
    const field = this.field();
    return this.parameter().lookup_entity || (field?.field_type === 'lookup' ? targetOf(field) : null);
  });
  /** What it offers to choose from; null when it has to be typed. */
  protected readonly choices = computed(() => {
    const field = this.field();
    if (!field || this.parameter().parameter_type === 'number') return null;
    const offered = field.field_type === 'bool'
      ? ['true', 'false'].map(value => ({ value, label: this.lang.translate(value === 'true' ? 'ui.yes' : 'ui.no') }))
      : choicesOf(field, this.lang.current());
    if (!offered.length) return null;
    // An address or a default may name a choice that is no longer there.
    const held = this.value();
    return !held || offered.some(one => one.value === held) ? offered : [...offered, { value: held, label: choiceText(held, null, 'en') }];
  });

  protected setDay(edge: keyof Days, day: string): void { this.changed.emit(daysText({ ...this.days(), [edge]: day }, edge)); }
}
