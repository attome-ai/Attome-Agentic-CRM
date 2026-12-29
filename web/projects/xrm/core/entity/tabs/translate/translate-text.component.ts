import { ChangeDetectionStrategy, Component, inject, input, linkedSignal, signal } from '@angular/core';
import { ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';

/** What `POST /api/v1/actions/text.translate/invoke` returns. */
type TranslateOutcome =
  | { status: 'completed'; result: { translation?: string } }
  | { status: 'confirmation_required' | 'approval_required' };

/**
 * A translate button under a piece of text (roadmap N20-T2): translates it
 * into the viewer's current language through `text.translate` and shows the
 * result under the original, which stays visible. Used on notes and replies.
 * Calls the action endpoint directly so `core` does not depend on `ai`; on a
 * deployment without AI the call fails and the button says so.
 */
@Component({
  selector:        'xrm-translate-text',
  standalone:      true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:         [TranslatePipe],
  template: `
    @if (translation(); as text) {
      <p class="quoted" [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'" data-test="translation">{{ text }}</p>
      <button type="button" class="btn-link" (click)="translation.set(null)">{{ 'translateText.hide' | translate }}</button>
    } @else {
      <button type="button" class="btn-link" [disabled]="busy()" (click)="translate()">
        {{ (busy() ? 'translateText.working' : 'translateText.translate') | translate }}
      </button>
    }
    @if (error()) {
      <span class="field-error" role="alert">{{ 'translateText.failed' | translate }}</span>
    }
  `,
  styles: `
    :host { display: contents; }
    p { flex-basis: 100%; margin: 0; white-space: pre-line; }
  `,
})
export class TranslateTextComponent {
  private readonly sdk = inject(SdkService);
  protected readonly lang = inject(LangService);

  /** The text to translate. */
  readonly text = input.required<string>();

  /** Gone again when the text is edited. */
  readonly translation = linkedSignal<string, string | null>({ source: this.text, computation: () => null });
  readonly busy = signal(false);
  readonly error = signal(false);

  translate(): void {
    const text = this.text().trim();
    if (!text) return;
    this.busy.set(true);
    this.error.set(false);
    this.sdk.post<TranslateOutcome>('/api/v1/actions/text.translate/invoke', { body: {
      args: { text, to: this.lang.current() },
    } }).subscribe({
      next: outcome => {
        this.busy.set(false);
        const translated = outcome.status === 'completed' ? outcome.result.translation : undefined;
        if (translated) this.translation.set(translated);
        else this.error.set(true);
      },
      error: (_: ApiError) => { this.busy.set(false); this.error.set(true); },
    });
  }
}
