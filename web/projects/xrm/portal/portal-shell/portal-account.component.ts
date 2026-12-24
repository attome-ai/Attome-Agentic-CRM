import { ChangeDetectionStrategy, Component, booleanAttribute, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

import { PortalSiteService } from './portal-site.service';

/** The password policy the server holds an account to (`attome_auth::password::validate_policy`). */
const SHORTEST_PASSWORD = 12;

/** Asks for a link to a new password (`/p/:keyword/forgot-password`). */
@Component({
  selector: 'xrm-portal-forgot-password',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PublicPageComponent, RouterLink, TranslatePipe],
  host: { 'data-testid': 'portal-forgot-password' },
  template: `
    <base-public-page>
      @if (sent()) {
        <h1 class="page-title">{{ 'forgotPassword.sentTitle' | translate }}</h1>
        <p class="page-lead" role="status">{{ 'forgotPassword.sentBody' | translate }}</p>
      } @else {
        <h1 class="page-title">{{ 'forgotPassword.title' | translate }}</h1>
        <p class="page-lead">{{ 'forgotPassword.subtitle' | translate }}</p>
        <form class="public-form" (submit)="$event.preventDefault(); send()">
          <div class="field">
            <label for="pw-email">{{ 'forgotPassword.emailLabel' | translate }}</label>
            <input id="pw-email" type="email" autocomplete="email" dir="ltr" required [value]="email()" (input)="email.set($any($event.target).value)" />
          </div>
          @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
          <button type="submit" class="btn-primary" [disabled]="busy()" data-send-link>{{ (busy() ? 'forgotPassword.sending' : 'forgotPassword.submit') | translate }}</button>
        </form>
      }
      <p class="public-note"><a class="btn-link" [routerLink]="['/p', keyword(), 'login']">{{ 'forgotPassword.back' | translate }}</a></p>
    </base-public-page>
  `,
})
export class PortalForgotPasswordComponent {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);

  readonly keyword = input.required<string>();
  readonly email = signal('');
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);

  protected send(): void {
    const email = this.email().trim();
    if (!email || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.site.askForPassword(this.keyword(), email).subscribe({
      next: () => this.sent.set(true),
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}

/**
 * Chooses a password from an emailed link: after "forgot it"
 * (`/p/:keyword/reset-password`), or for the account somebody was invited to
 * (`/p/:keyword/accept-invitation`).
 */
@Component({
  selector: 'xrm-portal-new-password',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PublicPageComponent, RouterLink, TranslatePipe],
  host: { 'data-testid': 'portal-new-password' },
  template: `
    <base-public-page>
      @if (done()) {
        <h1 class="page-title">{{ (invited() ? 'portalSite.accountReady' : 'resetPassword.doneTitle') | translate }}</h1>
        <p class="page-lead" role="status">{{ 'resetPassword.doneBody' | translate }}</p>
        <div class="public-form"><a class="btn-primary" [routerLink]="['/p', keyword(), 'login']" data-to-sign-in>{{ 'resetPassword.signInLink' | translate }}</a></div>
      } @else {
        <h1 class="page-title">{{ (invited() ? 'portalSite.invited' : 'resetPassword.title') | translate }}</h1>
        <p class="page-lead">{{ (invited() ? 'portalSite.invitedLead' : 'resetPassword.subtitle') | translate }}</p>
        <form class="public-form" (submit)="$event.preventDefault(); save()">
          <div class="field">
            <label for="pw-new">{{ 'resetPassword.passwordLabel' | translate }}</label>
            <input id="pw-new" type="password" autocomplete="new-password" dir="ltr" required aria-describedby="pw-hint"
                   [attr.minlength]="shortest" [value]="password()" (input)="password.set($any($event.target).value)" />
            <span class="hint" id="pw-hint">{{ 'resetPassword.minLength' | translate: { count: shortest } }}</span>
          </div>
          <div class="field">
            <label for="pw-again">{{ 'resetPassword.confirmLabel' | translate }}</label>
            <input id="pw-again" type="password" autocomplete="new-password" dir="ltr" required
                   [attr.minlength]="shortest" [value]="again()" (input)="again.set($any($event.target).value)" />
          </div>
          @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
          <button type="submit" class="btn-primary" [disabled]="busy()" data-save-password>{{ (busy() ? 'portalSite.saving' : 'portalSite.savePassword') | translate }}</button>
        </form>
        <p class="public-note"><a class="btn-link" [routerLink]="['/p', keyword(), 'login']">{{ 'resetPassword.back' | translate }}</a></p>
      }
    </base-public-page>
  `,
})
export class PortalNewPasswordComponent {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);
  private readonly token = inject(ActivatedRoute).snapshot.queryParamMap.get('token');

  readonly keyword = input.required<string>();
  /** The link came with an invitation (route data). */
  readonly invited = input(false, { transform: booleanAttribute });

  protected readonly shortest = SHORTEST_PASSWORD;
  readonly password = signal('');
  readonly again = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);

  protected save(): void {
    if (this.busy()) return;
    const { token } = this;
    if (!token) return this.refuse();
    if (this.password().length < SHORTEST_PASSWORD) {
      this.error.set(this.lang.translate('resetPassword.minLength', { count: SHORTEST_PASSWORD }));
      return;
    }
    if (this.password() !== this.again()) {
      this.error.set(this.lang.translate('resetPassword.mismatch'));
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.site.choosePassword(this.keyword(), token, this.password(), this.invited()).subscribe({
      next: () => this.done.set(true),
      error: (e: ApiError) => {
        this.busy.set(false);
        // Only the server's words tell a link that is over from a password it will not have.
        if (e.status === 401 || (e.status === 422 && /\blink\b/i.test(e.message))) this.refuse();
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  private refuse(): void {
    this.error.set(this.lang.translate(this.invited() ? 'portalSite.invitationOver' : 'resetPassword.invalidLink'));
  }
}

/**
 * Confirms the address an emailed link was sent to: of an account somebody
 * just opened (`/p/:keyword/verify-signup`), or one added to an account
 * (`/p/:keyword/verify-email`).
 */
@Component({
  selector: 'xrm-portal-confirm-email',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, RouterLink, TranslatePipe],
  host: { 'data-testid': 'portal-confirm-email' },
  template: `
    <base-public-page>
      @switch (state()) {
        @case ('asking') {
          <h1 class="page-title">{{ 'verifyEmail.verifying' | translate }}</h1>
          <base-message kind="loading" [rows]="2" />
        }
        @case ('done') {
          <h1 class="page-title">{{ (signup() ? 'portalSite.accountReady' : 'verifyEmail.doneTitle') | translate }}</h1>
          <p class="page-lead" role="status">{{ (signup() ? 'portalSite.accountReadyLead' : 'verifyEmail.doneBody') | translate }}</p>
          <div class="public-form"><a class="btn-primary" [routerLink]="['/p', keyword(), 'login']" data-to-sign-in>{{ 'verifyEmail.signInLink' | translate }}</a></div>
        }
        @case ('over') {
          <h1 class="page-title">{{ 'verifyEmail.failedTitle' | translate }}</h1>
          <p class="page-lead" role="alert">{{ 'portalSite.linkOver' | translate }}</p>
          <p class="public-note"><a class="btn-link" [routerLink]="['/p', keyword(), 'login']">{{ 'verifyEmail.back' | translate }}</a></p>
        }
        @default { <base-message kind="error" [text]="state()" (retry)="ask()" /> }
      }
    </base-public-page>
  `,
})
export class PortalConfirmEmailComponent {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);
  private readonly token = inject(ActivatedRoute).snapshot.queryParamMap.get('token');

  readonly keyword = input.required<string>();
  /** The link opens a new account (route data). */
  readonly signup = input(false, { transform: booleanAttribute });

  /** How far it got; anything else is what went wrong, in words. */
  protected readonly state = signal<string>('asking');

  constructor() {
    effect(() => {
      this.keyword();
      untracked(() => this.ask());
    });
  }

  protected ask(): void {
    if (!this.token) return this.state.set('over');
    this.state.set('asking');
    this.site.confirmEmail(this.keyword(), this.token, this.signup()).subscribe({
      next: () => this.state.set('done'),
      error: (e: ApiError) => this.state.set([401, 409, 422].includes(e.status) ? 'over' : this.lang.errorText(e)),
    });
  }
}
