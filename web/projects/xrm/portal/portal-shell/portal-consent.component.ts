import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';

import { type PortalConsent, PortalSiteService, wayBack } from './portal-site.service';

/** G12-T1 — accepting the portal's current terms and privacy notice (`/p/:keyword/consent`), then on to the page somebody came for. */
@Component({
  selector: 'xrm-portal-consent',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  host: { class: 'page-stack', 'data-testid': 'portal-consent' },
  template: `
    @if (consent(); as c) {
      <base-page-header [heading]="'portalSite.consent' | translate" />
      <section class="card">
        @if (c.accepted) {
          <p role="status">{{ 'portalSite.consentAccepted' | translate }}</p>
        } @else {
          <p>{{ asks() }}</p>
          @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
          <button type="button" class="btn-primary" (click)="accept(c)" [disabled]="busy()" data-accept>{{ 'portalSite.accept' | translate }}</button>
        }
      </section>
    } @else if (error(); as message) {
      <div class="card"><base-message kind="error" [text]="message" (retry)="ngOnInit()" /></div>
    } @else {
      <div class="card"><base-message kind="loading" [rows]="2" /></div>
    }
  `,
  styles: `.card { max-inline-size: 36rem; }`,
})
export class PortalConsentComponent implements OnInit {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly consent = signal<PortalConsent | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** What there is to accept: a portal may have terms, a privacy notice, or both. */
  protected readonly asks = computed(() => {
    const { terms_version: terms, privacy_version: privacy } = this.consent() ?? {};
    const what = terms && privacy ? 'consentAsk' : terms ? 'consentAskTerms' : 'consentAskPrivacy';
    return this.lang.translate(`portalSite.${what}`, { terms: terms ?? '', privacy: privacy ?? '' });
  });

  ngOnInit(): void {
    const keyword = this.site.keyword();
    if (!keyword) return;
    this.error.set(null);
    this.site.consent(keyword).subscribe({
      next: c => this.consent.set(c),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }

  protected accept(consent: PortalConsent): void {
    const keyword = this.site.keyword();
    if (!keyword || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.site.acceptConsent(keyword, consent).subscribe({
      next: () => {
        this.busy.set(false);
        this.consent.set({ ...consent, accepted: true });
        this.site.changed.update(n => n + 1);
        void this.router.navigateByUrl(wayBack(this.route, keyword));
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.error.set(this.lang.errorText(e));
      },
    });
  }
}
