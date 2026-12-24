import { ChangeDetectionStrategy, Component, OnInit, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { FieldText } from '@attome/xrm/core/entity/data';
import { CellText } from '@attome/xrm/core/entity/list';
import { PORTAL_HOME, PageDataService, PageRuntimeComponent, providePageBlocks } from '@attome/xrm/core/page-runtime';
import type { PageBlock, PageDoc } from '@attome/xrm/core/page-runtime';
import { RecordNames } from '@attome/xrm/core/shipped-names';

import { PortalCreateFormComponent, createOf } from './portal-create-form.component';
import { PortalPageData } from './portal-page-data';
import { PortalSiteService } from './portal-site.service';

/**
 * F8-T10: the store's block kinds a portal page may place
 * (`{type: 'custom', component: 'store.product_grid'}` and so on), each
 * imported from the store entry point only when a page shows it.
 */
export const STORE_PAGE_BLOCKS: readonly PageBlock[] = [
  { component: 'store.product_grid', load: () => import('@attome/xrm/portal/store').then(m => m.StoreProductGridComponent) },
  { component: 'store.product_detail', load: () => import('@attome/xrm/portal/store').then(m => m.StoreProductDetailComponent) },
  { component: 'store.cart', load: () => import('@attome/xrm/portal/store').then(m => m.StoreCartComponent) },
  { component: 'store.checkout', load: () => import('@attome/xrm/portal/store').then(m => m.StoreCheckoutComponent) },
  { component: 'store.order_status', load: () => import('@attome/xrm/portal/store').then(m => m.StoreOrderStatusComponent) },
];

/** The staff's name service is closed to a portal, which learns names with its records: nothing more is known here. */
const NO_OTHER_NAMES: Pick<RecordNames, 'record' | 'type'> = { record: () => null, type: () => null };

/** What a record page offers for replying: the entity a reply is, its lookup to the record, its text field. */
export interface ReplyTarget {
  entity: string;
  lookup: string;
  body: string;
}

/** The reply a page's root asks for (`props.reply`), if it is well formed. Pure. */
export function replyOf(doc: PageDoc | null): ReplyTarget | null {
  const reply = doc?.root?.props?.['reply'] as Partial<ReplyTarget> | undefined;
  if (!reply || typeof reply !== 'object') return null;
  const ok = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(v);
  return ok(reply.entity) && ok(reply.lookup) && ok(reply.body)
    ? { entity: reply.entity, lookup: reply.lookup, body: reply.body }
    : null;
}

/**
 * G12-T1 — one portal page, by name (`/p/:keyword/:page`, the home page at
 * `/p/:keyword`), or a record page with its record (`/p/:keyword/:page/:id`).
 * The page runtime draws it with the portal's data source, so every list,
 * metric and record comes through the portal's record API under the portal
 * user's own plan. A record page whose root asks for replies
 * (`props.reply`) gets a reply box: the reply is a record of that entity
 * naming this one, which the portal plan checks like any write.
 */
@Component({
  selector: 'xrm-portal-page-host',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageRuntimeComponent, PortalCreateFormComponent, TranslatePipe],
  providers: [
    PortalPageData,
    { provide: PageDataService, useExisting: PortalPageData },
    { provide: RecordNames, useValue: NO_OTHER_NAMES },
    FieldText,
    CellText,
    providePageBlocks(STORE_PAGE_BLOCKS),
  ],
  host: { class: 'page-stack' },
  template: `
    @if (doc(); as d) {
      <xrm-page-runtime [page]="d" [entity]="entityName() ?? undefined" [record]="id()" [site]="keyword()" />
      @if (create(); as target) {
        <xrm-portal-create-form [target]="target" (created)="readAgain()" />
      }
      @if (reply() && id()) {
        <form class="card reply" (submit)="$event.preventDefault(); send()" data-testid="portal-reply">
          <label class="field">
            <span>{{ 'portalSite.reply' | translate }}</span>
            <textarea id="pp-reply-text" rows="4" dir="auto" [value]="text()" (input)="write($any($event.target).value)"></textarea>
          </label>
          @if (sent()) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'portalSite.sent' | translate }}</p> }
          @if (refused(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
          <button type="submit" class="btn-primary" [disabled]="busy() || !text().trim()" data-send>{{ (busy() ? 'portalSite.sending' : 'portalSite.send') | translate }}</button>
        </form>
      }
    } @else if (missing()) {
      <div class="card" data-testid="page-missing"><base-message kind="empty" icon="las la-file-alt" [heading]="'portalSite.noPage' | translate" [text]="'portalSite.noPageText' | translate" /></div>
    } @else if (error(); as message) {
      <div class="card"><base-message kind="error" [text]="message" (retry)="load(name())" /></div>
    } @else {
      <div class="card"><base-message kind="loading" [rows]="4" /></div>
    }
  `,
  styles: `
    .reply { max-inline-size: 48rem; }
    .reply .field { margin-block-end: 1rem; }
  `,
})
export class PortalPageHostComponent {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);
  private readonly runtime = viewChild(PageRuntimeComponent);

  /** The page's name; the portal's home page when absent. */
  readonly page = input<string | undefined>(undefined);
  /** A record page's record. */
  readonly id = input<string | undefined>(undefined);

  protected readonly name = computed(() => this.page() ?? PORTAL_HOME);
  protected readonly doc = signal<PageDoc | null>(null);
  protected readonly entityName = signal<string | null>(null);
  /** F8-T10: the portal, for the page's store blocks. */
  protected readonly keyword = this.site.keyword;
  protected readonly reply = computed(() => replyOf(this.doc()));
  /** AC11-T2: what the page offers to create (`props.create`). */
  protected readonly create = computed(() => createOf(this.doc()));
  protected readonly missing = signal(false);
  protected readonly error = signal<string | null>(null);
  readonly text = signal('');
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);
  protected readonly refused = signal<string | null>(null);

  constructor() {
    effect(() => {
      const name = this.name();
      this.keyword();
      untracked(() => this.load(name));
    });
    // What was written for one record is not meant for the next.
    effect(() => {
      this.id();
      untracked(() => this.write(''));
    });
  }

  protected load(name: string): void {
    const keyword = this.keyword();
    if (!keyword) return;
    this.doc.set(null);
    this.missing.set(false);
    this.error.set(null);
    this.site.page(keyword, name).subscribe({
      next: page => {
        if (name !== this.name()) return;
        this.entityName.set(page.entity_name);
        this.doc.set(page.doc);
      },
      error: (e: ApiError) => {
        if (name !== this.name()) return;
        if (e.status === 404) this.missing.set(true);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** Reads the page's records again, so a list shows what was just written. */
  protected readAgain(): void {
    this.runtime()?.again();
  }

  protected write(text: string): void {
    this.text.set(text);
    this.sent.set(false);
    this.refused.set(null);
  }

  send(): void {
    const target = this.reply();
    const id = this.id();
    const keyword = this.keyword();
    if (!target || !id || !keyword || this.busy() || !this.text().trim()) return;
    this.busy.set(true);
    this.refused.set(null);
    this.site.create(keyword, target.entity, { [target.lookup]: id, [target.body]: this.text().trim() }).subscribe({
      next: () => {
        this.busy.set(false);
        this.write('');
        this.sent.set(true);
        this.readAgain();
      },
      error: (e: ApiError) => {
        this.busy.set(false);
        this.refused.set(this.lang.errorText(e));
      },
    });
  }
}

/**
 * G12-T1 — `/p/-/...`: a page's navigate target cannot know the portal's
 * keyword, so it names `-`, and this sends the person to the same path in
 * the portal they are in.
 */
@Component({
  selector: 'xrm-portal-here',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ``,
})
export class PortalHereComponent implements OnInit {
  private readonly site = inject(PortalSiteService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  ngOnInit(): void {
    const keyword = this.site.keyword();
    const rest = this.route.snapshot.url.map(s => s.path);
    void this.router.navigate(keyword ? ['/p', keyword, ...rest] : ['/'], { replaceUrl: true });
  }
}
