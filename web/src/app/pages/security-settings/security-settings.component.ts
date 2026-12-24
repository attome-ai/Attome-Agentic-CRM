import {
  ChangeDetectionStrategy, AfterViewInit, Component, OnInit, computed, inject, signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ApiError,
  ApiKeyCreated,
  AuthService,
  CreateApiKeyRequest,
  IdentityLinkInfo,
  LangService,
  OidcProviderInfo,
  TranslatePipe,
  initGoogleIdentityOnce,
  type GoogleIdentityGlobal,
} from '@attome/base';
import { StepUpService, type StepUpPendingAction } from '@attome/base/step-up';
import { MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { MfaSettingsComponent, MySessionsComponent } from '@attome/xrm/core/access';
import { PasskeysComponent } from '@attome/xrm/core/security';

declare const google: GoogleIdentityGlobal;

/** One row rendered per configured provider, combining the provider directory with any existing link. */
interface ProviderRow {
  key: string;
  displayName: string;
  protocol: 'oidc';
  linkedEmail: string | null;
}

type Banner = { kind: 'success' | 'conflict' | 'error'; message: string } | null;

/**
 * Where the server sends the browser back to after linking an identity or
 * stepping up through a provider; the host's routes turn it into the page
 * inside the app and keep its query.
 */
const SETTINGS_PATH = '/settings/security';

/**
 * How the signed-in person signs in: linked providers, the second step,
 * passkeys, the devices they are signed in on, and API keys.
 *
 * Google is a row of its own: its credential arrives on the page from Google's
 * script instead of through a redirect, and it is kept on the account rather
 * than among the linked identities, so "already linked" comes from the
 * `provider_key: "google"` entry of the identity links.
 *
 * D-510 (attome-auth 2.1d): linking and API-key creation need a fresh step-up.
 * OIDC linking starts with a browser navigation, so `link` checks the
 * elevation read endpoint first and prompts when needed; Google linking and
 * API-key creation go through `StepUpService.run`. A federated step-up returns
 * here with `?step_up=<operation>` (or `?step_up_error=1`), and an unelevated
 * link start with `?reauth_required=identity_link`. `reauth_required` is never
 * treated as a signed-out session.
 */
@Component({
  selector:   'app-security-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MessageComponent, MfaSettingsComponent, MySessionsComponent, PageHeaderComponent, PasskeysComponent, StatusComponent, TranslatePipe,
  ],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'securitySettings.title' | translate" [lead]="'securitySettings.lead' | translate" />

      @if (banner(); as b) {
        <p class="notice" [attr.data-tone]="b.kind === 'success' ? 'good' : 'danger'" [attr.role]="b.kind === 'success' ? 'status' : 'alert'">
          <i [class]="b.kind === 'success' ? 'las la-check' : 'las la-exclamation-circle'" aria-hidden="true"></i>{{ b.message }}
        </p>
      }

      <section class="card" aria-labelledby="sign-in-methods-title">
        <h2 id="sign-in-methods-title">{{ 'signInPage.signInMethods' | translate }}</h2>
        <p class="page-lead">{{ 'signInPage.connectAnExternalIdentityProviderTo' | translate }}</p>
        @if (loading()) {
          <base-message kind="loading" [rows]="2" />
        } @else if (error(); as message) {
          <base-message kind="error" [text]="message" (retry)="loadProviders()" />
        } @else if (providers().length === 0 && !hasGoogleAuth()) {
          <base-message kind="empty" [heading]="'signInPage.noExternalIdentityProvidersAreConfigured' | translate" />
        } @else {
          <ul class="provider-list">
            @for (p of providers(); track p.key + p.protocol) {
              <li class="provider-row">
                <span class="provider-name">{{ p.displayName }}</span>
                @if (p.linkedEmail; as email) {
                  <base-status tone="good" [label]="'signInPage.linked' | translate: { email: email }" />
                } @else {
                  <button type="button" class="btn" (click)="link(p)">{{ 'signInPage.link' | translate }}</button>
                }
              </li>
            }
            @if (hasGoogleAuth()) {
              <li class="provider-row">
                <span class="provider-name">{{ 'signInPage.google' | translate }}</span>
                @if (googleLinkedEmail(); as email) {
                  <base-status tone="good" [label]="'signInPage.linked' | translate: { email: email }" />
                } @else {
                  <div class="google-btn-slot" [id]="googleBtnId"></div>
                }
              </li>
            }
          </ul>
        }
      </section>

      <xrm-mfa-settings />
      <!-- Q6-T2: the person's passkeys. -->
      <xrm-passkeys />
      <xrm-my-sessions />

      <section class="card" aria-labelledby="api-keys-title">
        <h2 id="api-keys-title">{{ 'securitySettings.apiKey.title' | translate }}</h2>
        <p class="page-lead">{{ 'securitySettings.apiKey.subtitle' | translate }}</p>

        @if (createdKey(); as key) {
          <div class="notice" data-tone="warning" role="status">
            <i class="las la-key" aria-hidden="true"></i>
            <div class="created-key">
              <strong>{{ 'securitySettings.apiKey.createdTitle' | translate }}</strong>
              <span>{{ 'securitySettings.apiKey.copyNow' | translate }}</span>
              <dl>
                <dt>{{ 'securitySettings.apiKey.publicKeyLabel' | translate }}</dt>
                <dd><code>{{ key.public_key }}</code></dd>
                <dt>{{ 'securitySettings.apiKey.secretLabel' | translate }}</dt>
                <dd><code>{{ key.secret }}</code></dd>
              </dl>
              <button type="button" class="btn" (click)="dismissCreatedKey()">
                {{ 'securitySettings.apiKey.dismiss' | translate }}
              </button>
            </div>
          </div>
        }

        <form (submit)="$event.preventDefault(); createApiKey()">
          <div class="form-row-2">
            <div class="field">
              <label for="api-key-name">{{ 'securitySettings.apiKey.nameLabel' | translate }}</label>
              <input id="api-key-name" type="text" maxlength="200" autocomplete="off" [value]="apiKeyName()"
                     [disabled]="apiKeyBusy()" (input)="apiKeyName.set(inputValue($event))" />
            </div>
            <div class="field">
              <label for="api-key-expiry">{{ 'securitySettings.apiKey.expiryLabel' | translate }}</label>
              <input id="api-key-expiry" type="number" min="1" step="1" inputmode="numeric" [value]="apiKeyExpiry()"
                     [disabled]="apiKeyBusy()" (input)="apiKeyExpiry.set(inputValue($event))" />
            </div>
          </div>
          @if (apiKeyError(); as message) {
            <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p>
          }
          <button type="submit" class="btn-primary" [disabled]="apiKeyBusy()">
            {{ (apiKeyBusy() ? 'securitySettings.apiKey.creating' : 'securitySettings.apiKey.create') | translate }}
          </button>
        </form>
      </section>
    </div>
  `,
  styles: [`
    .page-stack { max-inline-size: 60rem; }
    .provider-list { display: grid; gap: .5rem; margin-block-start: .75rem; padding: 0; list-style: none; }
    .provider-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; padding: .625rem .875rem; border: 1px solid var(--color-line); border-radius: var(--radius); }
    .provider-name { font-weight: 600; }
    .google-btn-slot { min-inline-size: 200px; min-block-size: 40px; }
    .created-key { display: grid; gap: .5rem; justify-items: start; min-inline-size: 0; }
    .created-key code { overflow-wrap: anywhere; user-select: all; }
    form { margin-block-start: 1rem; }
  `],
})
export class SecuritySettingsComponent implements OnInit, AfterViewInit {
  private readonly auth   = inject(AuthService);
  private readonly route  = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly lang   = inject(LangService);
  private readonly stepUp = inject(StepUpService);

  readonly loading  = signal(true);
  readonly error    = signal<string | null>(null);
  readonly banner   = signal<Banner>(null);
  readonly providers = signal<ProviderRow[]>([]);

  readonly googleBtnId       = 'attome-security-google-btn';
  readonly googleClientId    = signal<string | null>(null);
  readonly googleLinkedEmail = signal<string | null>(null);
  readonly hasGoogleAuth     = computed(() => this.googleClientId() !== null);

  // Self-service API-key creation (2.1d, user decision). `createdKey` holds the
  // one-time secret only until the user dismisses it; nothing persists it.
  readonly apiKeyName   = signal('');
  readonly apiKeyExpiry = signal('');
  readonly apiKeyBusy   = signal(false);
  readonly apiKeyError  = signal<string | null>(null);
  readonly createdKey   = signal<ApiKeyCreated | null>(null);

  private googleScriptLoaded = false;

  ngOnInit(): void {
    this.readRedirectBanner();
    this.loadProviders();
  }

  ngAfterViewInit(): void {
    this.loadGoogleConfig();
  }

  /**
   * The linking callback (`crates/server/src/auth.rs`) redirects back here with
   * exactly one of these three query params — same pattern as
   * `LoginPageComponent`'s `oidc_error` handling
   * (`@attome/base`'s `login-page.component.ts`). D-510 adds three more: the
   * federated step-up outcome (`step_up=<operation>`, `step_up_error=1`) and
   * the unelevated link-start marker (`reauth_required=identity_link`). Every
   * one of them is stripped so a refresh never replays it.
   */
  private readRedirectBanner(): void {
    const params = this.route.snapshot.queryParamMap;
    const stepUpOperation = params.get('step_up');
    let handled = true;
    if (params.has('identity_linked')) {
      this.showSuccess('securitySettings.linked');
    } else if (params.has('identity_link_conflict')) {
      this.banner.set({ kind: 'conflict', message: this.lang.translate('securitySettings.linkConflict') });
    } else if (params.has('identity_link_error')) {
      this.showError('securitySettings.googleLinkError');
    } else if (params.has('step_up_error')) {
      // Nothing was performed, and nothing stored is re-offered later.
      this.stepUp.consumePendingReturn();
      this.showError('securitySettings.stepUpError');
    } else if (stepUpOperation) {
      this.resumeAfterStepUp(stepUpOperation);
    } else if (params.get('reauth_required') === 'identity_link') {
      this.promptIdentityLinkStepUp();
    } else {
      handled = false;
    }
    if (handled) {
      this.router.navigate([], { relativeTo: this.route, queryParams: {}, replaceUrl: true });
    }
  }

  /**
   * Back from a federated step-up. The query param is only a hint: elevation
   * is confirmed through the read endpoint before anything continues. A
   * pending link resumes its navigation (a GET the server guards again); a
   * pending API-key creation is only re-offered, never replayed as a POST.
   */
  private resumeAfterStepUp(operation: string): void {
    const stored = this.stepUp.consumePendingReturn();
    const pending = stored?.operation === operation ? stored : null;

    this.stepUp.status(operation).subscribe({
      next: status => {
        if (!status.elevated) {
          this.showError('securitySettings.stepUpExpired');
          return;
        }
        if (pending && pending.returnUrl.split(/[?#]/)[0] !== SETTINGS_PATH) {
          this.router.navigateByUrl(pending.returnUrl);
          return;
        }
        const action = pending?.pendingAction;
        if (operation === 'identity_link' && action?.kind === 'link') {
          const protocol = action['protocol'];
          const key = action['key'];
          if (protocol === 'oidc' && typeof key === 'string' && key.length > 0) {
            this.navigateToLink(key);
            return;
          }
        }
        if (operation === 'api_key_create' && action?.kind === 'api_key_create') {
          if (typeof action['name'] === 'string') this.apiKeyName.set(action['name']);
          if (typeof action['expiresInDays'] === 'number') this.apiKeyExpiry.set(String(action['expiresInDays']));
          this.showSuccess('securitySettings.apiKey.ready');
          return;
        }
        this.showSuccess('securitySettings.stepUpComplete');
      },
      error: () => this.showError('securitySettings.stepUpCheckFailed'),
    });
  }

  /** The link start redirected here because the session was not elevated. */
  private promptIdentityLinkStepUp(): void {
    this.stepUp.status('identity_link').subscribe({
      next: status => {
        if (status.elevated) {
          this.showSuccess('securitySettings.stepUpComplete');
          return;
        }
        this.stepUp.elevate('identity_link', status.acceptable_factors, { returnUrl: SETTINGS_PATH })
          .then(verified => { if (verified) this.showSuccess('securitySettings.stepUpComplete'); });
      },
      error: () => this.showError('securitySettings.stepUpCheckFailed'),
    });
  }

  loadProviders(): void {
    this.loading.set(true);
    this.error.set(null);

    let oidc: OidcProviderInfo[] = [];
    let links: IdentityLinkInfo[] = [];
    let pending = 2;
    const done = () => {
      pending -= 1;
      if (pending > 0) return;
      const linkedByKey = new Map(links.map(l => [l.provider_key, l.email]));
      const rows: ProviderRow[] = oidc.map(p => ({
        key: p.key, displayName: p.display_name, protocol: 'oidc' as const, linkedEmail: linkedByKey.get(p.key) ?? null,
      }));
      this.providers.set(rows);
      this.googleLinkedEmail.set(linkedByKey.get('google') ?? null);
      this.loading.set(false);
    };

    // The OIDC provider directory fails soft to [] (same posture as
    // LoginPageComponent — a deployment may have no OIDC provider configured).
    this.auth.getOidcProviders().subscribe({
      next: res => { oidc = res; done(); },
      error: () => done(),
    });
    // Unlike the provider directories, a failure here is a real error (the
    // caller is authenticated — a 401 here would mean the session expired
    // mid-page-load) — surfaced, not swallowed.
    this.auth.getIdentityLinks().subscribe({
      next: res => { links = res; done(); },
      error: (err: ApiError) => { this.error.set(this.lang.errorText(err)); done(); },
    });
  }

  /**
   * Checks elevation before the browser navigation: the start route would
   * otherwise bounce straight back with `reauth_required`. Navigates at once
   * when elevated, and after a successful step-up otherwise. A federated
   * step-up leaves the page, so the link is stored as the pending action.
   */
  link(p: ProviderRow): void {
    this.stepUp.status('identity_link').subscribe({
      next: status => {
        if (status.elevated) {
          this.navigateToLink(p.key);
          return;
        }
        this.stepUp.elevate('identity_link', status.acceptable_factors, {
          returnUrl:     SETTINGS_PATH,
          pendingAction: { kind: 'link', protocol: p.protocol, key: p.key },
        }).then(verified => { if (verified) this.navigateToLink(p.key); });
      },
      error: () => this.showError('securitySettings.stepUpCheckFailed'),
    });
  }

  private navigateToLink(key: string): void {
    this.auth.linkOidcIdentity(key);
  }

  // ── API keys (D-510 `api_key_create`) ──────────────────────────────────────

  createApiKey(): void {
    if (this.apiKeyBusy()) return;
    const name = this.apiKeyName().trim();
    if (!name) {
      this.apiKeyError.set(this.lang.translate('securitySettings.apiKey.nameRequired'));
      return;
    }
    const expiryText = this.apiKeyExpiry().trim();
    let expiresInDays: number | null = null;
    if (expiryText) {
      const days = Number(expiryText);
      if (!Number.isInteger(days) || days <= 0) {
        this.apiKeyError.set(this.lang.translate('securitySettings.apiKey.expiryInvalid'));
        return;
      }
      expiresInDays = days;
    }

    const body: CreateApiKeyRequest = expiresInDays === null ? { name } : { name, expires_in_days: expiresInDays };
    const pendingAction: StepUpPendingAction = { kind: 'api_key_create', name, expiresInDays };
    this.apiKeyBusy.set(true);
    this.apiKeyError.set(null);
    this.createdKey.set(null);

    this.stepUp.run('api_key_create', () => this.auth.createApiKey(body), { returnUrl: SETTINGS_PATH, pendingAction })
      .subscribe({
        next: created => {
          this.apiKeyBusy.set(false);
          this.createdKey.set(created);
          this.apiKeyName.set('');
          this.apiKeyExpiry.set('');
        },
        error: (err: ApiError) => {
          this.apiKeyBusy.set(false);
          // A cancelled or failed step-up surfaces as the original
          // reauth_required error: the key was simply not created.
          this.apiKeyError.set(
            err.kind === 'reauth_required' || !err.message
              ? this.lang.translate('securitySettings.apiKey.notCreated')
              : this.lang.errorText(err),
          );
        },
      });
  }

  dismissCreatedKey(): void {
    this.createdKey.set(null);
  }

  inputValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  private showSuccess(key: string): void {
    this.banner.set({ kind: 'success', message: this.lang.translate(key) });
  }

  private showError(key: string): void {
    this.banner.set({ kind: 'error', message: this.lang.translate(key) });
  }

  // ── Google (P-federation-linking-policy §4.3(a) extended) ──────────────────

  private loadGoogleConfig(): void {
    this.auth.getGoogleConfig().subscribe({
      next: cfg => {
        this.googleClientId.set(cfg.client_id);
        if (cfg.client_id) this.loadGoogleScript();
      },
      // Same "just render no button" handling as an OIDC directory fetch failure.
      error: () => this.googleClientId.set(null),
    });
  }

  private loadGoogleScript(): void {
    if (typeof google !== 'undefined') {
      this.googleScriptLoaded = true;
      // Cached script path: runs synchronously, ahead of Angular flushing the
      // @if-gated button div into the DOM — defer a tick, same reasoning as
      // LoginPageComponent's identical comment.
      setTimeout(() => this.initGoogle(), 0);
      return;
    }
    const s = document.createElement('script');
    s.src   = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload  = () => { this.googleScriptLoaded = true; this.initGoogle(); };
    s.onerror = () => this.showError('securitySettings.googleUnavailable');
    document.head.appendChild(s);
  }

  private initGoogle(): void {
    const clientId = this.googleClientId();
    if (typeof google === 'undefined' || !clientId) return;
    // Registers this component's link callback as the active one — see
    // google-identity.ts's doc comment for why this is safe even though
    // the sign-in page already called this once with a login callback.
    initGoogleIdentityOnce({
      client_id:             clientId,
      callback:              (r: { credential: string }) => this.handleGoogleCredential(r),
      auto_select:           false,
      cancel_on_tap_outside: false,
    });
    this.renderGoogleButton();
  }

  private renderGoogleButton(): void {
    if (!this.googleScriptLoaded || typeof google === 'undefined') return;
    const el = document.getElementById(this.googleBtnId);
    if (!el) return;
    el.innerHTML = '';
    google.accounts.id.renderButton(el, {
      theme:          'outline',
      size:           'large',
      width:          el.offsetWidth || 240,
      type:           'standard',
      shape:          'rectangular',
      text:           'signin_with',
      logo_alignment: 'left',
    });
  }

  /**
   * Google's credential cannot survive a page load, so a federated step-up
   * here only returns with a "you can continue" banner; the user signs in with
   * Google again. A local step-up retries the link once.
   */
  private handleGoogleCredential(r: { credential: string }): void {
    if (!r.credential) return;
    this.stepUp.run('identity_link', () => this.auth.linkGoogleIdentity(r.credential), { returnUrl: SETTINGS_PATH })
      .subscribe({
        next: () => {
          this.showSuccess('securitySettings.linked');
          this.loadProviders();
        },
        error: (err: ApiError) => {
          if (err.kind === 'reauth_required') {
            this.showError('securitySettings.stepUpError');
          } else {
            // NGB-2.3: translated text only; the server's English prose never reaches the banner.
            const kind = err.status === 409 ? 'conflict' : 'error';
            const key = kind === 'conflict' ? 'securitySettings.googleLinkConflict' : 'securitySettings.googleLinkError';
            this.banner.set({ kind, message: this.lang.translate(key) });
          }
          setTimeout(() => this.renderGoogleButton(), 0);
        },
      });
  }
}
