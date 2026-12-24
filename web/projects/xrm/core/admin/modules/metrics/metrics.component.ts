import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import { ComboComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { MetricChartComponent, RANGES, metricName, recordedMetrics } from './metric-chart.component';

/** What the page shows before anything was chosen. */
const USUAL = 'axum_http_requests_total';

/** U4-T4: any metric of the built-in store over the last hour, day, week or month. */
@Component({
  selector: 'xrm-ops-metrics',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, MessageComponent, MetricChartComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'metricsPage.title' | translate" [lead]="'metricsPage.lead' | translate" />
      @if (metrics.problem()) {
        <base-message kind="error" [text]="metrics.error()" (retry)="turn.set(turn() + 1)" />
      } @else if (shown(); as metric) {
        <div class="filter-bar">
          <base-combo class="search" required testId="metric" [label]="'metricsPage.metric' | translate" [options]="choices()" [value]="metric.name" (chosen)="$event && show({ metric: $event.value })" />
          <div class="seg" role="group" [attr.aria-label]="'metricsPage.time' | translate">
            @for (one of ranges; track one.key) {
              <button type="button" [attr.data-range]="one.key" [attr.aria-pressed]="one === span()" (click)="show({ range: one.key })">{{ 'metricsPage.range.' + one.key | translate }}</button>
            }
          </div>
        </div>
        <xrm-metric-chart full [metric]="metric" [range]="span()" />
      } @else if (metrics.value()) {
        <base-message kind="empty" icon="las la-chart-line" [heading]="'metricsPage.none' | translate" [text]="'metricsPage.noneText' | translate" />
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class OpsMetricsComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** Both from the address. */
  readonly metric = input<string>();
  readonly range = input<string>();

  protected readonly ranges = RANGES;
  protected readonly turn = signal(1);
  protected readonly metrics = answerTo(() => this.turn(), () => recordedMetrics(this.sdk));
  protected readonly shown = computed(() => {
    const all = this.metrics.value() ?? [];
    return all.find(one => one.name === this.metric()) ?? all.find(one => one.name === USUAL) ?? all.at(0);
  });
  protected readonly span = computed(() => RANGES.find(one => one.key === this.range()) ?? RANGES[0]);
  protected readonly choices = computed(() =>
    (this.metrics.value() ?? []).map(one => ({ value: one.name, label: metricName(one, this.lang.current()), note: one.name })));

  protected show(queryParams: { metric: string } | { range: string }): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: 'merge' });
  }
}
