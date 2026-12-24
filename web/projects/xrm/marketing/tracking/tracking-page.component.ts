import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ATTOME_CONFIG, ApiError, LangService, LocalNumberPipe, TranslatePipe } from '@attome/base';
import { DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { catchError, of } from 'rxjs';

import { LiveVisitor, ReportRow, TrackedSite, TrackingReport, TrackingService } from './tracking.service';

/** The snippet that loads the tracking script for `siteKey` from `base`. Pure. */
export function embedSnippet(base: string, siteKey: string): string {
  const origin = base.replace(/\/+$/, '');
  return `<script async src="${origin}/api/v1/track/script.js?site=${encodeURIComponent(siteKey)}"></script>`;
}

/** Each row's share of the largest, in percent, for the bars. Pure. */
export function barShares(rows: readonly ReportRow[]): number[] {
  const top = Math.max(0, ...rows.map(r => r.visits));
  return rows.map(r => (top > 0 ? Math.round((r.visits * 100) / top) : 0));
}

/** One top list as the template draws it. */
interface TopList {
  key: 'sources' | 'landingPages' | 'campaigns';
  rows: { label: string; visits: number; share: number }[];
}

/**
 * Website tracking (roadmap E14-T12): for one tracked site, the embed code
 * to paste on its pages, its visits over a period (how many, how many by a
 * known contact or lead, the top sources, landing pages and campaigns) and
 * who is on the site now. Sites themselves are records with their own form;
 * without one the page offers to add it. Reads `POST /api/v1/query/execute`
 * for the sites, `GET /api/v1/marketing/tracking/report` and
 * `GET /api/v1/marketing/tracking/live`, all gated on
 * `marketing_tracked_site.read`. Arabic mirrors the layout; URLs and code
 * stay left to right.
 */
@Component({
  selector: 'xrm-tracking-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, AppMissingComponent, DataTableComponent, LocalNumberPipe, MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack" [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'">
      <base-page-header [heading]="'marketingTracking.title' | translate" [lead]="'marketingTracking.lead' | translate">
        @if (sites()?.length) {
          <label class="inline-field"><span>{{ 'marketingTracking.site' | translate }}</span>
            <select data-testid="tp-site" (change)="pickSite($event)">
              @for (s of sites(); track s.site_key) { <option [value]="s.site_key" [selected]="s.site_key === siteKey()">{{ s.name ?? s.site_key }}</option> }
            </select>
          </label>
          <label class="inline-field"><span>{{ 'marketingTracking.window' | translate }}</span>
            <select data-testid="tp-days" (change)="pickDays($event)">
              @for (d of windows; track d) { <option [value]="d" [selected]="d === days()">{{ 'marketingTracking.lastDays' | translate: { n: d } }}</option> }
            </select>
          </label>
          <a class="btn" routerLink="/xrm/entity/marketing_tracked_site/list">{{ 'marketingTracking.manageSites' | translate }}</a>
        }
      </base-page-header>

      @if (missing()) {
        <xrm-app-missing />
      } @else if (failed(); as message) {
        <base-message kind="error" [text]="message" (retry)="load()" />
      } @else if (sites() === null) {
        <base-message kind="loading" [rows]="4" />
      } @else if (!sites()!.length) {
        <base-message kind="empty" icon="las la-globe" [heading]="'marketingTracking.noSites' | translate" [text]="'marketingTracking.noSitesText' | translate" data-testid="tp-no-sites">
          <xrm-add-record entity="marketing_tracked_site" testId="tp-add-site">{{ 'marketingTracking.addSite' | translate }}</xrm-add-record>
        </base-message>
      } @else {
        @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
        @if (report(); as r) {
          <div class="figures" data-testid="tp-totals">
            <div class="figure"><span class="figure-name">{{ 'marketingTracking.visits' | translate }}</span><span class="figure-value">{{ r.visits | localNumber }}</span></div>
            <div class="figure"><span class="figure-name">{{ 'marketingTracking.identified' | translate }}</span><span class="figure-value">{{ r.identified | localNumber }}</span></div>
            <div class="figure"><span class="figure-name">{{ 'marketingTracking.live' | translate }}</span><span class="figure-value">{{ live().length | localNumber }}</span></div>
          </div>
          <div class="tp-lists">
            @for (list of lists(); track list.key) {
              <section class="card" [attr.data-testid]="'tp-' + list.key">
                <h2>{{ 'marketingTracking.' + list.key | translate }}</h2>
                @if (list.rows.length) {
                  <ul>
                    @for (row of list.rows; track row.label) {
                      <li>
                        <span class="tp-label" dir="ltr" [title]="row.label">{{ row.label }}</span><span class="tp-count">{{ row.visits | localNumber }}</span>
                        <span class="tp-bar" aria-hidden="true"><span [style.inline-size.%]="row.share"></span></span>
                      </li>
                    }
                  </ul>
                } @else { <p class="muted">{{ 'marketingTracking.noData' | translate }}</p> }
              </section>
            }
          </div>
        }

        <section aria-labelledby="tp-live-title">
          <div class="section-header">
            <h2 id="tp-live-title">{{ 'marketingTracking.live' | translate }}</h2>
            <button type="button" class="btn btn-sm" data-testid="tp-refresh" (click)="refreshLive()"><i class="las la-sync" aria-hidden="true"></i>{{ 'marketingTracking.refresh' | translate }}</button>
          </div>
          <base-data-table [label]="'marketingTracking.live' | translate" [columns]="columns()" [rows]="live()" rowKey="session_id" testId="tp-live"
                           [emptyHeading]="'marketingTracking.noLive' | translate" />
        </section>

        <section class="card" aria-labelledby="tp-embed-title">
          <div class="section-header">
            <h2 id="tp-embed-title">{{ 'marketingTracking.embed' | translate }}</h2>
            <button type="button" class="btn btn-sm" data-testid="tp-copy" (click)="copy()">
              <i [class]="copied() ? 'las la-check' : 'las la-copy'" aria-hidden="true"></i>{{ (copied() ? 'marketingTracking.copied' : 'marketingTracking.copy') | translate }}
            </button>
          </div>
          <p class="muted">{{ 'marketingTracking.embedHint' | translate }}</p>
          <pre dir="ltr" data-testid="tp-snippet"><code>{{ snippet() }}</code></pre>
        </section>
      }
    </section>
  `,
  styles: [`
    pre { margin: .75rem 0 0; padding: .75rem; overflow-x: auto; border-radius: var(--radius); background: var(--color-surface-muted); }
    .tp-lists { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: 1rem; }
    .tp-lists .card { margin: 0; }
    .tp-lists ul { display: grid; gap: .625rem; margin: 0; padding: 0; list-style: none; }
    .tp-lists li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: .25rem .75rem; }
    .tp-label { overflow: hidden; text-align: start; text-overflow: ellipsis; white-space: nowrap; }
    .tp-count { font-variant-numeric: tabular-nums; }
    .tp-bar { grid-column: 1 / -1; block-size: 6px; border-radius: 3px; background: var(--color-surface-muted); }
    .tp-bar > span { display: block; block-size: 100%; border-radius: 3px; background: var(--color-accent); }
  `],
})
export class TrackingPageComponent {
  private readonly service = inject(TrackingService);
  private readonly config = inject(ATTOME_CONFIG);
  protected readonly lang = inject(LangService);
  protected readonly windows = [7, 30, 90];

  /** Null while they are read. */
  readonly sites = signal<TrackedSite[] | null>(null);
  readonly siteKey = signal('');
  readonly days = signal(30);
  readonly report = signal<TrackingReport | null>(null);
  readonly live = signal<LiveVisitor[]>([]);
  readonly copied = signal(false);
  readonly error = signal<string | null>(null);
  /** Why the sites could not be read. */
  readonly failed = signal<string | null>(null);
  /** The app this page belongs to is not installed here. */
  readonly missing = signal(false);

  readonly snippet = computed(() =>
    this.siteKey() ? embedSnippet(this.config.apiUrl || globalThis.location?.origin || '', this.siteKey()) : '');

  protected readonly lists = computed<TopList[]>(() => {
    const r = this.report();
    if (!r) return [];
    const list = (key: TopList['key'], rows: ReportRow[]): TopList => {
      const shares = barShares(rows);
      return { key, rows: rows.map((row, i) => ({ ...row, share: shares[i] })) };
    };
    return [list('sources', r.sources), list('landingPages', r.landing_pages), list('campaigns', r.campaigns)];
  });

  protected readonly columns = computed<DataColumn<LiveVisitor>[]>(() => [
    { key: 'current_url', label: this.lang.translate('marketingTracking.page') },
    { key: 'visitor', label: this.lang.translate('marketingTracking.visitor'), value: v => this.lang.translate(v.contact_ref || v.lead_ref ? 'marketingTracking.known' : 'marketingTracking.anonymous') },
    { key: 'page_count', label: this.lang.translate('marketingTracking.pages'), kind: 'number' },
    { key: 'last_seen_at', label: this.lang.translate('marketingTracking.lastSeen'), kind: 'ago' },
  ]);

  constructor() {
    this.load();
  }

  load(): void {
    this.failed.set(null);
    this.service.sites().subscribe({
      next: sites => {
        this.sites.set(sites);
        const first = sites.find(s => s.enabled) ?? sites[0];
        if (first) this.select(first.site_key);
      },
      error: (e: ApiError) => {
        if (e.status === 404) this.missing.set(true);
        else this.failed.set(this.lang.errorText(e));
      },
    });
  }

  protected pickSite(event: Event): void {
    this.select((event.target as HTMLSelectElement).value);
  }

  protected pickDays(event: Event): void {
    this.days.set(Number((event.target as HTMLSelectElement).value) || 30);
    this.loadReport();
  }

  /** Shows `siteKey`'s embed code, report and live visitors. */
  select(siteKey: string): void {
    this.siteKey.set(siteKey);
    this.copied.set(false);
    this.loadReport();
    this.refreshLive();
  }

  refreshLive(): void {
    const site = this.siteKey();
    if (!site) return;
    this.service.live(site).pipe(catchError(e => this.fail(e, [] as LiveVisitor[]))).subscribe(v => this.live.set(v));
  }

  copy(): void {
    const text = this.snippet();
    if (!text) return;
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard) return;
    clipboard.writeText(text).then(
      () => this.copied.set(true),
      () => this.copied.set(false),
    );
  }

  private loadReport(): void {
    const site = this.siteKey();
    if (!site) return;
    this.service.report(site, this.days())
      .pipe(catchError(e => this.fail(e, null)))
      .subscribe(r => this.report.set(r));
  }

  private fail<T>(e: unknown, fallback: T) {
    this.error.set(this.lang.errorText(e as ApiError));
    return of(fallback);
  }
}
