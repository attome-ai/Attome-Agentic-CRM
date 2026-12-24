import {
  ChangeDetectionStrategy, AfterViewInit, Component, OnInit, computed, inject, signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe,
  ApiError,
  AuthService,
  LangService,
  MfaEnrollResponse,
  OidcProviderInfo,
  PASSKEY_BROWSER,
  ThemeService,
  asciiDigits,
  consumeReturnUrl,
  initGoogleIdentityOnce,
  isMfaChallenge,
  isPasskeyCancelled,
  prefetchWhenIdle,
  type GoogleIdentityGlobal,
} from '@attome/base';
import { QrImageComponent, RecoveryCodesComponent } from '@attome/base/scan';
import { PublicPageComponent } from '@attome/base/ui';
import { loadXrmShellRoutes } from '../../xrm-shell.load';
import { solvePow } from './pow';

declare const google: GoogleIdentityGlobal;

type Stage = 'credentials' | 'mfa-code' | 'mfa-grace' | 'mfa-enroll';

const DAY_MS = 86_400_000;

/** Why a provider's sign-in failed, as the server names it in the address it comes back to. */
const PROVIDER_REASONS = [
  'no_linked_account', 'oidc_link_conflict', 'tenant_not_allowed', 'domain_not_verified', 'mfa_required', 'oidc_error',
] as const;

@Component({
  selector:   'app-login',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [TranslatePipe, ReactiveFormsModule, RouterLink, PublicPageComponent, QrImageComponent, RecoveryCodesComponent],
  template: `
    <base-public-page>
      @if (stage() === 'credentials') {
        <h1 class="page-title">{{ 'signInPage.signIn' | translate }}</h1>
        <p class="page-lead">{{ 'signInPage.workAccount' | translate }}</p>

        <form class="public-form" [formGroup]="form" (ngSubmit)="submit()">
          <div class="field">
            <label for="email">{{ 'signInPage.email' | translate }}</label>
            <input id="email" type="email" formControlName="email" autocomplete="email" dir="ltr"
                   [attr.aria-invalid]="showFieldError('email') || null"
                   [attr.aria-describedby]="showFieldError('email') ? 'email-error' : null" />
            @if (showFieldError('email')) {
              <p class="error-msg" id="email-error">
                {{ form.controls.email.hasError('required')
                     ? ('signInPage.emailIsRequired' | translate)
                     : ('signInPage.enterAValidEmailAddressE' | translate) }}
              </p>
            }
          </div>

          @if (askPassword()) {
            <div class="field">
              <div class="public-label-row">
                <label for="password">{{ 'signInPage.password' | translate }}</label>
                <a class="btn-link" routerLink="/forgot-password">{{ 'signInPage.forgotIt' | translate }}</a>
              </div>
              <input id="password" type="password" formControlName="password" autocomplete="current-password" dir="ltr"
                     [attr.aria-invalid]="showFieldError('password') || null"
                     [attr.aria-describedby]="showFieldError('password') ? 'password-error' : null" />
              @if (showFieldError('password')) {
                <p class="error-msg" id="password-error">{{ 'signInPage.passwordIsRequired' | translate }}</p>
              }
            </div>
          }

          @if (error()) {
            <p class="notice error-msg" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ error() }}</p>
          }

          <button type="submit" class="btn-primary" [disabled]="loading()">
            @if (askPassword()) {
              {{ loading() ? ('signInPage.signingIn' | translate) : ('signInPage.signIn' | translate) }}
            } @else {
              {{ loading() ? t('xrmLogin.checkingEmail') : t('xrmLogin.continue') }}
            }
          </button>
          @if (emailChecked()) {
            <button type="button" class="btn-quiet" (click)="otherEmail()" data-testid="other-email">{{ t('xrmLogin.otherEmail') }}</button>
          }
        </form>

        @if (hasEnterpriseProviders() || passkeysSupported) {
          <p class="public-or">{{ 'signInPage.or' | translate }}</p>
          <div class="public-choices">
            @for (provider of oidcProviders(); track provider.key) {
              <button type="button" class="btn" (click)="signInWithOidc(provider.key)">
                {{ 'signInPage.signInWith' | translate: { display_name: provider.display_name } }}
              </button>
            }
            @if (hasGoogleAuth()) {
              <div [id]="googleBtnId" class="google-btn-slot"></div>
            }
            @if (passkeysSupported) {
              <button type="button" class="btn" (click)="signInWithPasskey()" [disabled]="loading()" data-testid="passkey-sign-in">
                <i class="las la-key" aria-hidden="true"></i>{{ t('xrmLogin.passkeySignIn') }}
              </button>
            }
          </div>
        }

        @if (registrationOpen()) {
          <p class="public-note">
            {{ 'signInPage.dontHaveAnAccount' | translate }} <a class="btn-link" routerLink="/register">{{ 'signInPage.createAccount' | translate }}</a>
          </p>
        }
      }

      @if (stage() === 'mfa-code') {
        <h1 class="page-title">{{ 'signInPage.twoFactorVerification' | translate }}</h1>
        <p class="page-lead">
          {{ useRecoveryCode() ? ('signInPage.enterOneOfYourUnusedRecovery' | translate) : ('signInPage.enterThe6DigitCodeFrom' | translate) }}
        </p>

        <form class="public-form" [formGroup]="codeForm" (ngSubmit)="submitMfaCode()">
          <div class="field">
            <label for="mfa-code">{{ useRecoveryCode() ? ('signInPage.recoveryCode' | translate) : ('signInPage.authenticationCode' | translate) }}</label>
            <input id="mfa-code" type="text" formControlName="code" autocomplete="one-time-code" dir="ltr"
                   [attr.inputmode]="useRecoveryCode() ? null : 'numeric'"
                   [attr.aria-invalid]="showCodeError() || null"
                   [attr.aria-describedby]="showCodeError() ? 'mfa-code-error' : null" />
            @if (showCodeError()) {
              <p class="error-msg" id="mfa-code-error">
                {{ useRecoveryCode() ? ('signInPage.enterARecoveryCode' | translate) : ('signInPage.enterYourAuthenticationCode' | translate) }}
              </p>
            }
          </div>
          @if (rememberAllowed() && !useRecoveryCode()) {
            <label class="checkbox-row">
              <input type="checkbox" [checked]="rememberDevice()" (change)="onRemember($event)" data-testid="remember-device" />
              {{ t('xrmLogin.rememberDevice') }}
            </label>
          }

          @if (error()) {
            <p class="notice error-msg" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ error() }}</p>
          }

          <button type="submit" class="btn-primary" [disabled]="loading()">
            {{ loading() ? ('signInPage.verifying' | translate) : ('signInPage.verify' | translate) }}
          </button>
        </form>

        <div class="public-links">
          @if (passkeyOffered()) {
            <button type="button" class="btn-link" (click)="useMfaPasskey()" [disabled]="loading()" data-testid="mfa-passkey">
              {{ t('xrmLogin.passkeyUse') }}
            </button>
          }
          <button type="button" class="btn-link" (click)="toggleRecoveryCode()">
            {{ useRecoveryCode() ? ('signInPage.useMyAuthenticatorAppInstead' | translate) : ('signInPage.useARecoveryCodeInstead' | translate) }}
          </button>
          <button type="button" class="btn-link" (click)="startOver()">{{ 'signInPage.backToSignIn' | translate }}</button>
        </div>
      }

      @if (stage() === 'mfa-grace') {
        <h1 class="page-title">{{ t('xrmLogin.graceTitle') }}</h1>
        <p class="page-lead">{{ t('xrmLogin.graceIntro') }}</p>
        <div class="public-form">
          @if (error()) {
            <p class="notice error-msg" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ error() }}</p>
          }
          <button type="button" class="btn-primary" (click)="setUpNow()" [disabled]="loading()" data-testid="grace-now">
            {{ t('xrmLogin.setUpNow') }}
          </button>
          <button type="button" class="btn" (click)="later()" [disabled]="loading()" data-testid="grace-later">
            {{ laterLabel() }}
          </button>
        </div>
      }

      @if (stage() === 'mfa-enroll') {
        @if (recoveryCodes(); as codes) {
          <h1 class="page-title">{{ 'signInPage.saveYourRecoveryCodes' | translate }}</h1>
          <p class="page-lead">{{ 'signInPage.eachCodeCanBeUsedOnce' | translate }}</p>
          <div class="public-form">
            <base-recovery-codes [codes]="codes" />
            <button type="button" class="btn-primary" (click)="continueToDashboard()">{{ 'signInPage.continue' | translate }}</button>
          </div>
        } @else {
          <h1 class="page-title">{{ 'signInPage.setUpTwoFactorAuthentication' | translate }}</h1>
          <p class="page-lead">{{ 'signInPage.yourOrganizationRequiresASecondFactor' | translate }}</p>

          <form class="public-form" [formGroup]="codeForm" (ngSubmit)="submitEnrollConfirm()">
            @if (enrollInfo(); as info) {
              <div class="public-code">
                <base-qr-image [text]="info.otpauth_uri" />
                <code>{{ info.secret_base32 }}</code>
                <a class="btn-link" [href]="info.otpauth_uri">{{ 'signInPage.openInAuthenticatorApp' | translate }}</a>
              </div>
            }
            <div class="field">
              <label for="enroll-code">{{ 'signInPage.authenticationCode' | translate }}</label>
              <input id="enroll-code" type="text" formControlName="code" autocomplete="one-time-code" inputmode="numeric" dir="ltr"
                     [attr.aria-invalid]="showCodeError() || null"
                     [attr.aria-describedby]="showCodeError() ? 'enroll-code-error' : null" />
              @if (showCodeError()) {
                <p class="error-msg" id="enroll-code-error">{{ 'signInPage.enterYourAuthenticationCode' | translate }}</p>
              }
            </div>

            @if (error()) {
              <p class="notice error-msg" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ error() }}</p>
            }

            <button type="submit" class="btn-primary" [disabled]="loading()">
              {{ loading() ? ('signInPage.confirming' | translate) : ('signInPage.confirm' | translate) }}
            </button>
          </form>
        }
      }
    </base-public-page>
  `,
})

export class LoginComponent implements OnInit, AfterViewInit {
  private readonly auth   = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route  = inject(ActivatedRoute);
  private readonly fb     = inject(FormBuilder);
  private readonly theme  = inject(ThemeService);
  private readonly lang   = inject(LangService);
  private readonly passkeys = inject(PASSKEY_BROWSER);

  /** Q6-T2: this browser can use passkeys. */
  readonly passkeysSupported = this.passkeys.supported();
  /** Q6-T2: the person has a passkey for the second factor. */
  readonly passkeyOffered = signal(false);

  readonly stage           = signal<Stage>('credentials');
  readonly loading         = signal(false);
  readonly error           = signal<string | null>(null);
  readonly useRecoveryCode = signal(false);
  readonly enrollInfo      = signal<MfaEnrollResponse | null>(null);
  readonly recoveryCodes   = signal<string[] | null>(null);
  /**
   * P-registration-gating (D-128) — defaults to `true` so the link doesn't
   * flash in-and-out while the config fetch is in flight; corrected to
   * `false` if this deployment has registration disabled.
   */
  readonly registrationOpen = signal(true);
  readonly googleClientId = signal<string | null>(null);
  readonly oidcProviders = signal<OidcProviderInfo[]>([]);
  readonly hasGoogleAuth = computed(() => this.googleClientId() !== null);
  readonly hasEnterpriseProviders = computed(() =>
    this.hasGoogleAuth() || this.oidcProviders().length > 0,
  );
  readonly googleBtnId = 'attome-xrm-google-btn';
  /**
   * Q1-T14: email first. With sign-in providers configured, the email is
   * asked for alone; a verified domain sends the person to their provider
   * (`POST /api/v1/auth/oidc/discover`), any other address goes on to the
   * password. A failed lookup also goes on to the password, so nobody is
   * locked out by it.
   */
  readonly emailChecked = signal(false);
  /** Q5-T10: the grace period's end, when enrolling may still be put off. */
  readonly graceUntil = signal<string | null>(null);
  readonly graceDaysLeft = computed(() => {
    const until = this.graceUntil();
    return until ? Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / DAY_MS)) : 0;
  });
  /** Q5-T10: the server allows remembering this browser after the code. */
  readonly rememberAllowed = signal(false);
  readonly rememberDevice = signal(false);
  readonly askPassword = computed(() => this.emailChecked() || this.oidcProviders().length === 0);

  private pendingToken = '';
  private googleScriptLoaded = false;

  ngOnInit(): void {
    // AA12-T1: the signed-in app, fetched while the person signs in.
    prefetchWhenIdle(() => loadXrmShellRoutes('/xrm/dashboard'));
    const reason = PROVIDER_REASONS.find(each => this.route.snapshot.queryParamMap.has(each));
    if (reason) {
      this.error.set(this.lang.translate(`xrmLogin.provider.${reason}`));
      // Said once: not again when the page is loaded again.
      void this.router.navigate([], { queryParams: { [reason]: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
    this.auth.getRegistrationConfig().subscribe({
      next:  cfg => this.registrationOpen.set(cfg.mode === 'public'),
      error: () => this.registrationOpen.set(true),
    });
  }

  ngAfterViewInit(): void {
    this.auth.getOidcProviders().subscribe({
      next: providers => this.oidcProviders.set(providers),
      error: () => this.oidcProviders.set([]),
    });
    this.auth.getGoogleConfig().subscribe({
      next: cfg => {
        this.googleClientId.set(cfg.client_id);
        if (cfg.client_id) this.loadGoogleScript();
      },
      error: () => this.googleClientId.set(null),
    });
  }

  signInWithOidc(providerKey: string): void { this.auth.loginWithOidc(providerKey); }

  private loadGoogleScript(): void {
    if (typeof google !== 'undefined') {
      this.googleScriptLoaded = true;
      setTimeout(() => this.initGoogle(), 0);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => { this.googleScriptLoaded = true; this.initGoogle(); };
    script.onerror = () => this.error.set(this.lang.translate('securitySettings.googleUnavailable'));
    document.head.appendChild(script);
  }

  private initGoogle(): void {
    const clientId = this.googleClientId();
    if (typeof google === 'undefined' || !clientId) return;
    initGoogleIdentityOnce({
      client_id: clientId,
      callback: response => this.handleGoogleCredential(response),
      auto_select: false,
      cancel_on_tap_outside: false,
    });
    this.renderGoogleButton();
  }

  private renderGoogleButton(): void {
    if (!this.googleScriptLoaded || typeof google === 'undefined') return;
    const element = document.getElementById(this.googleBtnId);
    if (!element) return;
    element.innerHTML = '';
    google.accounts.id.renderButton(element, {
      theme: this.theme.isDark() ? 'filled_black' : 'outline',
      size: 'large', width: element.offsetWidth || 360, type: 'standard',
      shape: 'rectangular', text: 'signin_with', logo_alignment: 'left',
    });
  }

  private handleGoogleCredential(response: { credential: string }): void {
    if (!response.credential) return;
    // Fired from outside Angular by the Google SDK. No `NgZone.run()` re-entry
    // under zoneless — the signal writes below schedule the refresh themselves.
    this.loading.set(true);
    this.error.set(null);
    this.auth.loginWithGoogle({ credential: response.credential }).subscribe({
      next: () => this.goHome(),
      error: (err: ApiError) => {
        this.loading.set(false);
        this.error.set(err.status === 401 ? this.lang.translate('xrmLogin.googleError') : this.lang.errorText(err));
        setTimeout(() => this.renderGoogleButton(), 0);
      },
    });
  }

  readonly form = this.fb.group({
    email:    ['', [Validators.required, Validators.email]],
    password: ['', Validators.required],
  });

  readonly codeForm = this.fb.group({
    code: ['', Validators.required],
  });

  /**
   * Gates the inline field messages on a real submit attempt: nothing nags the
   * operator while they are still typing, and the first click of the submit
   * button explains itself. Without it the handlers' `if (invalid) { … return; }`
   * guard is silent, and a malformed email makes "Sign in" look like a dead
   * button — no request, no message, nothing in the console.
   */
  readonly submitAttempted = signal(false);

  showFieldError(name: 'email' | 'password'): boolean {
    return this.submitAttempted() && this.form.controls[name].invalid;
  }

  showCodeError(): boolean {
    return this.submitAttempted() && this.codeForm.controls.code.invalid;
  }

  t(key: string): string {
    return this.lang.translate(key);
  }

  otherEmail(): void {
    this.emailChecked.set(false);
    this.form.controls.password.reset('');
    this.error.set(null);
  }

  private discover(): void {
    this.loading.set(true);
    this.error.set(null);
    this.auth.discoverOidc(this.form.value.email!).subscribe({
      next: res => {
        if (res.provider) { this.signInWithOidc(res.provider); return; }
        this.loading.set(false);
        this.emailChecked.set(true);
      },
      error: () => { this.loading.set(false); this.emailChecked.set(true); },
    });
  }

  submit(): void {
    this.submitAttempted.set(true);
    if (!this.askPassword()) {
      if (this.form.controls.email.invalid) { this.form.controls.email.markAsTouched(); return; }
      this.submitAttempted.set(false);
      this.discover();
      return;
    }
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.submitAttempted.set(false);
    this.loading.set(true);
    this.error.set(null);
    this.signIn(null);
  }

  /**
   * Q20-T3: a `429` may mean this address is being asked for a challenge
   * after a password spray. When proof-of-work is the challenge in force the
   * server hands one out; it is solved in a Web Worker and the sign-in is
   * sent once more with the answer. Otherwise the `429` is shown as is.
   */
  private answerChallenge(err: ApiError): void {
    this.auth.getPowChallenge().subscribe({
      next: challenge => {
        this.error.set(this.lang.translate('xrmLogin.checkingBrowser'));
        this.solveInWorker(challenge.nonce, challenge.difficulty).then(
          answer => { this.error.set(null); this.signIn(`${challenge.challenge}:${answer}`); },
          () => { this.loading.set(false); this.error.set(this.lang.errorText(err)); },
        );
      },
      error: () => { this.loading.set(false); this.error.set(this.lang.errorText(err)); },
    });
  }

  private solveInWorker(nonce: string, difficulty: number): Promise<string> {
    if (typeof Worker === 'undefined') return solvePow(nonce, difficulty);
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./pow.worker', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<{ answer: string | null }>) => {
        worker.terminate();
        if (data.answer) resolve(data.answer); else reject(new Error('unsolved'));
      };
      worker.onerror = event => { worker.terminate(); reject(event); };
      worker.postMessage({ nonce, difficulty });
    });
  }

  private signIn(captchaToken: string | null): void {
    const { email, password } = this.form.value;
    this.auth.login({ email: email!, password: password!, captcha_token: captchaToken }).subscribe({
      next: res => {
        if (!isMfaChallenge(res)) {
          this.goHome();
          return;
        }
        this.pendingToken = res.pending_token;
        if (res.mfa === 'required') {
          this.loading.set(false);
          this.rememberAllowed.set(res.remember_device === true);
          this.passkeyOffered.set(res.passkey === true && this.passkeysSupported);
          this.stage.set('mfa-code');
          return;
        }
        // Q5-T10: within the grace period the person may set it up now or later.
        if (res.grace_until && Date.parse(res.grace_until) > Date.now()) {
          this.loading.set(false);
          this.graceUntil.set(res.grace_until);
          this.stage.set('mfa-grace');
          return;
        }
        // 'enrollment_required' — mfa_policy=required and this account isn't
        // enrolled yet; start forced enrollment before any session exists.
        this.auth.startMfaEnrollment({ pending_token: res.pending_token }).subscribe({
          next: info => {
            this.loading.set(false);
            this.enrollInfo.set(info);
            this.stage.set('mfa-enroll');
          },
          error: (err: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(err)); },
        });
      },
      error: (err: ApiError) => {
        if (err.status === 429 && captchaToken === null) {
          this.answerChallenge(err);
          return;
        }
        this.loading.set(false);
        this.error.set(err.status === 401 ? this.lang.translate('xrmLogin.invalidCredentials') : this.lang.errorText(err));
      },
    });
  }

  submitMfaCode(): void {
    this.submitAttempted.set(true);
    if (this.codeForm.invalid) { this.codeForm.markAllAsTouched(); return; }
    this.submitAttempted.set(false);
    this.loading.set(true);
    this.error.set(null);

    const code = asciiDigits(this.codeForm.value.code!.trim());
    const remember = this.rememberAllowed() && this.rememberDevice();
    const req$ = this.useRecoveryCode()
      ? this.auth.verifyMfaRecovery({ pending_token: this.pendingToken, code })
      : this.auth.verifyMfa({ pending_token: this.pendingToken, code, ...(remember ? { remember: true } : {}) });

    req$.subscribe({
      next: () => this.goHome(),
      error: (err: ApiError) => {
        this.loading.set(false);
        this.error.set(err.status === 401 ? this.lang.translate('xrmLogin.invalidCode') : this.lang.errorText(err));
      },
    });
  }

  /**
   * Q6-T2: a passkey alone. A role must allow it (403 says so); a cancelled
   * browser prompt leaves the page as it was.
   */
  signInWithPasskey(): void {
    this.loading.set(true);
    this.error.set(null);
    this.auth.signInWithPasskey().subscribe({
      next: () => this.goHome(),
      error: (err: unknown) => this.passkeyFailed(err),
    });
  }

  /** Q6-T2: the person's passkey as the second factor. */
  useMfaPasskey(): void {
    this.loading.set(true);
    this.error.set(null);
    const remember = this.rememberAllowed() && this.rememberDevice();
    this.auth.verifyMfaPasskey(this.pendingToken, remember).subscribe({
      next: () => this.goHome(),
      error: (err: unknown) => this.passkeyFailed(err),
    });
  }

  private passkeyFailed(err: unknown): void {
    this.loading.set(false);
    if (isPasskeyCancelled(err)) return;
    const api = err as ApiError;
    if (api?.status === 403) {
      this.error.set(this.lang.translate('xrmLogin.passkeyNotAllowed'));
    } else if (api?.status === 401 || !api?.kind) {
      this.error.set(this.lang.translate('xrmLogin.passkeyFailed'));
    } else {
      this.error.set(this.lang.errorText(api));
    }
  }

  submitEnrollConfirm(): void {
    this.submitAttempted.set(true);
    if (this.codeForm.invalid) { this.codeForm.markAllAsTouched(); return; }
    this.submitAttempted.set(false);
    this.loading.set(true);
    this.error.set(null);

    const code = asciiDigits(this.codeForm.value.code!.trim());
    this.auth.confirmMfaEnrollment({ pending_token: this.pendingToken, code }).subscribe({
      next:  res => { this.loading.set(false); this.recoveryCodes.set(res.recovery_codes); },
      error: (err: ApiError) => {
        this.loading.set(false);
        this.error.set(err.status === 401 ? this.lang.translate('xrmLogin.invalidCode') : this.lang.errorText(err));
      },
    });
  }

  onRemember(event: Event): void {
    this.rememberDevice.set((event.target as HTMLInputElement).checked);
  }

  laterLabel(): string {
    return this.lang.translate('xrmLogin.later', { days: this.graceDaysLeft() });
  }

  /** Q5-T10: enrol now, from the grace prompt. */
  setUpNow(): void {
    this.loading.set(true);
    this.error.set(null);
    this.auth.startMfaEnrollment({ pending_token: this.pendingToken }).subscribe({
      next: info => {
        this.loading.set(false);
        this.enrollInfo.set(info);
        this.stage.set('mfa-enroll');
      },
      error: (err: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(err)); },
    });
  }

  /** Q5-T10: put enrolling off and sign in. */
  later(): void {
    this.loading.set(true);
    this.error.set(null);
    this.auth.postponeMfa(this.pendingToken).subscribe({
      next: () => this.goHome(),
      error: (err: ApiError) => { this.loading.set(false); this.error.set(this.lang.errorText(err)); },
    });
  }

  toggleRecoveryCode(): void {
    this.useRecoveryCode.update(v => !v);
    this.codeForm.reset();
    this.submitAttempted.set(false);
    this.error.set(null);
  }

  startOver(): void {
    this.pendingToken = '';
    this.useRecoveryCode.set(false);
    this.passkeyOffered.set(false);
    this.submitAttempted.set(false);
    this.error.set(null);
    this.codeForm.reset();
    this.form.reset();
    this.stage.set('credentials');
  }

  continueToDashboard(): void {
    this.goHome();
  }

  /** NGB-1.3 / OD-5: a deep link survives sign-in, but only as a same-origin path. */
  private goHome(): void {
    this.router.navigateByUrl(consumeReturnUrl(this.route, '/xrm/dashboard'));
  }
}
