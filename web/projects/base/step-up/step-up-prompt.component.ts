import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LangService, TranslatePipe, trapFocus, ModalHandle, pushModal } from '@attome/base';
import { StepUpLocalFactor, StepUpProvider, StepUpService } from './step-up.service';

/**
 * The operations `stepUp.operation.*` has a specific verb for; anything else
 * renders `stepUp.operation.default`. Exported so catalog-coverage.spec.ts
 * requires a catalog entry per value (NGB-3.5).
 */
export const KNOWN_OPERATIONS = [
  'identity_link', 'api_key_create', 'role_change', 'approval_decision', 'impersonation', 'passkey_manage', 'admin_mfa_reset', 'platform_upgrade',
] as const;

/**
 * Renders `StepUpService.prompt` (D-510 rule 9). Mount exactly once, next to
 * `<base-dialog-host />`. The credential lives only in this component and is
 * cleared as soon as it is submitted.
 *
 * NGB-4.3 — Escape is a `host` binding (D-308). The step-up prompt sits above
 * the dialog host (z-index 10060 over 10050), so it is the top-most modal
 * whenever both are open, and the LIFO stack in a11y/modal-stack.ts is what
 * makes Escape close this one only.
 */
@Component({
  selector: 'base-step-up-prompt',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  host: { '(document:keydown.escape)': 'onEscape()' },
  template: `
    @if (state(); as s) {
      <div class="attome-step-up-backdrop" role="presentation">
        <div
          #card
          class="attome-step-up-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="attome-step-up-title"
          aria-describedby="attome-step-up-intro"
          [attr.aria-busy]="s.busy"
        >
          <h3 id="attome-step-up-title" class="attome-step-up-title">{{ 'stepUp.title' | translate }}</h3>
          <p id="attome-step-up-intro" class="attome-step-up-message">{{ intro() }}</p>

          @if (s.enrollmentRequired) {
            <p class="notice" data-tone="warning" role="status">{{ 'stepUp.enrollmentRequired' | translate }}</p>
            <div class="attome-step-up-actions">
              <button #closeBtn type="button" class="btn" (click)="cancel()">
                {{ 'stepUp.close' | translate }}
              </button>
            </div>
          } @else {
            @if (s.localFactors.length > 0) {
              <form class="attome-step-up-form" (submit)="$event.preventDefault(); submit()">
                @if (s.localFactors.length > 1) {
                  <fieldset class="attome-step-up-factors" [disabled]="s.busy">
                    <legend class="field-label">{{ 'stepUp.chooseFactor' | translate }}</legend>
                    @for (f of s.localFactors; track f) {
                      <label>
                        <input
                          type="radio"
                          name="attome-step-up-factor"
                          [value]="f"
                          [checked]="factor() === f"
                          (change)="selectFactor(f)"
                        />
                        {{ 'stepUp.factor.' + f | translate }}
                      </label>
                    }
                  </fieldset>
                }

                <label for="attome-step-up-credential">
                  {{ 'stepUp.factor.' + factor() | translate }}
                </label>
                <!-- One input: a password is masked; TOTP and recovery codes are
                     one-time codes, and only TOTP is numeric. -->
                <input
                  #credentialInput
                  id="attome-step-up-credential"
                  class="attome-step-up-input"
                  autocapitalize="off"
                  spellcheck="false"
                  [type]="factor() === 'password' ? 'password' : 'text'"
                  [attr.autocomplete]="factor() === 'password' ? 'current-password' : 'one-time-code'"
                  [attr.inputmode]="factor() === 'totp' ? 'numeric' : null"
                  [value]="credential()"
                  [disabled]="s.busy"
                  (input)="onCredentialInput($event)"
                />

                @if (s.error) {
                  <p class="error-msg" role="alert">{{ s.error | translate }}</p>
                }

                <div class="attome-step-up-actions">
                  <button type="button" class="btn" (click)="cancel()">
                    {{ 'stepUp.cancel' | translate }}
                  </button>
                  <button
                    type="submit"
                    class="btn-primary"
                    [disabled]="s.busy || credential().length === 0"
                  >
                    {{ (s.busy ? 'stepUp.verifying' : 'stepUp.verify') | translate }}
                  </button>
                </div>
              </form>
            }

            @if (s.federated) {
              <div class="attome-step-up-federated">
                <p class="attome-step-up-message">{{ 'stepUp.federatedIntro' | translate }}</p>
                @if (s.providersLoading) {
                  <p class="attome-step-up-message" role="status">{{ 'stepUp.providersLoading' | translate }}</p>
                } @else if (s.providers.length === 0) {
                  <p class="attome-step-up-message">{{ 'stepUp.noProviders' | translate }}</p>
                } @else {
                  @for (p of s.providers; track p.protocol + ':' + p.key) {
                    <button
                      type="button"
                      class="btn"
                      [disabled]="s.busy"
                      (click)="startFederated(p)"
                    >
                      {{ 'stepUp.continueWith' | translate: { provider: p.displayName } }}
                    </button>
                  }
                }
                @if (s.error && s.localFactors.length === 0) {
                  <p class="error-msg" role="alert">{{ s.error | translate }}</p>
                }
              </div>
              @if (s.passkey) {
                <div class="attome-step-up-passkey">
                  <button
                    type="button"
                    class="btn"
                    data-testid="step-up-passkey"
                    [disabled]="s.busy"
                    (click)="usePasskey()"
                  >
                    {{ 'stepUp.usePasskey' | translate }}
                  </button>
                  @if (s.error && s.localFactors.length === 0 && !s.federated) {
                    <p class="error-msg" role="alert">{{ s.error | translate }}</p>
                  }
                </div>
              }
              @if (s.localFactors.length === 0) {
                <div class="attome-step-up-actions">
                  <button type="button" class="btn" (click)="cancel()">
                    {{ 'stepUp.cancel' | translate }}
                  </button>
                </div>
              }
            }
          }
        </div>
      </div>
    }
  `,
  styles: [`
    .attome-step-up-backdrop {
      position: fixed;
      inset: 0;
      z-index: 10060;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      background: var(--color-overlay);
    }
    .attome-step-up-card {
      display: grid;
      gap: .75rem;
      inline-size: 100%;
      max-inline-size: 26rem;
      padding: 1.25rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-card);
      background: var(--color-bg-alt);
      color: var(--color-text-primary);
      box-shadow: var(--shadow-pop);
    }
    .attome-step-up-title { font-size: var(--text-section); line-height: 1.5rem; font-weight: 600; }
    .attome-step-up-message { color: var(--color-text-secondary); }
    .attome-step-up-form, .attome-step-up-federated, .attome-step-up-passkey { display: grid; gap: .5rem; }
    .attome-step-up-factors { display: flex; flex-wrap: wrap; gap: .75rem; padding: 0; border: 0; }
    .attome-step-up-input { inline-size: 100%; }
    .attome-step-up-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; margin-block-start: .5rem; }
  `],
})
export class StepUpPromptComponent {
  private readonly stepUp = inject(StepUpService);
  private readonly lang   = inject(LangService);

  readonly state      = this.stepUp.prompt;
  readonly factor     = signal<StepUpLocalFactor>('password');
  readonly credential = signal('');

  private readonly cardRef         = viewChild<ElementRef<HTMLElement>>('card');
  private readonly credentialInput = viewChild<ElementRef<HTMLInputElement>>('credentialInput');
  private readonly closeBtn        = viewChild<ElementRef<HTMLButtonElement>>('closeBtn');

  /** NGB-3.1 — Tab stays inside the prompt, and focus returns to the trigger. */
  private releaseTrap: (() => void) | null = null;
  /** NGB-4.3 — the Escape claim while this prompt is open. */
  private modalHandle: ModalHandle | null = null;

  readonly intro = computed(() => {
    const op = this.state()?.operation ?? '';
    const key = (KNOWN_OPERATIONS as readonly string[]).includes(op)
      ? `stepUp.operation.${op}`
      : 'stepUp.operation.default';
    return this.lang.translate('stepUp.intro', { operation: this.lang.translate(key) });
  });

  private openedId: number | null = null;

  constructor() {
    // Reset the factor and credential each time a new prompt opens (not on
    // every busy/error update of the same prompt), then move focus into it.
    effect(onCleanup => {
      const s = this.state();
      const id = s?.id ?? null;
      if (id === this.openedId) return;
      this.openedId = id;
      if (!s) {
        onCleanup(() => { this.releaseTrap?.(); this.releaseTrap = null; });
        return;
      }
      this.modalHandle ??= pushModal();
      untracked(() => {
        this.factor.set(s.localFactors[0] ?? 'password');
        this.credential.set('');
      });
      // NGB-3.1: the view is laid out after this tick, so the trap and the
      // initial focus are installed on the next macrotask.
      const timer = setTimeout(() => {
        const card = this.cardRef()?.nativeElement;
        if (card) {
          this.releaseTrap?.();
          this.releaseTrap = trapFocus(card);
        }
        (this.credentialInput() ?? this.closeBtn())?.nativeElement.focus();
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

  /** NGB-4.3 — only the top-most modal answers Escape. */
  onEscape(): void {
    if (!this.state()) return;
    if (this.modalHandle && !this.modalHandle.isTop()) return;
    this.cancel();
  }

  selectFactor(f: StepUpLocalFactor): void {
    this.factor.set(f);
    this.credential.set('');
  }

  onCredentialInput(event: Event): void {
    this.credential.set((event.target as HTMLInputElement).value);
  }

  submit(): void {
    const credential = this.credential();
    if (!credential) return;
    this.credential.set('');
    this.stepUp.submit(this.factor(), credential);
  }

  usePasskey(): void {
    this.credential.set('');
    this.stepUp.submitPasskey();
  }

  startFederated(p: StepUpProvider): void {
    this.stepUp.startFederated(p);
  }

  cancel(): void {
    this.credential.set('');
    this.stepUp.cancel();
  }
}
