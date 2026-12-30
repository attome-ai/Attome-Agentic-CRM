import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, model, output } from '@angular/core';
import { LangService, type LocalFormat, TranslatePipe } from '@attome/base';
import { choiceText, dayOf } from '@attome/xrm';
import { isLongText } from '@attome/xrm/core/entity/data';

import { inWords } from './portal-page-data';
import type { PortalField } from './portal-site.service';

/** What stands in a field of a form: its text, or the choices ticked in it. */
export type Entered = string | readonly string[];

const NUMBERS: ReadonlySet<string> = new Set(['number', 'decimal', 'currency', 'integer']);

/** Whether nothing was entered. Pure. */
export function isBlank(entered: Entered | undefined): boolean {
  return !entered || (typeof entered === 'string' ? !entered.trim() : !entered.length);
}

/** A form value as the record API takes it: numbers as numbers, empty as absent. Pure. */
export function valueFor(field: PortalField, entered: Entered, clock: Pick<LocalFormat, 'fromInput'>): unknown {
  if (isBlank(entered)) return undefined;
  if (typeof entered !== 'string') return [...entered];
  const text = entered.trim();
  if (NUMBERS.has(field.field_type)) {
    const n = Number(text);
    return Number.isFinite(n) ? n : text;
  }
  if (field.field_type === 'bool' || field.field_type === 'boolean') return text === 'true';
  if (field.field_type === 'date_time') return clock.fromInput(text) ?? text;
  return text;
}

/** What a stored value stands as in its field. Pure. */
export function enteredOf(field: PortalField, value: unknown, clock: Pick<LocalFormat, 'toInput'>): Entered {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(String);
  if (field.field_type === 'date') return dayOf(value) ?? String(value);
  if (field.field_type === 'date_time') return clock.toInput(String(value)) || String(value);
  return String(value);
}

/** One field of a portal's form: called as the portal calls it, with the control its kind needs. */
@Component({
  selector: 'xrm-portal-field',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslatePipe],
  host: { '[class.whole]': "kind() === 'long' || kind() === 'several'" },
  template: `
    @switch (kind()) {
      @case ('switch') {
        <label class="checkbox-row">
          <input type="checkbox" role="switch" [id]="inputId()" [checked]="value() === 'true'" (change)="value.set($any($event.target).checked ? 'true' : 'false')" />
          {{ name() }}
        </label>
      }
      @case ('several') {
        <fieldset class="bare field-stack">
          <legend>{{ name() }}</legend>
          <ng-container [ngTemplateOutlet]="missing" />
          @for (choice of choices(); track choice.value) {
            <label class="checkbox-row"><input type="checkbox" [checked]="value().includes(choice.value)" (change)="turn(choice.value)" />{{ choice.label }}</label>
          }
        </fieldset>
      }
      @default {
        <div class="field">
          <label [for]="inputId()">{{ name() }}</label>
          @switch (kind()) {
            @case ('choice') {
              <select [id]="inputId()" [required]="field().required" (change)="value.set($any($event.target).value)">
                <option value="" [selected]="!value()">{{ 'portalSite.choose' | translate }}</option>
                @for (choice of choices(); track choice.value) { <option [value]="choice.value" [selected]="value() === choice.value">{{ choice.label }}</option> }
              </select>
              <ng-container [ngTemplateOutlet]="missing" />
            }
            @case ('long') {
              <textarea [id]="inputId()" rows="4" dir="auto" [required]="field().required" [attr.maxlength]="field().max_length ?? null"
                        [value]="value()" (input)="value.set($any($event.target).value)"></textarea>
            }
            @default {
              <input [id]="inputId()" [type]="type()" [attr.step]="type() === 'number' ? 'any' : null" [dir]="type() === 'text' ? 'auto' : 'ltr'"
                     [required]="field().required" [attr.maxlength]="type() === 'text' ? field().max_length ?? null : null"
                     [value]="value()" (input)="value.set($any($event.target).value)" />
            }
          }
        </div>
      }
    }
    <ng-template #missing>
      @if (failed()) {
        <p class="field-error" role="alert" data-testid="choices-failed">{{ 'ui.choicesFailed' | translate }}
          <button type="button" class="btn-link" (click)="retry.emit()">{{ 'ui.tryAgain' | translate }}</button></p>
      }
    </ng-template>
  `,
  styles: `
    :host { display: block; }
    :host(.whole) { grid-column: 1 / -1; }
  `,
})
export class PortalFieldComponent {
  private readonly lang = inject(LangService);

  readonly field = input.required<PortalField>();
  readonly inputId = input.required<string>();
  /** The records a link may name. */
  readonly records = input<readonly { id: string; name: string }[]>([]);
  /** Those records could not be read: the field says so and offers to try again. */
  readonly failed = input(false);
  readonly retry = output<void>();
  readonly value = model<Entered>('');

  protected readonly name = computed(() => this.field().label || inWords(this.field().name));
  protected readonly kind = computed(() => {
    const field = this.field();
    if (field.field_type === 'bool' || field.field_type === 'boolean') return 'switch';
    if (field.lookup_entity || field.options?.choices?.length) return field.options?.multi ? 'several' : 'choice';
    return isLongText({ name: field.name, field_type: field.field_type as 'text', options: null, max_length: field.max_length }) ? 'long' : 'line';
  });
  protected readonly type = computed(() => {
    const kind = this.field().field_type;
    return NUMBERS.has(kind) ? 'number' : kind === 'date' ? 'date' : kind === 'date_time' ? 'datetime-local' : kind === 'time' ? 'time' : 'text';
  });
  protected readonly choices = computed(() => {
    const { lookup_entity, options } = this.field();
    return lookup_entity
      ? this.records().map(({ id, name }) => ({ value: id, label: name }))
      : (options?.choices ?? []).map(value => ({ value, label: choiceText(value, options?.option_labels, this.lang.current()) }));
  });

  protected turn(choice: string): void {
    const ticked = this.value();
    const before = typeof ticked === 'string' ? [] : ticked;
    this.value.set(before.includes(choice) ? before.filter(each => each !== choice) : [...before, choice]);
  }
}
