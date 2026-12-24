import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ATTOME_CONFIG, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, CopyComponent, type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { RecordNameComponent } from '@attome/xrm/core/shipped-names';

import { type LiveVisitor, type ReportRow, TrackingService } from './tracking.service';

const PERIODS = [7, 30, 90] as const;
/** How often the page looks who is on the site now. */
const LIVE_EVERY_MS = 30_000;

/** The line that loads the tracking script for `siteKey` from `base`. Pure. */
export function embedSnippet(base: string, siteKey: string): string {
  const origin = base.replace(/\/+$/, '');
  return `<script async src="${origin}/api/v1/track/script.js?site=${encodeURIComponent(siteKey)}"></script>`;
}

/** Each row's share of the largest, in percent, for the bars. Pure. */
export function barShares(rows: readonly ReportRow[]): number[] {
  const top = Math.max(0, ...rows.map(r => r.visits));
  return rows.map(r => (top > 0 ? Math.round((r.visits * 100) / top) : 0));
}

/**
 * Website tracking (roadmap E14-T12): for one tracked site, its visits over a
 * period (how many, how many by people known here, where they came from, where
 * they arrived and by which campaign), who is on the site now, and the line of
 * code for its pages. While nobody has visited, the code comes first. The sites
 * themselves are records; without one the page offers to add it.
 */
@Component({
  selector: 'xrm-tracking-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, AppMissingComponent, CellDirective, CopyComponent, DataTableComponent, MessageComponent, NgTemplateOutlet, PageHeaderComponent, RecordNameComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'marketingTracking.title' | translate" [lead]="'marketingTracking.lead' | translate">
        @if (shown()) { <a class="btn" routerLink="/xrm/entity/marketing_tracked_site/list">{{ 'marketingTracking.manageSites' | translate }}</a> }
      </base-page-header>

      @if (sites.problem()?.status === 404) {
        <xrm-app-missing />
      } @else if (sites.error(); as text) {
        <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
      } @else if (!sites.value()) {
        <base-message kind="loading" [rows]="4" />
      } @else if (shown(); as site) {
        <div class="filter-bar">
          @if (sites.value()!.length > 1) {
            <select data-testid="tp-site" [attr.aria-label]="'marketingTracking.site' | translate" (change)="go({ site: $any($event.target).value })">
              @for (one of sites.value(); track one.site_key) { <option [value]="one.site_key" [selected]="one.site_key === site.site_key">{{ one.name ?? one.site_key }}</option> }
            </select>
          }
          <div class="seg" role="group" [attr.aria-label]="'marketingTracking.window' | translate">
            @for (one of periods; track one) { <button type="button" [attr.data-days]="one" [attr.aria-pressed]="length() === one" (click)="go({ days: one === 30 ? null : one })">{{ 'marketingTracking.lastDays' | translate: { n: format.number(one) } }}</button> }
          </div>
        </div>
        @if (!site.enabled) { <p class="notice" data-tone="warning" data-testid="tp-off"><i class="las la-exclamation-triangle" aria-hidden="true"></i>{{ 'marketingTracking.off' | translate }}</p> }

        @if (report.error(); as text) {
          <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" />
        } @else if (report.value(); as r) {
          @if (!r.visits) { <ng-container [ngTemplateOutlet]="code" /> }
          <div class="figures" data-testid="tp-totals">
            <div class="figure"><span class="figure-name">{{ 'marketingTracking.visits' | translate }}</span><span class="figure-value">{{ format.number(r.visits) }}</span></div>
            <div class="figure"><span class="figure-name">{{ 'marketingTracking.identified' | translate }}</span><span class="figure-value">{{ format.number(r.identified) }}</span></div>
            <div class="figure"><span class="figure-name">{{ 'marketingTracking.live' | translate }}</span><span class="figure-value">{{ live.value() ? format.number(live.value()!.length) : '—' }}</span></div>
          </div>
          @if (r.visits) {
            <div class="card-grid">
              @for (list of lists(); track list.key) {
                <section class="card" [attr.data-testid]="'tp-' + list.key">
                  <h2>{{ 'marketingTracking.' + list.key | translate }}</h2>
                  @if (list.rows.length) {
                    <ul class="bars">
                      @for (row of list.rows; track row.label) {
                        <li><span class="bar-name" dir="ltr" [title]="row.label">{{ row.label }}</span><span class="num">{{ format.number(row.visits) }}</span><span class="bar" aria-hidden="true"><span [style.inline-size.%]="row.share"></span></span></li>
                      }
                    </ul>
                  } @else { <p class="muted">{{ 'marketingTracking.none.' + list.key | translate }}</p> }
                </section>
              }
            </div>
          }
        } @else { <base-message kind="loading" [rows]="4" /> }

        <section class="page-stack">
          <h2>{{ 'marketingTracking.live' | translate }}</h2>
          <base-data-table testId="tp-live" rowKey="session_id" sort="-last_seen_at" [columns]="columns()" [rows]="live.value()" [error]="live.error()" [label]="'marketingTracking.live' | translate" [emptyHeading]="'marketingTracking.noLive' | translate" (retry)="turn.set(turn() + 1)">
            <ng-template [baseCell]="live.value()" column="visitor" let-row>
              @if (row.contact_ref) { <xrm-record-name entity="contact" [id]="row.contact_ref" link /> }
              @else if (row.lead_ref) { <xrm-record-name entity="lead" [id]="row.lead_ref" link /> }
              @else { <span class="muted">{{ 'marketingTracking.anonymous' | translate }}</span> }
            </ng-template>
          </base-data-table>
        </section>
        @if (report.value()?.visits) { <ng-container [ngTemplateOutlet]="code" /> }
      } @else {
        <base-message kind="empty" icon="las la-globe" [heading]="'marketingTracking.noSites' | translate" [text]="'marketingTracking.noSitesText' | translate" data-testid="tp-no-sites">
          <xrm-add-record main entity="marketing_tracked_site" testId="tp-add-site">{{ 'marketingTracking.addSite' | translate }}</xrm-add-record>
        </base-message>
      }
    </section>

    <ng-template #code>
      <section class="card field-stack">
        <div class="section-header"><h2>{{ 'marketingTracking.embed' | translate }}</h2><base-copy [text]="snippet()" /></div>
        <p class="hint">{{ 'marketingTracking.embedHint' | translate }}</p>
        <pre dir="ltr" tabindex="0" data-testid="tp-snippet">{{ snippet() }}</pre>
      </section>
    </ng-template>
  `,
  styles: `
    h2 { margin: 0; }
    .card > h2 { margin-block-end: .75rem; }
    .bars { display: grid; gap: .625rem; margin: 0; padding: 0; list-style: none; }
    .bars li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: .25rem .75rem; }
    .bar-name { overflow: hidden; text-align: start; text-overflow: ellipsis; white-space: nowrap; }
    .bar { grid-column: 1 / -1; block-size: 6px; border-radius: 3px; background: var(--color-surface-muted); }
    .bar > span { display: block; block-size: 100%; border-radius: 3px; background: var(--color-accent); }
  `,
})
export class TrackingPageComponent {
  private readonly service = inject(TrackingService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly origin = inject(ATTOME_CONFIG).apiUrl || location.origin;
  protected readonly format = inject(LocalFormat);

  readonly site = input<string>();
  readonly days = input<string>();

  protected readonly periods = PERIODS;
  protected readonly length = computed(() => PERIODS.find(one => String(one) === this.days()) ?? 30);
  protected readonly turn = signal(0);
  private readonly tick = signal(0);

  protected readonly sites = answerTo(() => ({ turn: this.turn() }), () => this.service.sites());
  protected readonly shown = computed(() => { const all = this.sites.value() ?? []; return all.find(one => one.site_key === this.site()) ?? all.find(one => one.enabled) ?? all.at(0) ?? null; });
  private readonly key = computed(() => this.shown()?.site_key ?? null);
  protected readonly report = answerTo(() => { const site = this.key(); return site ? { site, days: this.length(), turn: this.turn() } : null; }, ({ site, days }) => this.service.report(site, days));
  protected readonly live = answerTo(() => { const site = this.key(); return site ? { site, turn: this.turn(), tick: this.tick() } : null; }, ({ site }) => this.service.live(site));

  protected readonly snippet = computed(() => embedSnippet(this.origin, this.key() ?? ''));
  protected readonly lists = computed(() => {
    const r = this.report.value();
    if (!r) return [];
    const shares = (rows: readonly ReportRow[]) => { const all = barShares(rows); return rows.map((row, i) => ({ ...row, share: all[i] })); };
    return [{ key: 'sources', rows: shares(r.sources) }, { key: 'landingPages', rows: shares(r.landing_pages) }, { key: 'campaigns', rows: shares(r.campaigns) }];
  });
  protected readonly columns = computed<DataColumn<LiveVisitor>[]>(() => [
    { key: 'visitor', label: this.say('visitor'), sortable: false },
    { key: 'current_url', label: this.say('page') },
    { key: 'page_count', label: this.say('pages'), kind: 'number' },
    { key: 'last_seen_at', label: this.say('lastSeen'), kind: 'ago' },
  ]);

  constructor() {
    effect(onCleanup => {
      if (!this.key() || this.live.loading()) return;
      const timer = setTimeout(() => this.tick.update(tick => tick + 1), LIVE_EVERY_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected go(queryParams: Record<string, string | number | null>): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }

  private say(key: string): string { return this.lang.translate(`marketingTracking.${key}`); }
}
