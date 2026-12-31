import { ChangeDetectionStrategy, Component, ElementRef, booleanAttribute, computed, forwardRef, inject, input, model, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALIDATORS, NG_VALUE_ACCESSOR, ValidationErrors, Validator } from '@angular/forms';
import { LocalFormat, PRICE_DECIMALS } from '@attome/base';

const ARABIC = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹';

/**
 * The number somebody typed or pasted: "25,000.50", "٢٥٬٠٠٠٫٥" or
 * "SAR 25 000". Null for nothing, undefined when it is not a number.
 */
export function parseAmount(text: string): number | null | undefined {
  const plain = text
    .replace(/[٠-٩]/g, d => String(ARABIC.indexOf(d)))
    .replace(/[۰-۹]/g, d => String(PERSIAN.indexOf(d)))
    .replace(/٫/g, '.')
    .replace(/[\s\u00a0\u202f\u200e\u200f,٬_]|[A-Za-z]{3}(?=\s)|(?<=\s)[A-Za-z]{3}/g, '')
    .replace(/[−–]/g, '-');
  if (!plain) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(plain)) return undefined;
  return Number(plain);
}

/**
 * An amount to type. At rest it is written the way people read it, grouped and
 * with its decimals ("25,000.00"); while somebody types, it is the plain
 * number. What is not a number stays in the field, marked as wrong, and a form
 * is not saved with it.
 */
@Component({
  selector: 'base-amount',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AmountComponent), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => AmountComponent), multi: true },
  ],
  template: `
    <input #field type="text" inputmode="decimal" autocomplete="off" dir="ltr" class="amount"
           [id]="inputId()" [value]="shown()" [disabled]="isDisabled()" [attr.placeholder]="placeholder() || null"
           [attr.aria-label]="label() || null" [attr.aria-required]="required() || null"
           [attr.aria-invalid]="invalid() || wrong() || null" [attr.data-testid]="testId() || null"
           (focus)="start()" (input)="typed($any($event.target).value)" (blur)="leave()" />
  `,
  styles: ':host { display: block; min-inline-size: 0; } input { inline-size: 100%; }',
})
export class AmountComponent implements ControlValueAccessor, Validator {
  private readonly format = inject(LocalFormat);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  readonly value = model<number | null>(null);
  /** How many decimals the amount has; a currency's own (3 for the Kuwaiti dinar). */
  readonly decimals = input(2);
  readonly inputId = input('');
  /** The field's name when no `<label for>` names it. */
  readonly label = input('');
  readonly placeholder = input('');
  readonly required = input(false, { transform: booleanAttribute });
  readonly invalid = input(false);
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly testId = input('');

  private readonly locked = signal(false);
  protected readonly isDisabled = computed(() => this.disabled() || this.locked());
  /** What is in the field while somebody types; null at rest. */
  private readonly text = signal<string | null>(null);
  /** What stands in the field is no number; `value` is still the last one that was. */
  readonly wrong = signal(false);
  protected readonly shown = computed(() => {
    const text = this.text();
    if (text !== null) return text;
    const digits = this.decimals();
    return this.format.number(this.value(), { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, PRICE_DECIMALS) });
  });
  private changed: (value: number | null) => void = () => undefined;
  private touched: () => void = () => undefined;

  protected start(): void {
    if (this.text() !== null) return;
    const plain = this.value() === null ? '' : String(this.value());
    this.text.set(plain);
    // Written here and not left to the next drawing, which would take the selection away again.
    const field = this.field().nativeElement;
    field.value = plain;
    field.select();
  }

  protected typed(text: string): void {
    this.text.set(text);
    const amount = parseAmount(text);
    const was = this.wrong();
    this.wrong.set(amount === undefined);
    if (amount === this.value() && !was) return;
    if (amount !== undefined) this.value.set(amount);
    // A form hears of a wrong one too: it has something to say then, and is not saved.
    this.changed(this.value());
  }

  protected leave(): void {
    this.touched();
    if (!this.wrong()) this.text.set(null);
  }

  writeValue(value: number | string | null | undefined): void {
    const amount = typeof value === 'number' ? value : parseAmount(value ?? '') ?? null;
    this.value.set(amount);
    this.text.set(null);
    this.wrong.set(false);
  }
  validate(): ValidationErrors | null { return this.wrong() ? { number: true } : null; }
  registerOnChange(changed: (value: number | null) => void): void { this.changed = changed; }
  registerOnTouched(touched: () => void): void { this.touched = touched; }
  setDisabledState(locked: boolean): void { this.locked.set(locked); }
}
