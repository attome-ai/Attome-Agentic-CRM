import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';
import { TranslatePipe } from '@attome/base';

/** What a single value can be. */
export type ValueKind = 'text' | 'number' | 'yes';
const KINDS: readonly ValueKind[] = ['text', 'number', 'yes'];

/** What a value is; null for a list or a set of values. Pure. */
export function kindOfValue(value: unknown): ValueKind | null {
  if (value === undefined || value === null || typeof value === 'string') return 'text';
  return typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'yes' : null;
}

/**
 * A value that a flow compares with or hands on, typed as what it is: 10 is
 * not the text "10". Where that is known (`as`), it is not asked for.
 */
@Component({
  selector: 'xrm-typed-value',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    @if (!this.as()) {
      <select data-part="kind" [attr.aria-label]="'flowDesigner.value.kind' | translate" (change)="become($any($event.target).value)">
        @for (one of kinds; track one) { <option [value]="one" [selected]="one === kind()">{{ 'flowDesigner.value.' + one | translate }}</option> }
        @if (!kind()) { <option value="" selected>{{ 'flowDesigner.value.several' | translate }}</option> }
      </select>
    }
    @switch (kind()) {
      @case ('yes') {
        <select data-part="value" [id]="inputId()" [attr.aria-label]="label() || null" (change)="put($any($event.target).value)">
          @if (value() === undefined) { <option value="" selected></option> }
          <option value="true" [selected]="value() === true">{{ 'ui.yes' | translate }}</option>
          <option value="false" [selected]="value() === false">{{ 'ui.no' | translate }}</option>
        </select>
      }
      @case ('number') { <input type="number" step="any" data-part="value" [id]="inputId()" [attr.aria-label]="label() || null" [value]="shown()" (input)="put($any($event.target).value)" /> }
      @case ('text') { <input type="text" dir="auto" autocomplete="off" data-part="value" [id]="inputId()" [attr.aria-label]="label() || null" [value]="shown()" (input)="put($any($event.target).value)" /> }
      @default { <code class="muted" dir="ltr">{{ shown() }}</code> }
    }
  `,
  styles: `
    :host { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; min-inline-size: 0; }
    :host > * { flex: 1 1 6rem; min-inline-size: 0; }
    [data-part='kind'] { flex-basis: 5rem; }
    code { overflow-wrap: anywhere; }
  `,
})
export class TypedValueComponent {
  readonly value = input<unknown>();
  /** What it has to be, where that is known. */
  readonly as = input<ValueKind | null>(null);
  readonly label = input('');
  readonly inputId = input('');
  /** The new value; undefined for none. */
  readonly changed = output<unknown>();

  protected readonly kinds = KINDS;
  /** What it is; chosen before anything is typed, it is only known here. */
  protected readonly kind = linkedSignal<{ value: unknown; as: ValueKind | null }, ValueKind | null>({
    source: () => ({ value: this.value(), as: this.as() }),
    computation: ({ value, as }, before) => as ?? (value === undefined && before ? before.value : kindOfValue(value)),
  });
  protected readonly shown = computed(() => {
    const value = this.value();
    return value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  });

  protected become(kind: ValueKind | ''): void {
    if (!kind || kind === this.kind()) return;
    this.kind.set(kind);
    const [value, typed] = [this.value(), this.shown()];
    this.changed.emit(kind === 'yes' ? value === true || typed === 'true' : typeof value === 'object' ? undefined : read(kind, typed));
  }

  protected put(typed: string): void { this.changed.emit(read(this.kind(), typed)); }
}

function read(kind: ValueKind | null, typed: string): unknown {
  if (typed === '') return undefined;
  if (kind === 'yes') return typed === 'true';
  if (kind !== 'number') return typed;
  return Number.isFinite(Number(typed)) ? Number(typed) : undefined;
}
