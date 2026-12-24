import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { PageTextComponent } from './page-text.component';
import { type PageState, SiteWords, canTake, pageState } from './site-words';
import { type Site, type SitePage, SitesService } from './sites.service';

/** How long until the page looks again while linked files are on their way in, in milliseconds. */
const AGAIN = 8000;

interface Row extends SitePage { state: PageState; note: string }

/** The pages of a site: what each says, where it stands, and taking them into the knowledge base. */
@Component({
  selector: 'xrm-site-pages',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageTextComponent, TranslatePipe],
  template: `
    @if (said(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <base-data-table testId="site-pages" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="reload()" [label]="'webcrawl.pages' | translate"
                     [emptyHeading]="'webcrawl.noPages' | translate" [emptyText]="(running() ? 'webcrawl.running' : 'webcrawl.noPagesText') | translate">
      @if (takes() && ready().length && !chosen().length) {
        <button tableFilter type="button" class="btn" data-choose-ready (click)="picked.set(ids(ready()))">{{ words.count('chooseReady', ready().length) }}</button>
      }
      <ng-template [baseCell]="rows()" column="pick" let-row>
        @if (canTake(row.state)) {
          <input type="checkbox" [attr.data-pick]="row.id" [attr.aria-label]="'webcrawl.pick' | translate: { page: row.title || row.url_path }" [checked]="isPicked(row.id)" (change)="toggle(row.id)" />
        }
      </ng-template>
      <ng-template [baseCell]="rows()" column="title" let-row>
        @if (row.has_text) { <button type="button" class="btn-link" dir="auto" [attr.data-open]="row.id" (click)="open.set(row.id)">{{ row.title || row.url_path }}</button> }
        @else { <span dir="auto">{{ row.title || row.url_path }}</span> }
        @if (row.title) { <small class="muted" dir="ltr">{{ row.url_path }}</small> }
      </ng-template>
    </base-data-table>
    @if (chosen().length) {
      <div class="select-bar" role="group" data-testid="page-bar" [attr.aria-label]="words.count('chosen', chosen().length)">
        <span class="chosen"><strong role="status">{{ words.count('chosen', chosen().length) }}</strong>&ngsp;<button type="button" class="btn-link" data-none (click)="picked.set([])">{{ 'webcrawl.chooseNone' | translate }}</button></span>
        @if (drafts()) { <button type="button" class="btn" data-take [disabled]="busy()" (click)="take(false)">{{ 'webcrawl.asDrafts' | translate }}</button> }
        <button type="button" class="btn btn-primary" data-publish [disabled]="busy()" (click)="take(true)">{{ 'webcrawl.publish' | translate }}</button>
        <span class="hint">{{ 'webcrawl.publishHint' | translate }}</span>
      </div>
    }
    @if (open(); as page) { <xrm-page-text [site]="site()" [page]="page" (closed)="open.set(null)" /> }
  `,
  styles: ':host { display: contents; } small { display: block; } .hint { flex-basis: 100%; }',
})
export class SitePagesComponent {
  private readonly service = inject(SitesService);
  protected readonly words = inject(SiteWords);

  readonly site = input.required<Site>();
  /** May take pages into the knowledge base. */
  readonly mayTake = input(false);
  /** Something about the site is different now. */
  readonly changed = output();

  protected readonly canTake = canTake;
  protected readonly running = computed(() => this.words.isRunning(this.site()));
  protected readonly takes = computed(() => this.mayTake() && !this.site().watch_only);
  private readonly turn = signal(0);
  private readonly siteId = computed(() => this.site().id);
  /** New with every crawl, and with every page a running one finds. */
  private readonly mark = computed(() => { const { status, pages_found, last_crawled_at } = this.site(); return `${status} ${pages_found} ${last_crawled_at}`; });
  protected readonly found = answerTo(() => ({ id: this.siteId(), mark: this.mark(), turn: this.turn() }), ({ id }) => this.service.pages(id));
  protected readonly rows = computed<Row[] | null | undefined>(() => {
    const pages = this.found.value();
    const names = new Map(pages?.map(page => [page.id, page.title || page.url_path]));
    return pages?.map(page => {
      const state = pageState(page, this.site());
      return { ...page, state, note: this.words.pageNote(page, state, names.get(page.alias_of ?? '')) };
    });
  });
  protected readonly ready = computed(() => this.rows()?.filter(({ state }) => state === 'ready') ?? []);

  protected readonly picked = signal<readonly string[]>([]);
  /** The ticked pages that can still be taken in. */
  protected readonly chosen = computed(() => this.rows()?.filter(({ id, state }) => canTake(state) && this.picked().includes(id)) ?? []);
  protected readonly drafts = computed(() => this.chosen().some(({ imported_data_item_ref }) => !imported_data_item_ref));
  protected readonly open = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly said = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<Row>[]>(() => {
    const { words } = this;
    const pick: DataColumn<Row>[] = this.takes() ? [{ key: 'pick', label: words.say('choose') }] : [];
    return [
      ...pick,
      { key: 'title', label: words.say('page'), value: row => row.title || row.url_path, note: row => (row.title ? row.url_path : '') },
      { key: 'language', label: words.say('languageOf'), value: row => words.language(row.language), choose: words.say('allLanguages'), wideOnly: true },
      { key: 'state', label: words.say('state'), kind: 'status', value: row => words.say(`pageState.${row.state}`), tone: row => words.pageTone(row.state), note: row => row.note, choose: words.say('allStates') },
      { key: 'item', label: words.say('item'), value: row => (row.imported_data_item_ref ? words.say('openItem') : null), link: row => (row.imported_data_item_ref ? `/xrm/entity/knowledge_data_item/form?id=${row.imported_data_item_ref}` : null) },
    ];
  });

  constructor() {
    effect(onCleanup => {
      if (!this.rows()?.some(({ state }) => state === 'fileComing') || this.found.loading()) return;
      const timer = setTimeout(() => this.reload(), AGAIN);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected ids(rows: readonly Row[]): string[] { return rows.map(({ id }) => id); }
  protected isPicked(id: string): boolean { return this.picked().includes(id); }
  protected toggle(id: string): void { this.picked.update(all => (all.includes(id) ? all.filter(one => one !== id) : [...all, id])); }

  protected async take(publish: boolean): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.said.set(null);
    this.failed.set(null);
    try {
      this.said.set(this.words.taken(await firstValueFrom(this.service.take(this.siteId(), this.ids(this.chosen()), publish)), publish));
      this.picked.set([]);
    } catch (error) {
      this.failed.set(this.words.refused(error));
    } finally {
      this.busy.set(false);
      this.reload();
      this.changed.emit();
    }
  }
}
