import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { DialogService } from './dialog.service';
import { LangService, trapFocus, ModalHandle, pushModal } from '@attome/base';

/**
 * NGB-3.2 — the dialog host is the a11y reference for every modal in the app
 * (the frontend skill points authors here). Each dialog is named and described
 * (`aria-labelledby`/`aria-describedby`), an error is an `alertdialog`, the
 * decorative Line Awesome glyphs are `aria-hidden`, the prompt input has a real
 * label and ties its validation to the input, Tab is trapped inside the card,
 * focus returns to the trigger on close, and the animations respect
 * `prefers-reduced-motion`.
 *
 * NGB-3.3 — every default string is a catalog key (`dialog.*`), not English
 * prose baked into the template.
 *
 * NGB-4.3 — Escape is a `host` binding (D-308), and the handler defers to the
 * step-up prompt when that is the top-most modal (see a11y/modal-stack.ts).
 */
@Component({
  selector: 'base-dialog-host',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  host: { '(document:keydown.escape)': 'onEscape()' },
  template: `
    @if (state(); as current) {
      <div
        class="attome-dialog-backdrop"
        (click)="onBackdropClick($event)"
        role="presentation"
      >
        <!-- This click only stops propagation so a click inside the dialog
             card doesn't reach the backdrop's dismiss handler above; it isn't
             itself an interactive control. -->
        <!-- The card's click only stops propagation to the backdrop; it is not
             an interaction, and the role is bound (dialog / alertdialog) so the
             linter cannot see that statically. -->
        <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
        <div
          #card
          class="attome-dialog-card"
          [attr.role]="current.kind === 'error' ? 'alertdialog' : 'dialog'"
          aria-modal="true"
          [attr.aria-labelledby]="TITLE_ID"
          [attr.aria-describedby]="MESSAGE_ID"
          (click)="$event.stopPropagation()"
        >
          <!-- ── Confirmation Dialog ── -->
          @if (current.kind === 'confirm') {
            <div class="attome-dialog-header">
              <div class="attome-dialog-icon-wrapper" [class.danger]="current.options.variant === 'danger'">
                <i [class]="getConfirmIcon(current.options.variant, current.options.icon)" aria-hidden="true"></i>
              </div>
              <div class="attome-dialog-header-text">
                <h3 [id]="TITLE_ID" class="attome-dialog-title">{{ current.options.title || lang.translate('dialog.confirmTitle') }}</h3>
                <p [id]="MESSAGE_ID" class="attome-dialog-message">{{ current.options.message }}</p>
              </div>
            </div>
            <div class="attome-dialog-actions">
              <button
                type="button"
                class="btn"
                (click)="onCancel()"
              >
                {{ current.options.cancelText || lang.translate('dialog.cancel') }}
              </button>
              <button
                type="button"
                #confirmBtn
                class="btn"
                [class.btn-danger-fill]="current.options.variant === 'danger'"
                [class.btn-primary]="current.options.variant !== 'danger'"
                (click)="onConfirm()"
              >
                {{ current.options.confirmText || lang.translate('dialog.confirm') }}
              </button>
            </div>
          }

          <!-- ── Prompt / Rename Dialog ── -->
          @if (current.kind === 'prompt') {
            <div class="attome-dialog-header">
              <div class="attome-dialog-icon-wrapper primary">
                <i class="las la-edit" aria-hidden="true"></i>
              </div>
              <div class="attome-dialog-header-text">
                <h3 [id]="TITLE_ID" class="attome-dialog-title">{{ current.options.title }}</h3>
                @if (current.options.message) {
                  <p [id]="MESSAGE_ID" class="attome-dialog-message">{{ current.options.message }}</p>
                }
              </div>
            </div>
            <form (submit)="$event.preventDefault(); onSubmitPrompt()">
              <div class="attome-dialog-input-group">
                <label class="visually-hidden" [attr.for]="INPUT_ID">
                  {{ current.options.label || current.options.title }}
                </label>
                <input
                  #promptInput
                  [id]="INPUT_ID"
                  type="text"
                  class="attome-dialog-input"
                  [value]="promptValue()"
                  [placeholder]="current.options.placeholder || ''"
                  [attr.aria-invalid]="promptValidationMessage() ? 'true' : null"
                  [attr.aria-describedby]="promptValidationMessage() ? ERROR_ID : null"
                  (input)="onInputChange($event)"
                  autocomplete="off"
                  spellcheck="false"
                />
                @if (promptValidationMessage(); as valErr) {
                  <span [id]="ERROR_ID" class="attome-dialog-input-error" role="alert">{{ valErr }}</span>
                }
              </div>
              <div class="attome-dialog-actions">
                <button
                  type="button"
                  class="btn"
                  (click)="onCancel()"
                >
                  {{ current.options.cancelText || lang.translate('dialog.cancel') }}
                </button>
                <button
                  type="submit"
                  class="btn-primary"
                  [disabled]="!isPromptSubmittable()"
                >
                  {{ current.options.confirmText || lang.translate('dialog.save') }}
                </button>
              </div>
            </form>
          }

          <!-- ── Error Dialog ── -->
          @if (current.kind === 'error') {
            <div class="attome-dialog-header">
              <div class="attome-dialog-icon-wrapper danger">
                <i class="las la-exclamation-circle" aria-hidden="true"></i>
              </div>
              <div class="attome-dialog-header-text">
                <h3 [id]="TITLE_ID" class="attome-dialog-title">{{ current.options.title || lang.translate('dialog.errorTitle') }}</h3>
                <p [id]="MESSAGE_ID" class="attome-dialog-message">{{ current.options.message }}</p>
              </div>
            </div>
            @if (current.options.details) {
              <div class="attome-dialog-details">
                <pre>{{ current.options.details }}</pre>
              </div>
            }
            <div class="attome-dialog-actions">
              <button
                type="button"
                #errorCloseBtn
                class="btn"
                (click)="onErrorClose()"
              >
                {{ current.options.buttonText || lang.translate('dialog.close') }}
              </button>
            </div>
          }
        </div>
      </div>
    }
  `,
  styles: [`
    .attome-dialog-backdrop {
      position: fixed;
      inset: 0;
      z-index: 10050;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      background: var(--color-overlay);
      animation: dialogFadeIn .15s ease-out;
    }
    @keyframes dialogFadeIn { from { opacity: 0; } }

    .attome-dialog-card {
      inline-size: 100%;
      max-inline-size: 28rem;
      padding: 1.25rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-card);
      background: var(--color-bg-alt);
      color: var(--color-text-primary);
      box-shadow: var(--shadow-pop);
    }
    /* NGB-3.2: the fade is decoration; honour the viewer's motion preference. */
    @media (prefers-reduced-motion: reduce) {
      .attome-dialog-backdrop { animation: none; }
    }

    .attome-dialog-header { display: flex; align-items: flex-start; gap: .875rem; margin-block-end: 1.25rem; }
    .attome-dialog-icon-wrapper {
      display: grid;
      flex: none;
      place-items: center;
      inline-size: 2.5rem;
      block-size: 2.5rem;
      border-radius: 50%;
      background: var(--color-accent-soft);
      color: var(--color-accent-hover);
      font-size: 1.25rem;
    }
    .attome-dialog-icon-wrapper.danger { background: var(--color-danger-soft); color: var(--color-danger); }
    .attome-dialog-header-text { flex: 1; min-inline-size: 0; }
    .attome-dialog-title { font-size: var(--text-section); line-height: 1.5rem; font-weight: 600; }
    .attome-dialog-message { margin-block-start: .25rem; color: var(--color-text-secondary); overflow-wrap: anywhere; }
    .attome-dialog-input-group { display: grid; gap: .375rem; margin-block-end: 1.25rem; }
    .attome-dialog-input { inline-size: 100%; }
    .attome-dialog-input-error { color: var(--color-danger); font-size: var(--text-label); }
    .attome-dialog-details {
      max-block-size: 10rem;
      margin-block-end: 1.25rem;
      padding: .625rem .75rem;
      overflow: auto;
      border-radius: var(--radius);
      background: var(--color-surface-muted);
      font-size: var(--text-note);
    }
    .attome-dialog-details pre { white-space: pre-wrap; overflow-wrap: anywhere; }
    .attome-dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; }
  `],
})
export class DialogHostComponent {
  private readonly dialogService = inject(DialogService);
  readonly lang = inject(LangService);

  /** Stable ids: exactly one dialog is open at a time. */
  readonly TITLE_ID   = 'attome-dialog-title';
  readonly MESSAGE_ID = 'attome-dialog-message';
  readonly INPUT_ID   = 'attome-dialog-prompt-input';
  readonly ERROR_ID   = 'attome-dialog-prompt-error';

  readonly state = this.dialogService.state;
  readonly cardRef           = viewChild<ElementRef<HTMLElement>>('card');
  readonly promptInputRef    = viewChild<ElementRef<HTMLInputElement>>('promptInput');
  readonly confirmBtnRef     = viewChild<ElementRef<HTMLButtonElement>>('confirmBtn');
  readonly errorCloseBtnRef  = viewChild<ElementRef<HTMLButtonElement>>('errorCloseBtn');

  /** NGB-4.3 fixes the reactivity; the signal keeps the template honest now. */
  readonly promptValue = signal('');
  readonly promptValidationMessage = signal<string | null>(null);

  private releaseTrap: (() => void) | null = null;
  private modalHandle: ModalHandle | null = null;


  constructor() {
    effect(onCleanup => {
      const s = this.state();
      if (!s) return;

      if (s.kind === 'prompt') {
        this.promptValue.set(s.options.value ?? '');
        this.promptValidationMessage.set(null);
      }

      // NGB-4.3 — register this dialog as the top-most modal so Escape is
      // answered once, by the surface the user is actually looking at.
      this.modalHandle ??= pushModal();

      // The view is not laid out until after this effect's tick, so focus and
      // the trap are installed on the next macrotask (as before NGB-3.2).
      const timer = setTimeout(() => {
        const card = this.cardRef()?.nativeElement;
        if (card) {
          this.releaseTrap?.();
          this.releaseTrap = trapFocus(card);
        }

        if (s.kind === 'prompt') {
          const inputEl = this.promptInputRef()?.nativeElement;
          if (inputEl) {
            inputEl.focus();
            if (s.options.selectStem) {
              const val = inputEl.value;
              const lastDot = val.lastIndexOf('.');
              // Only select stem if dot is not the first char and dot exists
              if (lastDot > 0) {
                inputEl.setSelectionRange(0, lastDot);
              } else {
                inputEl.select();
              }
            } else {
              inputEl.select();
            }
          }
        } else if (s.kind === 'confirm') {
          this.confirmBtnRef()?.nativeElement?.focus();
        } else if (s.kind === 'error') {
          this.errorCloseBtnRef()?.nativeElement?.focus();
        }
      }, 30);

      onCleanup(() => {
        clearTimeout(timer);
        this.releaseTrap?.();
        this.releaseTrap = null;
        this.modalHandle?.release();
        this.modalHandle = null;
      });
    });
  }

  getConfirmIcon(variant?: string, customIcon?: string): string {
    if (customIcon) return customIcon;
    if (variant === 'danger') return 'las la-trash-alt';
    if (variant === 'warning') return 'las la-exclamation-triangle';
    return 'las la-question-circle';
  }

  /** NGB-4.3 — only the top-most modal answers Escape. */
  onEscape(): void {
    if (!this.state()) return;
    if (this.modalHandle && !this.modalHandle.isTop()) return;
    this.dialogService.close();
  }

  onBackdropClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('attome-dialog-backdrop')) {
      this.dialogService.close();
    }
  }

  onConfirm(): void {
    const s = this.state();
    if (s && s.kind === 'confirm') {
      s.resolve(true);
    }
  }

  onCancel(): void {
    this.dialogService.close();
  }

  onErrorClose(): void {
    const s = this.state();
    if (s && s.kind === 'error') {
      s.resolve();
    }
  }

  onInputChange(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.promptValue.set(target.value);
    this.validatePrompt();
  }

  validatePrompt(): void {
    const s = this.state();
    if (!s || s.kind !== 'prompt') return;
    const val = this.promptValue().trim();
    if (!val) {
      // NGB-3.3 — was the hardcoded literal 'Value cannot be empty.'
      this.promptValidationMessage.set(this.lang.translate('dialog.emptyValue'));
      return;
    }
    if (s.options.validator) {
      const err = s.options.validator(val);
      this.promptValidationMessage.set(err);
      return;
    }
    this.promptValidationMessage.set(null);
  }

  isPromptSubmittable(): boolean {
    const s = this.state();
    if (!s || s.kind !== 'prompt') return false;
    const val = this.promptValue().trim();
    if (!val) return false;
    if (this.promptValidationMessage()) return false;
    return true;
  }

  onSubmitPrompt(): void {
    const s = this.state();
    if (!s || s.kind !== 'prompt') return;
    this.validatePrompt();
    if (!this.isPromptSubmittable()) return;
    s.resolve(this.promptValue().trim());
  }
}
