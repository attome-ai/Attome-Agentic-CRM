import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, firstValueFrom } from 'rxjs';

import { NewSiteComponent } from './new-site.component';
import { SiteWords } from './site-words';
import { type Site, SitesService, siteRights } from './sites.service';

/** How long until the page looks again while a site is being read, in milliseconds. */
const AGAIN = 3000;

/** The websites whose pages are read into the knowledge base (docs/web-crawling.md). */
@Component({
  selector: 'xrm-crawled-sites',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, NewSiteComponent, PageHeaderComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'webcrawl.title' | translate" [lead]="'webcrawl.lead' | translate">
        @if (adds() && found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'webcrawl.add' | translate }}</button> }
      </base-page-header>
      @if (off()) { <p class="notice" data-tone="info" data-off><i class="las la-info-circle" aria-hidden="true"></i>{{ 'webcrawl.off' | translate }}</p> }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      <base-data-table testId="sites" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'webcrawl.title' | translate"
                       [emptyHeading]="'webcrawl.none' | translate" [emptyText]="'webcrawl.noneText' | translate">
        <ng-template [baseRowActions]="found.value()" let-row>
          @if (rights.manages()) {
            <button type="button" class="btn btn-sm" [attr.data-read]="row.id" [disabled]="busy() || off() || words.isRunning(row)" (click)="run(service.read(row.id))">{{ 'webcrawl.readAgain' | translate }}</button>
            <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate">
              <a role="menuitem" target="_blank" rel="noopener" [href]="row.url">{{ 'webcrawl.openSite' | translate }}</a>
              <button type="button" role="menuitem" class="danger" [attr.data-stop]="row.id" (click)="stop(row)">{{ 'webcrawl.stop' | translate }}</button>
            </base-menu>
          }
        </ng-template>
        @if (adds()) { <button emptyAction type="button" class="btn btn-primary" data-new (click)="adding.set(true)">{{ 'webcrawl.add' | translate }}</button> }
      </base-data-table>
    </section>
    @if (adding() && status.value(); as limits) { <xrm-new-site [limits]="limits" [connects]="rights.connects()" (saved)="open($event)" (closed)="adding.set(false)" /> }
  `,
})
export class CrawledSitesComponent {
  protected readonly service = inject(SitesService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  protected readonly words = inject(SiteWords);
  protected readonly rights = siteRights();

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.all());
  protected readonly status = answerTo(() => 1, () => this.service.status());
  protected readonly off = computed(() => this.status.value()?.enabled === false);
  protected readonly adds = computed(() => this.rights.manages() && this.status.value()?.enabled === true);
  private readonly running = computed(() => !!this.found.value()?.some(site => this.words.isRunning(site)));

  protected readonly adding = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Site>[]>(() => {
    const { words } = this;
    const address = ({ id }: Site) => `/xrm/admin/webcrawl/sites/${id}`;
    return [
      { key: 'url', label: words.say('site'), value: site => words.address(site.url), link: address, note: site => words.rhythm(site) },
      { key: 'status', label: words.say('state'), kind: 'status', value: site => words.say(`status.${site.status}`), tone: site => words.tone(site), note: site => words.fault(site.last_error) },
      { key: 'last_crawled_at', label: words.say('lastRead'), kind: 'ago' },
      { key: 'pages_found', label: words.say('pages'), kind: 'number' },
      { key: 'pages_imported', label: words.say('takenIn'), kind: 'number' },
      { key: 'to_review', label: words.say('tab.review'), kind: 'number', value: site => site.to_review || null, link: site => (site.to_review ? `${address(site)}?tab=review` : null) },
    ];
  });

  constructor() {
    effect(onCleanup => {
      if (!this.running() || this.found.loading()) return;
      const timer = setTimeout(() => this.reload(), AGAIN);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected open(site: Site): void { void this.router.navigate(['/xrm/admin/webcrawl/sites', site.id]); }

  protected async stop(site: Site): Promise<void> {
    if (await this.words.asksToStop(this.dialogs, site)) await this.run(this.service.remove(site.id));
  }

  protected async run(what: Observable<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      await firstValueFrom(what, { defaultValue: null });
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
      this.reload();
    }
  }
}
