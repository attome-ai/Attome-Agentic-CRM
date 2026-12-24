import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe, AuthService, ApiError, LangService } from '@attome/base';
import { PublicPageComponent } from '@attome/base/ui';

@Component({
  selector:   'app-register',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [TranslatePipe, ReactiveFormsModule, RouterLink, PublicPageComponent],
  template: `
    <base-public-page>
      @if (mode() === 'disabled') {
        <h1 class="page-title">{{ 'signInPage.registrationIsClosed' | translate }}</h1>
        <p class="page-lead">{{ 'signInPage.thisDeploymentDoesntAcceptSelfService' | translate }}</p>
      } @else {
        <h1 class="page-title">{{ 'signInPage.createAccount' | translate }}</h1>
        <p class="page-lead">
          {{ mode() === 'invite' ? ('signInPage.finishSettingUpTheAccountYou' | translate) : ('signInPage.createWorkAccount' | translate) }}
        </p>

        <form class="public-form" [formGroup]="form" (ngSubmit)="submit()">
          <div class="field">
            <label for="email">{{ 'signInPage.email' | translate }}</label>
            <input id="email" type="email" formControlName="email" autocomplete="email" dir="ltr" />
          </div>

          <div class="field">
            <label for="password">{{ 'signInPage.password' | translate }}</label>
            <input id="password" type="password" formControlName="password" autocomplete="new-password" dir="ltr" aria-describedby="password-hint" />
            <span class="hint" id="password-hint">{{ 'signInPage.min12Characters' | translate }}</span>
          </div>

          @if (mode() === 'invite') {
            <div class="field">
              <label for="invitation_token">{{ 'signInPage.invitationCode' | translate }}</label>
              <input id="invitation_token" type="text" formControlName="invitation_token" dir="ltr" aria-describedby="invitation-hint" />
              <span class="hint" id="invitation-hint">{{ 'signInPage.pasteTheCodeFromYourInvitation' | translate }}</span>
            </div>
          }

          @if (error()) {
            <p class="notice error-msg" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ error() }}</p>
          }

          <button type="submit" class="btn-primary" [disabled]="loading()">
            {{ loading() ? ('signInPage.creatingAccount' | translate) : ('signInPage.createAccount' | translate) }}
          </button>
        </form>
      }
      <p class="public-note">
        {{ 'signInPage.alreadyHaveAnAccount' | translate }} <a class="btn-link" routerLink="/xrm/login">{{ 'signInPage.signIn' | translate }}</a>
      </p>
    </base-public-page>
  `,
})

export class RegisterComponent implements OnInit {
  private readonly auth   = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route  = inject(ActivatedRoute);
  private readonly fb     = inject(FormBuilder);
  private readonly lang   = inject(LangService);

  readonly loading = signal(false);
  readonly error   = signal<string | null>(null);
  /**
   * P-registration-gating (D-128) — defaults to `'public'` so the form
   * renders immediately rather than flashing "closed" while the config
   * fetch is in flight; corrected as soon as `getRegistrationConfig`
   * resolves. A deployment with registration actually disabled still gets
   * a 403 from the backend on submit even if this briefly showed the form.
   */
  readonly mode = signal<'public' | 'invite' | 'disabled'>('public');

  readonly form = this.fb.group({
    email:            ['', [Validators.required, Validators.email]],
    // Mirrors attome_auth::password::validate_policy (12 characters minimum,
    // 128 bytes maximum). The API is authoritative: it counts bytes, so a
    // multi-byte password under 128 characters can still be rejected there.
    password:         ['', [Validators.required, Validators.minLength(12), Validators.maxLength(128)]],
    invitation_token: [''],
  });

  ngOnInit(): void {
    this.auth.getRegistrationConfig().subscribe({
      next: cfg => {
        this.mode.set(cfg.mode);
        if (cfg.mode === 'invite') {
          const token = this.route.snapshot.queryParamMap.get('invitation_token');
          if (token) this.form.patchValue({ invitation_token: token });
        }
      },
      // Fail open to 'public' on a config-fetch error — worst case the
      // backend still rejects the submit with the real 403; this only
      // controls what the page renders while offline/erroring.
      error: () => this.mode.set('public'),
    });
  }

  submit(): void {
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.loading.set(true);
    this.error.set(null);

    const { email, password, invitation_token } = this.form.value;
    this.auth.register({
      email:    email!,
      password: password!,
      ...(this.mode() === 'invite' && invitation_token ? { invitation_token } : {}),
    }).subscribe({
      next: () => this.router.navigateByUrl('/xrm/dashboard'),
      error: (err: ApiError) => {
        this.loading.set(false);
        this.error.set(
          err.status === 409 ? this.lang.translate('register.emailTaken') :
          err.status === 403 ? this.lang.translate('register.invalidInvitation') :
          err.message,
        );
      },
    });
  }
}
