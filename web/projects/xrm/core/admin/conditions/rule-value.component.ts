import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { choiceText } from '@attome/xrm';
import type { ConditionFieldKind } from '@attome/xrm/core/admin/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

/** A field as a condition or a rule offers it. */
export interface RuleField {
  readonly name: string;
  readonly label: string;
  /** How its values are compared; null for a field no condition can read. */
  readonly kind: ConditionFieldKind | null;
  readonly choices: readonly string[];
  readonly choiceLabels?: Readonly<Record<string, string>> | null;
  /** The record type a link leads to. */
  readonly target?: string | null;
  /** It is worked out, so nothing can set it. */
  readonly formula?: boolean;
}

/**
 * What an input holds as the value of a field; undefined for nothing. A
 * number that is none stays as it was typed, for the server to name. Pure.
 */
export function scalarFromInput(kind: ConditionFieldKind | null | undefined, raw: string): unknown {
  const text = raw.trim();
  if (!text) return undefined;
  if (kind === 'number') return Number.isFinite(Number(text)) ? Number(text) : text;
  if (kind === 'bool') return text === 'true' ? true : text === 'false' ? false : text;
  return text;
}

/** A value (or, with `many`, values) for a field, entered the way that field is: by choice, by a record's name, as a day, a number or a text. */
@Component({
  selector: 'xrm-rule-value',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordNameComponent, RecordPickerComponent, TranslatePipe],
  template: `
    @if (many()) {
      @if (options().length) {
        <span class="checks" role="group" [attr.aria-label]="label()">
          @for (one of options(); track one.value) {
            <label class="checkbox-row"><input type="checkbox" [value]="one.value" [checked]="list().includes(one.value)" (change)="toggle(one.value)" />{{ one.label }}</label>
          }
        </span>
      } @else if (field()?.target; as entity) {
        @if (list().length) {
          <ul class="chip-list">
            @for (id of list(); track id) {
              <li class="chip"><xrm-record-name [entity]="entity" [id]="id" />
                <button type="button" class="chip-remove" [attr.aria-label]="'conditions.takeOut' | translate" (click)="toggle(id)"><i class="las la-times" aria-hidden="true"></i></button>
              </li>
            }
          </ul>
        }
        <!-- A new box after each record, so that the next one can be found. -->
        @for (round of [list().length]; track round) {
          <xrm-record-picker [entity]="entity" [label]="label()" (chosen)="$event && toggle($event.value)" />
        }
      } @else {
        <textarea rows="3" dir="auto" [attr.aria-label]="label()" [placeholder]="'conditions.lines' | translate" [value]="list().join('\n')"
                  (change)="lines($any($event.target).value)"></textarea>
      }
    } @else if (options().length) {
      <select [attr.aria-label]="label()" (change)="put($any($event.target).value)">
        <option value="" [selected]="!text()">{{ 'conditions.choose' | translate }}</option>
        @for (one of options(); track one.value) { <option [value]="one.value" [selected]="one.value === text()">{{ one.label }}</option> }
      </select>
    } @else if (field()?.target; as entity) {
      <xrm-record-picker [entity]="entity" [label]="label()" [value]="text() || null" (valueChange)="changed.emit($event ?? undefined)" />
    } @else {
      <input [type]="type()" step="any" dir="auto" [attr.aria-label]="label()" [value]="text()" (change)="put($any($event.target).value)" />
    }
  `,
  styles: `
    :host { display: grid; gap: .5rem; min-inline-size: 0; }
    .checks { display: flex; flex-wrap: wrap; gap: .25rem 1rem; padding-block: .375rem; }
  `,
})
export class RuleValueComponent {
  private readonly lang = inject(LangService);

  readonly field = input<RuleField>();
  readonly value = input<unknown>();
  /** Several values instead of one. */
  readonly many = input(false, { transform: booleanAttribute });
  readonly label = input.required<string>();
  /** The new value, undefined when nothing is left of it. */
  readonly changed = output<unknown>();

  protected readonly options = computed(() => {
    const field = this.field();
    if (field?.kind === 'bool') return ['true', 'false'].map(value => ({ value, label: this.lang.translate(value === 'true' ? 'ui.yes' : 'ui.no') }));
    return (field?.choices ?? []).map(value => ({ value, label: choiceText(value, field?.choiceLabels, this.lang.current()) }));
  });
  protected readonly text = computed(() => {
    const value = this.value();
    return value === null || value === undefined ? '' : String(value);
  });
  protected readonly list = computed(() => {
    const value = this.value();
    return Array.isArray(value) ? value.map(String) : [];
  });
  protected readonly type = computed(() => {
    const kind = this.field()?.kind;
    return kind === 'number' || kind === 'date' ? kind : 'text';
  });

  protected put(raw: string): void { this.changed.emit(scalarFromInput(this.field()?.kind, raw)); }

  protected toggle(value: string): void {
    const held = this.list();
    this.putMany(held.includes(value) ? held.filter(one => one !== value) : [...held, value]);
  }

  protected lines(raw: string): void { this.putMany(raw.split('\n').map(line => line.trim()).filter(Boolean)); }

  private putMany(values: readonly string[]): void {
    this.changed.emit(values.length ? values.map(value => scalarFromInput(this.field()?.kind, value)) : undefined);
  }
}
