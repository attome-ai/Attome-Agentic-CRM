import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe, plainCode } from '@attome/base';
import { QrImageComponent, RecoveryCodesComponent } from '@attome/base/scan';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

import { PortalPending, PortalProvider, PortalSecondStep, PortalSiteService, wayBack } from './portal-site.service';

/**
 * G12-T1 — the portal's sign-in page (`/p/:keyword/login`); it leads back to
 * the page somebody came for. A provider (D-588) sends them back here when it
 * failed (`?error=oidc`), or when it needs one thing more: the second step's
 * code (`?mfa=`) or the password of the account they already have (`?link=`).
 */
@Component({
  selector: 'xrm-portal-login',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PublicPageComponent, RouterLink, TranslatePipe],
  host: { 'data-testid': 'portal-login' },
  template: `
    <base-public-page>
      <h1 class="page-title">{{ 'portalSite.signIn' | translate }}</h1>
      <p class="page-lead">{{ (linking() ? 'portalSite.linkLead' : needCode() ? 'portalSite.codeLead' : 'portalSite.signInLead') | translate }}</p>
      <form class="public-form" (submit)="$event.preventDefault(); signIn()">
        @if (!needCode() && !linking()) {
          <div class="field">
            <label for="pl-login">{{ 'portalSite.login' | translate }}</label>
            <input id="pl-login" autocomplete="username" dir="ltr" required [value]="login()" (input)="login.set($any($event.target).value)" />
          </div>
        }
        @if (!needCode()) {
          <div class="field">
            <div class="public-label-row">
              <label for="pl-password">{{ 'portalSite.password' | translate }}</label>
              <a class="btn-link" [routerLink]="['/p', keyword(), 'forgot-password']" data-forgot>{{ 'portalSite.forgot' | translate }}</a>
            </div>
            <input id="pl-password" type="password" autocomplete="current-password" dir="ltr" required
                   [value]="password()" (input)="password.set($any($event.target).value)" />
          </div>
        }
        @if (needCode() || linking()) {
          <div class="field">
            <label for="pl-code">{{ 'portalSite.code' | translate }}</label>
            <input id="pl-code" autocomplete="one-time-code" dir="ltr" [required]="needCode()" [value]="code()" (input)="code.set($any($event.target).value)" />
            @if (linking()) { <span class="hint">{{ 'portalSite.linkCode' | translate }}</span> }
          </div>
        }
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        <button type="submit" class="btn-primary" [disabled]="busy() || !ready()" data-sign-in>{{ (busy() ? 'portalSite.signingIn' : 'portalSite.signIn') | translate }}</button>
      </form>
      @if (needCode() || linking()) {
        <div class="public-links"><button type="button" class="btn-link" (click)="startOver()">{{ 'portalSite.backToSignIn' | translate }}</button></div>
      } @else if (providers().length) {
        <p class="public-or">{{ 'portalSite.or' | translate }}</p>
        <div class="public-choices">
          @for (provider of providers(); track provider.key) {
            <a class="btn" [href]="site.startOf(keyword(), provider)" data-provider>{{ 'portalSite.signInWith' | translate: { name: provider.display_name } }}</a>
          }
        </div>
      }
    </base-public-page>
  `,
})
export class PortalLoginComponent {
  protected readonly site = inject(PortalSiteService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly lang = inject(LangService);

  readonly keyword = input.required<string>();

  readonly login = signal('');
  readonly password = signal('');
  readonly code = signal('');
  /** A provider's sign-in that needs one thing more. */
  private readonly pending = signal<PortalPending | null>(null);
  protected readonly linking = computed(() => this.pending()?.kind === 'link');
  /** The password is right, and the account has a second step. */
  readonly needCode = signal(false);
  protected readonly providers = signal<readonly PortalProvider[]>([]);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  protected readonly ready = computed(() => this.needCode() ? !!this.code().trim() : !!this.password() && (this.linking() || !!this.login().trim()));

  constructor() {
    const query = this.route.snapshot.queryParamMap;
    const kind = (['mfa', 'link'] as const).find(each => query.get(each));
    if (kind) {
      this.pending.set({ kind, id: query.get(kind) ?? '' });
      this.needCode.set(kind === 'mfa');
    } else if (query.get('error')) {
      this.error.set(this.lang.translate('portalSite.providerFailed'));
    }
    effect(onCleanup => {
      const asked = this.site.providers(this.keyword()).subscribe({
        next: offered => this.providers.set(offered),
        // The password still works.
        error: () => this.providers.set([]),
      });
      onCleanup(() => asked.unsubscribe());
    });
  }

  signIn(): void {
    if (this.busy() || !this.ready()) return;
    this.busy.set(true);
    this.error.set(null);
    const code = plainCode(this.code());
    const pending = this.pending();
    const call = pending
      ? this.site.finish(this.keyword(), pending, this.password(), code)
      : this.site.login(this.keyword(), this.login().trim(), this.password(), code);
    call.subscribe({
      next: session => void (session?.mfa_enrollment_required
        ? this.site.first('two-step', this.keyword())
        : this.router.navigateByUrl(wayBack(this.route, this.keyword()))),
      error: (e: ApiError) => {
        this.busy.set(false);
        if (pending) {
          // A step works once: whatever went wrong, the sign-in starts again.
          this.startOver();
          this.error.set(e.status === 401 ? this.lang.translate('portalSite.stepFailed') : this.lang.errorText(e));
        } else if (e.code === 'mfa_required' && !this.needCode()) this.needCode.set(true);
        else if (e.status === 401) this.error.set(this.lang.translate(this.needCode() ? 'portalSite.badCode' : 'portalSite.badLogin'));
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  protected startOver(): void {
    this.pending.set(null);
    this.needCode.set(false);
    this.code.set('');
    this.password.set('');
    this.error.set(null);
  }
}

/**
 * The second step a portal asks of an account that has none yet
 * (`/p/:keyword/two-step`): until it is set up, the session opens nothing
 * else. Its recovery codes are shown once.
 */
@Component({
  selector: 'xrm-portal-two-step',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, QrImageComponent, RecoveryCodesComponent, TranslatePipe],
  host: { 'data-testid': 'portal-two-step' },
  template: `
    <base-public-page>
      @if (codes(); as list) {
        <h1 class="page-title">{{ 'portalSite.codesTitle' | translate }}</h1>
        <p class="page-lead">{{ 'portalSite.codesLead' | translate }}</p>
        <div class="public-form">
          <base-recovery-codes [codes]="list" />
          <button type="button" class="btn-primary" (click)="enter()" data-continue>{{ 'portalSite.continue' | translate }}</button>
        </div>
      } @else {
        <h1 class="page-title">{{ 'portalSite.twoStep' | translate }}</h1>
        <p class="page-lead">{{ 'portalSite.twoStepLead' | translate }}</p>
        @if (step(); as info) {
          <form class="public-form" (submit)="$event.preventDefault(); confirm()">
            <div class="public-code">
              <base-qr-image [text]="info.otpauth_uri" />
              <code dir="ltr">{{ info.secret }}</code>
              <a class="btn-link" [href]="info.otpauth_uri">{{ 'portalSite.openApp' | translate }}</a>
            </div>
            <div class="field">
              <label for="pt-code">{{ 'portalSite.code' | translate }}</label>
              <input id="pt-code" autocomplete="one-time-code" inputmode="numeric" dir="ltr" required [value]="code()" (input)="code.set($any($event.target).value)" />
            </div>
            @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
            <button type="submit" class="btn-primary" [disabled]="busy() || !code().trim()" data-confirm>{{ 'portalSite.confirm' | translate }}</button>
          </form>
        } @else if (error(); as message) {
          <base-message kind="error" [text]="message" (retry)="start()" />
        } @else {
          <base-message kind="loading" [rows]="4" />
        }
      }
    </base-public-page>
  `,
})
export class PortalTwoStepComponent {
  private readonly site = inject(PortalSiteService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly lang = inject(LangService);

  readonly keyword = input.required<string>();

  protected readonly step = signal<PortalSecondStep | null>(null);
  protected readonly codes = signal<string[] | null>(null);
  readonly code = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      this.keyword();
      untracked(() => this.start());
    });
  }

  protected start(): void {
    this.error.set(null);
    this.site.startSecondStep(this.keyword()).subscribe({
      next: step => this.step.set(step),
      error: (e: ApiError) => this.failed(e),
    });
  }

  protected confirm(): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.site.confirmSecondStep(this.keyword(), plainCode(this.code())).subscribe({
      next: codes => {
        this.busy.set(false);
        this.codes.set(codes);
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        if (e.status === 422) this.error.set(this.lang.translate('portalSite.badCode'));
        else this.failed(e);
      },
    });
  }

  protected enter(): void {
    void this.router.navigateByUrl(wayBack(this.route, this.keyword()));
  }

  private failed(e: ApiError): void {
    if (e.status === 401) void this.site.first('login', this.keyword());
    else this.error.set(this.lang.errorText(e));
  }
}
