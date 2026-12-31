import { Directive, ElementRef, forwardRef, inject, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALIDATORS, NG_VALUE_ACCESSOR, ValidationErrors, Validator } from '@angular/forms';

/** A document as indented text. */
const written = (value: unknown): string => (value === null || value === undefined ? '' : JSON.stringify(value, null, 2));

/**
 * A document typed as JSON. What is not valid JSON stays in the box as it was
 * typed, and a form is not saved with it.
 */
@Directive({
  selector: 'textarea[xrmJsonBox]',
  standalone: true,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => JsonBoxDirective), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => JsonBoxDirective), multi: true },
  ],
  host: { '[value]': 'text()', '[disabled]': 'locked()', '(input)': 'typed()', '(blur)': 'leave()' },
})
export class JsonBoxDirective implements ControlValueAccessor, Validator {
  private readonly box = inject<ElementRef<HTMLTextAreaElement>>(ElementRef).nativeElement;

  protected readonly text = signal('');
  protected readonly locked = signal(false);
  /** The last document that was one. */
  private value: unknown = null;
  private wrong = false;
  private changed: (value: unknown) => void = () => undefined;
  private touched: () => void = () => undefined;

  protected typed(): void {
    const text = this.box.value;
    this.text.set(text);
    try {
      this.value = text.trim() ? JSON.parse(text) : null;
      this.wrong = false;
    } catch {
      this.wrong = true;
    }
    this.changed(this.value);
  }

  protected leave(): void {
    if (!this.wrong) this.text.set(written(this.value));
    this.touched();
  }

  writeValue(value: unknown): void {
    this.value = value;
    this.wrong = false;
    this.text.set(written(value));
  }
  validate(): ValidationErrors | null { return this.wrong ? { json: true } : null; }
  registerOnChange(changed: (value: unknown) => void): void { this.changed = changed; }
  registerOnTouched(touched: () => void): void { this.touched = touched; }
  setDisabledState(locked: boolean): void { this.locked.set(locked); }
}
