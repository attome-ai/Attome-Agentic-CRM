import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { ChartCategory, ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';

import {
  BlocklistStatus, DeliverabilityOverview, DeliverabilityService, DmarcShare, PrecheckReport, ProviderDay, SendTotals,
} from './deliverability.service';
import { GuidancePanelComponent } from './guidance-panel.component';
import { PrecheckPanelComponent } from './precheck-panel.component';

/** The rate a chart draws. */
export type RateMetric = 'delivered' | 'bounced' | 'complaints';

/** One provider's line on a rate chart. */
export interface RateSeries {
  provider: string;
  /** Percent of sent, one per day in `days`; null where nothing was sent. */
  rates: (number | null)[];
}

/** Every day with figures, ascending, and each provider's rate per day. Pure. */
export function rateSeries(rows: readonly ProviderDay[], metric: RateMetric): { days: string[]; series: RateSeries[] } {
  const days = [...new Set(rows.map(r => r.day))].sort();
  const providers = [...new Set(rows.map(r => r.mailbox_provider))].sort();
  const series = providers.map(provider => ({
    provider,
    rates: days.map(day => {
      const r = rows.find(x => x.day === day && x.mailbox_provider === provider);
      return r && r.sent > 0 ? (r[metric] * 100) / r.sent : null;
    }),
  }));
  return { days, series };
}

/**
 * The `keep` providers most mail went to as they are, everybody else added
 * up as `other`: a chart of thirty mail domains can not be read. Pure.
 */
export function largestProviders(rows: readonly ProviderDay[], keep: number, other: string): ProviderDay[] {
  const volume = new Map<string, number>();
  for (const r of rows) volume.set(r.mailbox_provider, (volume.get(r.mailbox_provider) ?? 0) + r.sent);
  if (volume.size <= keep + 1) return [...rows];
  const kept = new Set([...volume].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, keep).map(([name]) => name));
  const rest = new Map<string, ProviderDay>();
  for (const r of rows.filter(x => !kept.has(x.mailbox_provider))) {
    const sum = rest.get(r.day) ?? { day: r.day, mailbox_provider: other, sent: 0, delivered: 0, bounced: 0, complaints: 0 };
    rest.set(r.day, {
      ...sum, sent: sum.sent + r.sent, delivered: sum.delivered + r.delivered, bounced: sum.bounced + r.bounced, complaints: sum.complaints + r.complaints,
    });
  }
  return [...rows.filter(r => kept.has(r.mailbox_provider)), ...rest.values()];
}

/** One chart as the template draws it. */
interface RateChart {
  key: 'delivered' | 'bounce' | 'complaint';
  limit: number | null;
  categories: ChartCategory[];
  series: ChartSeries[];
}

/**
 * Email deliverability (roadmap E6-T13), in two tabs. The overview: the
 * alerts with what to do about each; per mailbox provider and day the
 * delivered, bounce and complaint rates, the last two with the policy's
 * limit drawn across them; the largest campaigns; blocklists; each domain's
 * DMARC pass share. A part with no figures is left out, and without any the
 * page says when they will come. The second tab scores a pasted message
 * before it goes out. Reads `GET /api/v1/marketing/deliverability/overview`
 * and `POST /api/v1/marketing/precheck`; the route needs
 * `marketing_deliverability_policy.read`.
 */
@Component({
  selector: 'xrm-deliverability-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AppMissingComponent, CellDirective, DashboardChartComponent, DataTableComponent, GuidancePanelComponent, MessageComponent, PageHeaderComponent,
    PrecheckPanelComponent, RecordNameComponent, TranslatePipe,
  ],
  template: `
    <section class="page-stack" [attr.dir]="lang.isRtl() ? 'rtl' : 'ltr'">
      <base-page-header [heading]="'marketingDeliverability.title' | translate" [lead]="'marketingDeliverability.lead' | translate">
        @if (tab() === 'overview') {
          <label class="inline-field"><span>{{ 'marketingDeliverability.window' | translate }}</span>
            <select data-testid="dd-days" (change)="setDays($event)">
              @for (d of windows; track d) { <option [value]="d" [selected]="d === days()">{{ 'marketingDeliverability.lastDays' | translate: { n: d } }}</option> }
            </select>
          </label>
        }
      </base-page-header>

      @if (missing()) {
        <xrm-app-missing />
      } @else {
      <div role="tablist" [attr.aria-label]="'marketingDeliverability.title' | translate">
        @for (t of tabs; track t) {
          <button type="button" role="tab" [id]="'dd-tab-' + t" [attr.aria-selected]="tab() === t" [attr.aria-controls]="'dd-' + t" [attr.data-testid]="'dd-tab-' + t" (click)="tab.set(t)">
            {{ 'marketingDeliverability.tab.' + t | translate }}
          </button>
        }
      </div>

      @if (tab() === 'overview') {
        <div id="dd-overview" class="page-stack" role="tabpanel" aria-labelledby="dd-tab-overview">
          @if (failed(); as message) {
            <base-message kind="error" [text]="message" (retry)="load()" />
          } @else if (!overview()) {
            <base-message kind="loading" [rows]="5" />
          } @else if (nothing()) {
            <base-message kind="empty" icon="las la-envelope-open-text" [heading]="'marketingDeliverability.nothing' | translate" [text]="'marketingDeliverability.nothingText' | translate" data-testid="dd-nothing">
              <button type="button" class="btn" (click)="tab.set('check')">{{ 'marketingDeliverability.tab.check' | translate }}</button>
            </base-message>
          } @else if (overview(); as o) {
            @if (o.alerts.length) { <xrm-deliverability-guidance [alerts]="o.alerts" /> }
            @if (charts().length) {
              <div class="dd-charts">
                @for (c of charts(); track c.key) {
                  <section class="card" [attr.data-testid]="'dd-chart-' + c.key">
                    <h2>{{ 'marketingDeliverability.chart.' + c.key | translate }}</h2>
                    @if (c.limit !== null) { <p class="muted" data-testid="dd-limit">{{ 'marketingDeliverability.under' | translate: { limit: format.percent(c.limit / 100, 1) } }}</p> }
                    <div class="dd-plot">
                      <attome-dashboard-chart kind="line" [title]="'marketingDeliverability.chart.' + c.key | translate" [categories]="c.categories" [series]="c.series" [threshold]="c.limit" />
                    </div>
                  </section>
                }
              </div>
            }
            @if (o.sends.length) {
              <section aria-labelledby="dd-sends-title">
                <div class="section-header"><h2 id="dd-sends-title">{{ 'marketingDeliverability.sends' | translate }}</h2></div>
                <base-data-table [label]="'marketingDeliverability.sends' | translate" [columns]="sendColumns()" [rows]="o.sends" rowKey="send_ref" sort="-sent" testId="dd-sends">
                  <ng-template [baseCell]="o.sends" column="send_ref" let-send><xrm-record-name entity="campaign" [id]="send.send_ref" link /></ng-template>
                  <ng-template [baseCell]="o.sends" column="delivered" let-send>{{ share(send.delivered, send.sent) }}</ng-template>
                  <ng-template [baseCell]="o.sends" column="bounced" let-send>
                    <span [class.dd-over]="over(send.bounced, send.sent, o.bounce_limit)">{{ share(send.bounced, send.sent) }}</span>
                  </ng-template>
                  <ng-template [baseCell]="o.sends" column="complaints" let-send>
                    <span [class.dd-over]="over(send.complaints, send.sent, o.complaint_limit)">{{ share(send.complaints, send.sent) }}</span>
                  </ng-template>
                </base-data-table>
              </section>
            }
            @if (o.blocklist.length) {
              <section aria-labelledby="dd-block-title">
                <div class="section-header"><h2 id="dd-block-title">{{ 'marketingDeliverability.blocklist' | translate }}</h2></div>
                <base-data-table [label]="'marketingDeliverability.blocklist' | translate" [columns]="blockColumns()" [rows]="o.blocklist" testId="dd-blocklist" />
              </section>
            }
            @if (o.dmarc.length) {
              <section aria-labelledby="dd-dmarc-title">
                <div class="section-header"><h2 id="dd-dmarc-title">{{ 'marketingDeliverability.dmarc' | translate }}</h2></div>
                <base-data-table [label]="'marketingDeliverability.dmarc' | translate" [columns]="dmarcColumns()" [rows]="o.dmarc" rowKey="domain" testId="dd-dmarc" />
              </section>
            }
          }
        </div>
      } @else {
        <div id="dd-check" class="with-aside" role="tabpanel" aria-labelledby="dd-tab-check">
          <form class="card field-stack" (submit)="$event.preventDefault(); check()">
            <p class="muted">{{ 'marketingDeliverability.checkLead' | translate }}</p>
            @if (error(); as message) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ message }}</p> }
            <label class="field"><span>{{ 'marketingDeliverability.html' | translate }}</span>
              <textarea dir="ltr" rows="12" data-testid="dd-html" required [value]="html()" (input)="html.set(text($event))"></textarea>
            </label>
            <label class="field"><span>{{ 'marketingDeliverability.text' | translate }}</span>
              <textarea rows="4" dir="auto" [value]="plain()" (input)="plain.set(text($event))"></textarea>
            </label>
            <div class="btn-row"><button type="submit" class="btn-primary" data-testid="dd-run" [disabled]="!html().trim() || checking()">{{ 'marketingDeliverability.runCheck' | translate }}</button></div>
          </form>
          <aside><div class="card"><xrm-deliverability-precheck [report]="report()" /></div></aside>
        </div>
      }
      }
    </section>
  `,
  styles: [`
    .dd-charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr)); gap: 1rem; }
    .dd-charts .card { margin: 0; }
    .dd-charts h2, .dd-charts p { margin-block: 0 .25rem; }
    .dd-plot { block-size: 14rem; }
    .dd-over { color: var(--color-danger); font-weight: 600; }
  `],
})
export class DeliverabilityDashboardComponent {
  private readonly service = inject(DeliverabilityService);
  private readonly names = inject(RecordNames);
  protected readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly windows = [7, 30, 90];
  protected readonly tabs = ['overview', 'check'] as const;

  readonly tab = signal<(typeof this.tabs)[number]>('overview');
  protected readonly days = signal(30);
  protected readonly overview = signal<DeliverabilityOverview | null>(null);
  /** Why the figures could not be read. */
  protected readonly failed = signal<string | null>(null);
  /** The app this page belongs to is not installed here. */
  protected readonly missing = signal(false);
  /** Why the check could not be run. */
  protected readonly error = signal<string | null>(null);
  protected readonly html = signal('');
  protected readonly plain = signal('');
  protected readonly checking = signal(false);
  protected readonly report = signal<PrecheckReport | null>(null);

  protected readonly nothing = computed(() => {
    const o = this.overview();
    return !!o && ![o.providers, o.sends, o.alerts, o.blocklist, o.dmarc].some(list => list.length);
  });

  protected readonly charts = computed<RateChart[]>(() => {
    const o = this.overview();
    if (!o?.providers.length) return [];
    const rows = largestProviders(o.providers, 4, this.lang.translate('marketingDeliverability.otherProviders'));
    const spec: { key: RateChart['key']; metric: RateMetric; limit: number | null }[] = [
      { key: 'delivered', metric: 'delivered', limit: null },
      { key: 'bounce', metric: 'bounced', limit: o.bounce_limit },
      { key: 'complaint', metric: 'complaints', limit: o.complaint_limit },
    ];
    return spec.map(({ key, metric, limit }) => {
      const { days, series } = rateSeries(rows, metric);
      const categories = days.map(day => ({ trackKey: day, label: this.format.day(day), short: this.format.shortDay(day), date: day, scale: true }));
      return {
        key, limit, categories,
        series: series.map((s, i) => ({
          trackKey: s.provider,
          name: s.provider,
          color: chartColor(i),
          points: s.rates.map((rate, at) => rate === null ? null : {
            trackKey: `${s.provider}:${days[at]}`, label: categories[at].label, value: Math.round(rate * 100) / 100, key: null, seriesLabel: s.provider,
          }),
        })),
      };
    });
  });

  protected readonly sendColumns = computed<DataColumn<SendTotals>[]>(() => [
    { key: 'send_ref', label: this.lang.translate('marketingDeliverability.send'), value: s => this.names.record('campaign', s.send_ref) ?? '' },
    { key: 'sent', label: this.lang.translate('marketingDeliverability.sent'), kind: 'number' },
    this.rate('delivered', 'marketingDeliverability.deliveredRate'),
    this.rate('bounced', 'marketingDeliverability.bounceRate'),
    this.rate('complaints', 'marketingDeliverability.complaintRate'),
  ]);

  protected readonly blockColumns = computed<DataColumn<BlocklistStatus>[]>(() => [
    { key: 'target', label: this.lang.translate('marketingDeliverability.address') },
    { key: 'list_name', label: this.lang.translate('marketingDeliverability.list') },
    {
      key: 'listed', label: this.lang.translate('marketingDeliverability.state'), kind: 'status',
      value: b => this.lang.translate(b.listed ? 'marketingDeliverability.listed' : 'marketingDeliverability.clean'), tone: b => b.listed ? 'danger' : 'good',
    },
    { key: 'checked_at', label: this.lang.translate('marketingDeliverability.checked'), kind: 'ago', wideOnly: true },
  ]);

  protected readonly dmarcColumns = computed<DataColumn<DmarcShare>[]>(() => [
    { key: 'domain', label: this.lang.translate('marketingDeliverability.domain') },
    { key: 'messages', label: this.lang.translate('marketingDeliverability.messages'), kind: 'number' },
    { key: 'passed', label: this.lang.translate('marketingDeliverability.passShare'), kind: 'number', value: d => this.share(d.passed, d.messages) },
  ]);

  constructor() {
    this.load();
  }

  protected setDays(event: Event): void {
    this.days.set(Number((event.target as HTMLSelectElement).value) || 30);
    this.load();
  }

  protected text(event: Event): string {
    return (event.target as HTMLTextAreaElement).value;
  }

  protected share(part: number, whole: number): string {
    return whole > 0 ? this.format.percent(part / whole, 2) : '—';
  }

  protected over(part: number, whole: number, limit: number): boolean {
    return whole > 0 && (part * 100) / whole > limit;
  }

  protected check(): void {
    if (!this.html().trim()) return;
    this.checking.set(true);
    this.error.set(null);
    this.service.precheck({ html: this.html(), text: this.plain().trim() || null }).subscribe({
      next: report => { this.checking.set(false); this.report.set(report); },
      error: (e: ApiError) => { this.checking.set(false); this.error.set(this.lang.errorText(e)); },
    });
  }

  load(): void {
    this.failed.set(null);
    this.service.overview(this.days()).subscribe({
      next: overview => this.overview.set(overview),
      error: (e: ApiError) => {
        if (e.status === 404) this.missing.set(true);
        else this.failed.set(this.lang.errorText(e));
      },
    });
  }

  private rate(key: 'delivered' | 'bounced' | 'complaints', label: string): DataColumn<SendTotals> {
    return { key, label: this.lang.translate(label), kind: 'number', value: s => s.sent > 0 ? (s[key] * 100) / s.sent : null };
  }
}
