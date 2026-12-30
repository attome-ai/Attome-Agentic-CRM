import {
  ChangeDetectionStrategy, Component, DestroyRef, Directive, ElementRef, booleanAttribute, computed, forwardRef, inject, input,
  model, output, signal, viewChild,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { LangService } from '@attome/base';
import { hidePopover, placeBeside, showPopover } from './top-layer';

/** One thing to choose. */
export interface ComboOption {
  value: string;
  label: string;
  /** A second, quieter line: an address, a kind. */
  note?: string | null;
}

let nextId = 0;

/** The most choices drawn at once; typing brings out the others. */
const DRAWN = 100;

/** A chosen value that also works in a form (`formControl`, `ngModel`). */
@Directive()
export abstract class ChoosesValue implements ControlValueAccessor {
  readonly value = model<string | null>(null);
  private readonly locked = signal(false);
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly isDisabled = computed(() => this.disabled() || this.locked());
  private changed: (value: string | null) => void = () => undefined;
  protected touched: () => void = () => undefined;

  /** Takes a value a person chose. */
  protected take(value: string | null): void {
    if (value === this.value()) return;
    this.value.set(value);
    this.changed(value);
  }

  writeValue(value: string | null | undefined): void { this.value.set(value || null); }
  registerOnChange(changed: (value: string | null) => void): void { this.changed = changed; }
  registerOnTouched(touched: () => void): void { this.touched = touched; }
  setDisabledState(locked: boolean): void { this.locked.set(locked); }
}

/** The form registration of a component that extends {@link ChoosesValue}. */
export function choosesValue(type: () => unknown) {
  return { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(type as () => never), multi: true };
}

/**
 * Find and choose: a field that opens a list and narrows it while a person
 * types. The choices are given whole, or (`remote`) fetched by whoever listens
 * to `searched`. `text` is the chosen value's words when it is not among the
 * choices. With `free`, what was typed counts as a value of its own, unless it
 * is what one of the choices is called.
 */
@Component({
  selector: 'base-combo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [choosesValue(() => ComboComponent)],
  host: { class: 'combo' },
  template: `
    <input #field type="text" role="combobox" autocomplete="off" spellcheck="false" dir="auto" aria-autocomplete="list"
           [id]="inputId() || listId + '-field'" [value]="shown()" [placeholder]="placeholder()" [disabled]="isDisabled()"
           [attr.aria-label]="label() || null" [attr.aria-expanded]="isOpen()" [attr.aria-controls]="listId"
           [attr.aria-activedescendant]="isOpen() && found()[at()] ? listId + '-' + at() : null" [attr.aria-required]="required() || null"
           [attr.aria-invalid]="invalid() || null" [attr.data-testid]="testId() || null"
           (click)="open()" (input)="onTyped($any($event.target).value)" (keydown)="onKeydown($event)" (blur)="leave()" />
    @if (value() && !required() && !isDisabled()) {
      <button type="button" class="combo-clear" tabindex="-1" [attr.aria-label]="lang.translate('ui.clearChoice')" (click)="clear()">
        <i class="las la-times" aria-hidden="true"></i>
      </button>
    } @else { <i class="las la-angle-down combo-caret" aria-hidden="true"></i> }
    <div #panel class="menu combo-list" role="listbox" popover="manual" [id]="listId" [attr.aria-label]="label() || placeholder() || lang.translate('ui.search')">
      @if (isOpen()) {
        @for (option of drawn(); track option.value; let i = $index) {
          <div role="option" tabindex="-1" [id]="listId + '-' + i" [attr.aria-selected]="i === at()" [attr.data-value]="option.value"
               (mousedown)="$event.preventDefault()" (click)="choose(option)" (keydown.enter)="choose(option)">
            <span class="combo-label" dir="auto">{{ option.label }}</span>
            @if (option.note) { <span class="combo-note" dir="auto">{{ option.note }}</span> }
          </div>
        } @empty {
          <p class="combo-none">{{ loading() ? lang.translate('ui.loading') : failure() || lang.translate('ui.nothingFound') }}</p>
        }
        @if (found().length > drawn().length) { <p class="combo-none" data-more>{{ lang.translate('ui.keepTyping') }}</p> }
      }
    </div>
    @if (failure() && !loading()) {
      <p class="field-error" role="alert" data-testid="choices-failed">{{ failure() }}
        <button type="button" class="btn-link" (click)="retry.emit()">{{ lang.translate('ui.tryAgain') }}</button></p>
    }
  `,
})
export class ComboComponent extends ChoosesValue {
  readonly lang = inject(LangService);

  readonly options = input<readonly ComboOption[]>([]);
  /** The words of the chosen value, when `options` does not hold it. */
  readonly text = input<string | null | undefined>('');
  /** The choices come from a search; typing emits `searched`. */
  readonly remote = input(false, { transform: booleanAttribute });
  /** What is typed counts, also when it is not among the choices. */
  readonly free = input(false, { transform: booleanAttribute });
  readonly required = input(false, { transform: booleanAttribute });
  readonly invalid = input(false);
  /** Each choice is added to something else; the field itself is empty again. */
  readonly adds = input(false, { transform: booleanAttribute });
  readonly loading = input(false);
  /** The choices could not be fetched, and why when that is known: the field says so and offers to try again. */
  readonly failed = input<string | boolean | null>(false);
  protected readonly failure = computed(() => (this.failed() === true ? this.lang.translate('ui.choicesFailed') : this.failed() || ''));
  readonly retry = output<void>();
  readonly placeholder = input('');
  /** The field's name when no `<label for>` names it. */
  readonly label = input('');
  readonly inputId = input('');
  readonly testId = input('');
  readonly searched = output<string>();
  /** The whole choice, beside the plain `value`. */
  readonly chosen = output<ComboOption | null>();

  readonly listId = `combo-${++nextId}`;
  readonly isOpen = signal(false);
  readonly at = signal(0);
  /** What a person has typed since the list opened; null when nothing. */
  private readonly typed = signal<string | null>(null);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private readonly follow = () => { if (this.isOpen()) this.place(); };

  readonly found = computed(() => {
    const text = this.remote() ? '' : (this.typed() ?? '').trim().toLocaleLowerCase();
    return text ? this.options().filter(o => `${o.label} ${o.note ?? ''}`.toLocaleLowerCase().includes(text)) : this.options();
  });
  /** The found ones that are drawn, the chosen one always among them. */
  readonly drawn = computed(() => {
    const found = this.found();
    return found.length > DRAWN ? found.slice(0, Math.max(DRAWN, this.at() + 1)) : found;
  });
  readonly shown = computed(() => {
    const typed = this.typed();
    if (typed !== null) return typed;
    const value = this.value();
    if (!value) return '';
    return this.options().find(o => o.value === value)?.label ?? (this.text() || (this.free() ? value : ''));
  });

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.stopFollowing());
  }

  open(): void {
    if (this.isOpen() || this.isDisabled()) return;
    this.isOpen.set(true);
    this.at.set(Math.max(0, this.found().findIndex(o => o.value === this.value())));
    if (this.remote()) this.searched.emit('');
    this.field().nativeElement.select();
    showPopover(this.panel().nativeElement);
    this.place();
    window.addEventListener('resize', this.follow);
    window.addEventListener('scroll', this.follow, true);
  }

  close(): void {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.typed.set(null);
    // The browser keeps what was typed when the shown words did not change.
    this.field().nativeElement.value = this.shown();
    hidePopover(this.panel().nativeElement);
    this.stopFollowing();
  }

  onTyped(text: string): void {
    this.open();
    this.typed.set(text);
    // Where typed text counts, Enter takes a choice only when that is called so.
    const typed = text.trim().toLocaleLowerCase();
    this.at.set(this.free() ? this.found().findIndex(o => o.label.toLocaleLowerCase().includes(typed)) : 0);
    if (this.remote()) this.searched.emit(text);
  }

  choose(option: ComboOption): void {
    if (!this.adds()) this.take(option.value);
    this.chosen.emit(option);
    this.close();
  }

  clear(): void {
    this.close();
    this.take(null);
    this.chosen.emit(null);
    this.field().nativeElement.focus();
  }

  leave(): void {
    this.touched();
    const typed = this.typed()?.trim();
    if (this.free() && typed !== undefined && this.isOpen()) {
      const named = this.options().find(o => o.label.toLocaleLowerCase() === typed.toLocaleLowerCase()) ?? (this.adds() && typed ? { value: typed, label: typed } : null);
      if (named) this.choose(named);
      else if (!this.adds()) this.take(typed || null);
    }
    this.close();
  }

  onKeydown(event: KeyboardEvent): void {
    const count = this.drawn().length;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        if (!this.isOpen()) this.open();
        else if (count) this.at.update(at => (event.key === 'ArrowDown' ? at + 1 : Math.max(at, 0) - 1 + count) % count);
        this.panel().nativeElement.querySelector(`#${this.listId}-${this.at()}`)?.scrollIntoView?.({ block: 'nearest' });
        break;
      case 'Enter': {
        if (!this.isOpen()) return;
        event.preventDefault();
        const option = this.found()[this.at()];
        if (option) this.choose(option);
        else this.leave();
        break;
      }
      case 'Escape':
        if (!this.isOpen()) return;
        // The list closes; a dialog around it stays.
        event.preventDefault();
        event.stopPropagation();
        this.close();
        break;
    }
  }

  private place(): void {
    const field = this.field().nativeElement;
    const panel = this.panel().nativeElement;
    panel.style.minInlineSize = `${field.getBoundingClientRect().width}px`;
    placeBeside(field, panel, 'start');
  }

  private stopFollowing(): void {
    window.removeEventListener('resize', this.follow);
    window.removeEventListener('scroll', this.follow, true);
  }
}
