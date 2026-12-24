import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import {
  AgoPipe, ApiError, DayPipe, LangService, PASSKEY_BROWSER, SdkService, TranslatePipe, isPasskeyCancelled,
} from '@attome/base';
import { ConfirmService } from '@attome/base/dialog';
import { StepUpService } from '@attome/base/step-up';
import { MessageComponent } from '@attome/base/ui';
import { firstValueFrom } from 'rxjs';

/** One of the caller's passkeys (`GET /api/v1/auth/passkeys`, Q6-T1). */
export interface MyPasskey {
  id: string;
  label: string | null;
  transports: string[];
  created_at: string;
  last_used_at: string | null;
}

interface PasskeyPage {
  items: MyPasskey[];
  total: number;
  page: number;
  page_size: number;
}

/** The step-up operation adding or removing a passkey needs. */
export const PASSKEY_MANAGE = 'passkey_manage';

/**
 * Q6-T2: the person's own passkeys: the list, adding one (named, through the
 * browser's passkey prompt) and removing one. Both changes need a fresh
 * step-up, which `StepUpService.run` asks for when the server says so.
 */
@Component({
  selector: 'xrm-passkeys',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgoPipe, DayPipe, MessageComponent, TranslatePipe],
  template: `
    <section class="card" aria-labelledby="passkeys-title">
      <h2 id="passkeys-title">{{ 'passkeys.title' | translate }}</h2>
      <p class="page-lead">{{ 'passkeys.subtitle' | translate }}</p>
      @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
      @if (notice(); as message) { <p class="success-msg" role="status">{{ message }}</p> }

      @if (loading()) {
        <base-message kind="loading" [rows]="2" />
      } @else if (passkeys().length === 0) {
        <p class="muted" data-testid="passkeys-empty">{{ 'passkeys.empty' | translate }}</p>
      } @else {
        <ul class="keys">
          @for (p of passkeys(); track p.id) {
            <li data-testid="passkey-row">
              <i class="las la-key" aria-hidden="true"></i>
              <span class="grow">
                <strong dir="auto">{{ p.label || ('passkeys.unnamed' | translate) }}</strong>
                <span class="cell-muted">
                  {{ 'passkeys.colAdded' | translate }} {{ p.created_at | day }} ·
                  {{ 'passkeys.colLastUsed' | translate }} {{ p.last_used_at ? (p.last_used_at | ago) : ('passkeys.never' | translate) }}
                </span>
              </span>
              <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="remove(p)"
                      [attr.aria-label]="('passkeys.remove' | translate) + ' ' + (p.label || '')">{{ 'passkeys.remove' | translate }}</button>
            </li>
          }
        </ul>
      }

      @if (supported) {
        <div class="new-key">
          <div class="field">
            <label for="passkey-label">{{ 'passkeys.label' | translate }}</label>
            <input id="passkey-label" type="text" maxlength="100" [value]="label()"
                   [placeholder]="'passkeys.labelPlaceholder' | translate"
                   (input)="label.set($any($event.target).value)" />
          </div>
          <button type="button" class="btn" [disabled]="busy()" (click)="add()" data-testid="passkey-add">
            <i class="las la-plus" aria-hidden="true"></i>{{ 'passkeys.add' | translate }}
          </button>
        </div>
      } @else {
        <p class="state-msg" data-testid="passkeys-unsupported">{{ 'passkeys.unsupported' | translate }}</p>
      }
    </section>
  `,
  styles: `
    .keys { margin-block: .75rem; padding: 0; list-style: none; border: 1px solid var(--color-line); border-radius: var(--radius); }
    .keys li { display: flex; align-items: center; gap: .75rem; padding: .625rem .875rem; }
    .keys li + li { border-block-start: 1px solid var(--color-line); }
    .grow { display: grid; flex: 1; min-inline-size: 0; }
    .new-key { display: flex; flex-wrap: wrap; align-items: flex-end; gap: .5rem; margin-block-start: .75rem; }
    .new-key .field { flex: 0 1 20rem; }
  `,
})
export class PasskeysComponent implements OnInit {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly confirm = inject(ConfirmService);
  private readonly stepUp = inject(StepUpService);
  private readonly browser = inject(PASSKEY_BROWSER);

  readonly supported = this.browser.supported();
  readonly passkeys = signal<MyPasskey[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly label = signal('');

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.sdk.get<PasskeyPage>('/api/v1/auth/passkeys', { query: { page_size: '200' } }).subscribe({
      next: (page) => {
        this.passkeys.set(page.items);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  /** Step up if needed, let the browser create the passkey, then store it. */
  async add(): Promise<void> {
    this.begin();
    try {
      const started = await firstValueFrom(this.stepUp.run(PASSKEY_MANAGE, () =>
        this.sdk.post<{ options: unknown }>('/api/v1/auth/passkeys/register/start', { body: {} })));
      const response = await this.browser.create(started.options);
      const label = this.label().trim();
      await firstValueFrom(this.sdk.post(
        '/api/v1/auth/passkeys/register/finish',
        { body: {
        ...(label ? { label } : {}),
        response,
      } },
      ));
      this.label.set('');
      this.notice.set(this.lang.translate('passkeys.added'));
      this.load();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy.set(false);
    }
  }

  async remove(passkey: MyPasskey): Promise<void> {
    const ok = await this.confirm.confirm({
      title: this.lang.translate('passkeys.remove'),
      message: this.lang.translate('passkeys.confirmRemove'),
      confirmText: this.lang.translate('passkeys.remove'),
      cancelText: this.lang.translate('passkeys.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
    this.begin();
    try {
      await firstValueFrom(this.stepUp.run(PASSKEY_MANAGE, () =>
        this.sdk.delete(`/api/v1/auth/passkeys/${encodeURIComponent(passkey.id)}`)));
      this.notice.set(this.lang.translate('passkeys.removed'));
      this.load();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy.set(false);
    }
  }

  private begin(): void {
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
  }

  /** A cancelled browser prompt is not an error; anything else is shown. */
  private fail(e: unknown): void {
    if (isPasskeyCancelled(e)) return;
    const apiError = e as ApiError;
    this.error.set(apiError && typeof apiError === 'object' && 'kind' in apiError
      ? this.lang.errorText(apiError)
      : this.lang.translate('passkeys.failed'));
  }
}
