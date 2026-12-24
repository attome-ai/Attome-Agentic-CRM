import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ApiError, BrandService, LangService, TranslatePipe, initialsOf } from '@attome/base';
import { MenuComponent, MessageComponent } from '@attome/base/ui';
import { PORTAL_HOME, PORTAL_PATHS, PORTAL_PLACES } from '@attome/xrm/core/page-runtime';

import { PortalMe, PortalPageSummary, PortalSiteService } from './portal-site.service';

/** The navigation entries for `pages`: every page but record pages, home first, the portal's own places last. Pure. */
export function navigation(pages: readonly PortalPageSummary[]): PortalPageSummary[] {
  const shown = pages.filter(p => p.page_type in PORTAL_PLACES || (p.page_type !== 'record' && !PORTAL_PATHS.has(p.name)));
  return [...shown].sort((a, b) => (a.name === PORTAL_HOME ? -1 : b.name === PORTAL_HOME ? 1 : 0));
}

/**
 * G12-T1 — a web portal for its signed-in users, at `/p/:keyword`: the
 * portal's pages (T2 page definitions with a portal audience, shipped by
 * packs such as customer-service's home, my cases, case, knowledge and
 * services pages), its shop and community, the person's profile, terms and
 * data, in Arabic or English. Every call goes through the portal's own API,
 * never the staff one. Without a session the pages for everybody (audience
 * `public`) are open, and any other asks to sign in first; an account that
 * still needs a second step sets it up first, and one whose consent to the
 * portal's current terms is missing gives it first.
 */
@Component({
  selector: 'xrm-portal-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, MessageComponent, RouterLink, RouterLinkActive, RouterOutlet, TranslatePipe],
  host: { 'data-testid': 'portal-shell' },
  template: `
    <header>
      <div class="bar">
        <a class="public-brand" [routerLink]="['/p', keyword()]" [attr.aria-label]="'portalSite.title' | translate">
          @if (brand.logo(); as src) { <img class="public-logo" [src]="src" alt="" /> }
          @else { <span class="public-mark" aria-hidden="true">{{ initials() }}</span> }
          <span class="public-name">{{ brand.name() }}</span>
        </a>
        <button type="button" class="btn btn-sm" [attr.lang]="other().code" (click)="lang.set(other().code)" data-lang>{{ other().name }}</button>
        @if (me(); as person) {
          <base-menu icon="las la-user-circle" buttonClass="btn btn-sm" testId="portal-person" [label]="person.name">
            <a role="menuitem" [routerLink]="['/p', keyword(), 'profile']"><i class="las la-user" aria-hidden="true"></i>{{ 'portalSite.profile' | translate }}</a>
            <a role="menuitem" [routerLink]="['/p', keyword(), 'privacy']"><i class="las la-user-lock" aria-hidden="true"></i>{{ 'portalSite.privacy' | translate }}</a>
            <button type="button" role="menuitem" (click)="signOut()" data-sign-out><i class="las la-power-off" aria-hidden="true"></i>{{ 'portalSite.signOut' | translate }}</button>
          </base-menu>
        } @else if (site.guest() && known()) {
          <button type="button" class="btn btn-sm" (click)="site.first('login')" data-to-sign-in><i class="las la-user-circle" aria-hidden="true"></i>{{ 'portalSite.signIn' | translate }}</button>
        }
      </div>
      @if (nav().length) {
        <nav [attr.aria-label]="'portalSite.navigation' | translate">
          @for (p of nav(); track p.name) {
            <a [routerLink]="p.name === home ? ['/p', keyword()] : ['/p', keyword(), p.name]" routerLinkActive="here" ariaCurrentWhenActive="page"
               [routerLinkActiveOptions]="{ exact: p.name === home }" [attr.data-page]="p.name">{{ titleOf(p) }}</a>
          }
        </nav>
      }
    </header>
    <main>
      @if (missing()) {
        <div class="card" data-testid="portal-missing"><base-message kind="empty" icon="las la-globe" [heading]="'portalSite.noPortal' | translate" [text]="'portalSite.noPortalText' | translate" /></div>
      } @else if (error(); as message) {
        <div class="card"><base-message kind="error" [text]="message" (retry)="refresh(keyword())" /></div>
      } @else if (known()) {
        <router-outlet />
      } @else {
        <div class="card"><base-message kind="loading" [rows]="4" /></div>
      }
    </main>
  `,
  styles: `
    :host { display: block; min-block-size: 100vh; background: var(--color-bg); color: var(--color-text-primary); --control-height: 2.75rem; --control-height-small: 2.5rem; }
    header { background: var(--color-bg-alt); border-block-end: 1px solid var(--color-border); }
    .bar, nav, main { max-inline-size: 72rem; margin-inline: auto; padding-inline: 1.5rem; }
    .bar { display: flex; align-items: center; gap: .5rem; padding-block: .75rem; }
    .public-brand { margin-inline-end: auto; color: inherit; text-decoration: none; }
    nav { display: flex; gap: 1.5rem; overflow-x: auto; }
    nav a { padding-block: .75rem; border-block-end: 2px solid transparent; color: var(--color-text-secondary); text-decoration: none; white-space: nowrap; }
    nav a:hover { color: var(--color-text-primary); }
    nav a.here { border-color: var(--color-accent); color: var(--color-text-primary); font-weight: 600; }
    main { padding-block: 1.5rem 3rem; }
    @media (max-width: 720px) {
      .bar, nav, main { padding-inline: 1rem; }
      .public-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    }
  `,
})
export class PortalShellComponent {
  protected readonly lang = inject(LangService);
  protected readonly brand = inject(BrandService);
  protected readonly site = inject(PortalSiteService);
  private readonly router = inject(Router);

  /** The portal's keyword (route parameter). */
  readonly keyword = input.required<string>();

  protected readonly home = PORTAL_HOME;
  protected readonly me = signal<PortalMe | null>(null);
  private readonly pages = signal<PortalPageSummary[]>([]);
  protected readonly nav = computed(() => navigation(this.pages()));
  /** Who it is, if anybody, and what they accepted is known, so a page may ask for its data. */
  protected readonly known = signal(false);
  protected readonly missing = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly initials = computed(() => initialsOf(this.brand.name()));
  /** The language the portal is not shown in. */
  protected readonly other = computed(() => this.lang.current() === 'ar' ? { code: 'en', name: 'English' } : { code: 'ar', name: 'العربية' });

  constructor() {
    // A new portal, or an accepted consent: read the session again.
    effect(() => {
      const keyword = this.keyword();
      this.site.changed();
      untracked(() => {
        if (this.site.keyword() !== keyword) this.known.set(false);
        this.site.keyword.set(keyword);
        this.refresh(keyword);
      });
    });
  }

  /** Reads the session; whoever still has something to do first is sent there. */
  protected refresh(keyword: string): void {
    this.missing.set(false);
    this.error.set(null);
    this.site.session(keyword).subscribe({
      next: person => {
        this.me.set(person);
        this.site.guest.set(false);
        this.site.consent(keyword).subscribe({
          next: consent => {
            if (consent.accepted) {
              this.known.set(true);
              this.loadPages(keyword);
            } else void this.site.first('consent').then(() => this.known.set(true));
          },
          error: (e: ApiError) => this.failed(e),
        });
      },
      error: (e: ApiError) => {
        this.me.set(null);
        // The session holds, and only a second step is missing.
        if (e.status === 403) void this.site.first('two-step');
        else if (e.status === 401) this.loadPages(keyword, true);
        else if (e.status === 404) this.missing.set(true);
        else this.failed(e);
      },
    });
  }

  /** The pages for the navigation. A guest stays when there is one for everybody, and signs in otherwise. */
  private loadPages(keyword: string, guest = false): void {
    this.site.pages(keyword).subscribe({
      next: pages => {
        this.pages.set(pages);
        if (!guest) return;
        this.site.guest.set(true);
        if (pages.length) this.known.set(true);
        else void this.site.first('login');
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  protected titleOf(page: PortalPageSummary): string {
    if (page.page_type in PORTAL_PLACES) return this.lang.translate(PORTAL_PLACES[page.page_type]);
    return (this.lang.isRtl() ? page.title_ar ?? page.title_en : page.title_en ?? page.title_ar) ?? page.name;
  }

  protected signOut(): void {
    this.site.logout(this.keyword()).subscribe({
      next: () => {
        this.me.set(null);
        this.pages.set([]);
        void this.router.navigate(['/p', this.keyword(), 'login']);
      },
      error: (e: ApiError) => this.failed(e),
    });
  }

  private failed(e: ApiError): void {
    this.error.set(this.lang.errorText(e));
  }
}
