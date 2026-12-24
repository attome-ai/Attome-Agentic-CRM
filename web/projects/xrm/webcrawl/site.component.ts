import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, PageHeaderComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, firstValueFrom } from 'rxjs';

import { SiteCrawlsComponent } from './site-crawls.component';
import { SitePagesComponent } from './site-pages.component';
import { SiteReviewComponent } from './site-review.component';
import { SiteSettingsComponent } from './site-settings.component';
import { SiteWords } from './site-words';
import { SitesService, siteRights } from './sites.service';

const TABS = ['pages', 'review', 'crawls', 'settings'] as const;
/** How long until the page looks again while the site is being read, in milliseconds. */
const AGAIN = 3000;
/** Reasons the settings can do something about. */
const SETTLED_THERE = ['credential', 'no_right', 'private_address'];

/** One crawled site: its pages, what changed on them, its crawls and its settings. The open tab stands in the address. */
@Component({
  selector: 'xrm-crawled-site',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, MessageComponent, PageHeaderComponent, SiteCrawlsComponent, SitePagesComponent, SiteReviewComponent, SiteSettingsComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="site() ? words.address(site()!.url) : ('webcrawl.one' | translate)" [lead]="lead()" [crumb]="'webcrawl.title' | translate" crumbLink="/xrm/admin/webcrawl/sites">
        @if (site(); as one) { <base-status titleNote [label]="words.say('status.' + one.status)" [tone]="words.tone(one)" /> }
        @if (site(); as one) {
          @if (rights.manages()) { <button type="button" class="btn" data-read [disabled]="busy() || off() || running()" (click)="run(service.read(one.id))">{{ 'webcrawl.readAgain' | translate }}</button> }
          <base-menu iconOnly icon="las la-ellipsis-h" testId="site-more" [label]="'ui.moreActions' | translate">
            <a role="menuitem" target="_blank" rel="noopener" [href]="one.url">{{ 'webcrawl.openSite' | translate }}</a>
            @if (rights.manages()) { <button type="button" role="menuitem" class="danger" data-stop (click)="stop()">{{ 'webcrawl.stop' | translate }}</button> }
          </base-menu>
        }
      </base-page-header>
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      @if (missing()) {
        <div class="card"><base-message kind="empty" icon="las la-globe" [heading]="'webcrawl.missing' | translate" /></div>
      } @else if (found.error(); as text) {
        <base-message kind="error" [text]="text" (retry)="reload()" />
      } @else if (site(); as one) {
        @if (off()) { <p class="notice" data-tone="info" data-off><i class="las la-info-circle" aria-hidden="true"></i>{{ 'webcrawl.off' | translate }}</p> }
        @if (running()) {
          <p class="notice" data-tone="info" role="status" data-running><i class="las la-circle-notch spin" aria-hidden="true"></i>{{ 'webcrawl.running' | translate }}</p>
        } @else if (words.fault(one.last_error); as why) {
          <p class="notice" [attr.data-tone]="one.status === 'failed' ? 'danger' : 'warning'" data-fault><i class="las la-exclamation-triangle" aria-hidden="true"></i><span>{{ why }}</span>
            @if (settles() && shown() !== 'settings') { <button type="button" class="btn-link" (click)="go('settings')">{{ 'webcrawl.tab.settings' | translate }}</button> }</p>
        }
        <div role="tablist" [attr.aria-label]="words.address(one.url)">
          @for (tab of tabs(); track tab) {
            <button type="button" role="tab" [id]="'site-tab-' + tab" aria-controls="site-panel" [attr.aria-selected]="shown() === tab" [attr.data-tab]="tab" (click)="go(tab)">{{ words.say('tab.' + tab) }}@if (counts()[tab]; as count) {&ngsp;<span class="count">{{ count }}</span>}</button>
          }
        </div>
        <div role="tabpanel" id="site-panel" class="page-stack" [attr.aria-labelledby]="'site-tab-' + shown()">
          @switch (shown()) {
            @case ('review') { <xrm-site-review [site]="one" [mayTake]="rights.takesIn()" (changed)="reload()" /> }
            @case ('crawls') { <xrm-site-crawls [site]="one" /> }
            @case ('settings') { <xrm-site-settings [site]="one" [connects]="rights.connects()" (changed)="reload()" /> }
            @default { <xrm-site-pages [site]="one" [mayTake]="rights.takesIn()" (changed)="reload()" /> }
          }
        </div>
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class CrawledSiteComponent {
  protected readonly service = inject(SitesService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(SiteWords);
  protected readonly rights = siteRights();

  readonly id = input.required<string>();
  /** Stands in the address. */
  readonly tab = input<string>();

  protected readonly tabs = computed(() => TABS.filter(tab => tab !== 'settings' || this.rights.manages()));
  protected readonly shown = computed(() => this.tabs().find(tab => tab === this.tab()) ?? 'pages');

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.get(id));
  protected readonly site = computed(() => { const site = this.found.value(); return site?.id === this.id() ? site : null; });
  protected readonly missing = computed(() => this.found.problem()?.kind === 'not_found');
  private readonly status = answerTo(() => 1, () => this.service.status());
  protected readonly off = computed(() => this.status.value()?.enabled === false);
  protected readonly running = computed(() => { const site = this.site(); return !!site && this.words.isRunning(site); });
  protected readonly settles = computed(() => this.rights.manages() && SETTLED_THERE.includes(this.site()?.last_error ?? ''));
  protected readonly lead = computed(() => {
    const site = this.site();
    if (!site) return '';
    const read = site.last_crawled_at ? this.words.say('readWhen', { when: this.format.ago(site.last_crawled_at) }) : '';
    return [`${this.words.rhythm(site)}.`, read].filter(Boolean).join(' ');
  });
  protected readonly counts = computed<Partial<Record<(typeof TABS)[number], string>>>(() => {
    const count = (many = 0) => (many ? this.format.number(many) : '');
    return { pages: count(this.site()?.pages_found), review: count(this.site()?.to_review) };
  });

  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  constructor() {
    effect(onCleanup => {
      if (!this.running() || this.found.loading()) return;
      const timer = setTimeout(() => this.reload(), AGAIN);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected go(tab: (typeof TABS)[number]): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'pages' ? null : tab }, queryParamsHandling: 'merge' });
  }

  protected async stop(): Promise<void> {
    const site = this.site();
    if (site && await this.words.asksToStop(this.dialogs, site) && await this.run(this.service.remove(site.id))) await this.router.navigateByUrl('/xrm/admin/webcrawl/sites');
  }

  protected async run(what: Observable<unknown>): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(what, { defaultValue: null });
      return true;
    } catch (error) {
      this.failed.set(this.words.refused(error));
      return false;
    } finally {
      this.busy.set(false);
      this.reload();
    }
  }
}
