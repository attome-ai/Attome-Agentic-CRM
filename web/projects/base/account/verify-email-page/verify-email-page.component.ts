import { ChangeDetectionStrategy, Component, ElementRef, inject, input, OnInit, signal, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService, LangService, TranslatePipe } from '@attome/base';
import type { ApiError } from '@attome/base';
import { MessageComponent, PublicPageComponent } from '@attome/base/ui';

/** Confirms the token in the URL on load; when that fails, sends a new link. */
@Component({
  selector: 'base-verify-email-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PublicPageComponent, RouterLink, TranslatePipe],
  templateUrl: './verify-email-page.component.html',
})
export class VerifyEmailPageComponent implements OnInit {
  private readonly auth  = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  readonly lang           = inject(LangService);

  /** NGB-5.1a — bound from the host route's `data` by `withComponentInputBinding()`. */
  readonly backRoute  = input<string>('/login');
  /** NGB-5.1a — the route to offer once the address is verified. */
  readonly loginRoute = input<string>('/login');

  readonly loading = signal(true);
  readonly done    = signal(false);
  readonly error   = signal<string | null>(null);
  /** The link itself is no good, so a new one is offered; otherwise the page only reports what went wrong. */
  readonly badLink = signal(false);

  /** Asking for a new link, once the one in the URL is no good. */
  readonly email   = signal('');
  readonly sending = signal(false);
  readonly sent    = signal(false);

  /** NGB-3.6 — the heading/banner a state change moves focus to. */
  private readonly heading = viewChild<ElementRef<HTMLElement>>('pageHeading');

  ngOnInit(): void {
    const token = this.route.snapshot.queryParamMap.get('token');
    if (!token) {
      this.refuse();
      return;
    }

    this.auth.confirmEmailVerification({ token }).subscribe({
      next: () => {
        this.loading.set(false);
        this.done.set(true);
        this.focusHeading(); // NGB-3.6
      },
      error: (err: ApiError) => {
        if (err.kind === 'unauthorized' || err.kind === 'conflict') {
          this.refuse();
          return;
        }
        this.loading.set(false);
        this.error.set(this.lang.errorText(err)); // NGB-2.3
        this.focusHeading(); // NGB-3.6
      },
    });
  }

  /** The answer is the same for every address, so the page says "if" and not "yes". */
  sendAgain(): void {
    const email = this.email().trim();
    if (!email || this.sending()) return;
    this.sending.set(true);
    this.auth.requestEmailVerification({ email }).subscribe({
      next: () => {
        this.sending.set(false);
        this.sent.set(true);
        this.focusHeading();
      },
      error: (err: ApiError) => {
        this.sending.set(false);
        this.error.set(this.lang.errorText(err));
        this.focusHeading();
      },
    });
  }

  private refuse(): void {
    this.loading.set(false);
    this.badLink.set(true);
    this.error.set(this.lang.translate('verifyEmail.invalidLink'));
    this.focusHeading(); // NGB-3.6
  }

  private focusHeading(): void {
    setTimeout(() => this.heading()?.nativeElement?.focus(), 0);
  }
}
