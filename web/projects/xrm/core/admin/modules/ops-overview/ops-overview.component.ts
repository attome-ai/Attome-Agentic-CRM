import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { DeploysComponent } from '../deploys/deploys.component';
import { MetricChartComponent, recordedMetrics } from '../metrics/metric-chart.component';

/** `system_health::OpsNode`. */
export interface OpsNode {
  node: string;
  version: string | null;
  last_seen: string;
  healthy: boolean;
}

/** The parts of the server, in order. */
export const AREAS = ['requests', 'database', 'cache', 'jobs', 'storage', 'email', 'models', 'other'] as const;
export type Area = typeof AREAS[number];

/** Which part a metric belongs to, from its name. */
export function areaOf(name: string): Area {
  const n = name.toLowerCase();
  const has = (...parts: string[]) => parts.some(p => n.includes(p));
  if (has('ai_', 'inference', 'model', 'llm', 'embedding')) return 'models';
  if (has('http', 'request', 'latency', 'route')) return 'requests';
  if (has('db_', 'pg_', 'pool', 'sqlx', 'database')) return 'database';
  if (has('cache', 'redis', 'dragonfly')) return 'cache';
  if (has('apalis', 'job', 'worker', 'queue')) return 'jobs';
  if (has('storage', 's3', 'object', 'upload', 'file')) return 'storage';
  if (has('email', 'smtp', 'mail')) return 'email';
  return 'other';
}

/** Charts shown at first; the others follow on request. */
const FIRST = 12;

/** U4-T4: the servers, the last hour of everything they measured, part by part, and their restarts. */
@Component({
  selector: 'xrm-ops-overview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, DeploysComponent, MessageComponent, MetricChartComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'opsOverview.title' | translate" [lead]="'opsOverview.lead' | translate" />
      <h2>{{ 'opsOverview.servers' | translate }}</h2>
      <base-data-table rowKey="node" testId="servers" [columns]="columns()" [rows]="nodes.value()" [error]="nodes.error()" [label]="'opsOverview.servers' | translate"
                       [emptyHeading]="'opsOverview.noServers' | translate" [emptyText]="'metricsPage.noneText' | translate" (retry)="turn.set(turn() + 1)" />

      @if (parts().length) {
        <h2>{{ 'opsOverview.lastHour' | translate }}</h2>
        <div role="tablist" [attr.aria-label]="'opsOverview.lastHour' | translate">
          @for (part of parts(); track part) {
            <button type="button" role="tab" aria-controls="ops-charts" [id]="'ops-' + part" [attr.data-area]="part" [attr.aria-selected]="part === shown()" (click)="choose(part)">{{ 'opsOverview.area.' + part | translate }}</button>
          }
        </div>
        <div id="ops-charts" role="tabpanel" class="page-stack" [attr.aria-labelledby]="'ops-' + shown()">
          <div class="card-grid">
            @for (metric of charts(); track metric.name) { <xrm-metric-chart [metric]="metric" /> }
          </div>
          @if (hidden(); as count) {
            <button type="button" class="btn" data-testid="all-charts" (click)="all.set(true)">{{ 'ui.more' | translate: { n: count } }}</button>
          }
        </div>
      } @else if (metrics.problem()) {
        <base-message kind="error" [text]="metrics.error()" (retry)="turn.set(turn() + 1)" />
      }

      <xrm-deploys />
    </section>
  `,
  styles: '#ops-charts > .btn { justify-self: start; align-self: start; }',
})
export class OpsOverviewComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** From the address. */
  readonly area = input<string>();

  protected readonly turn = signal(1);
  protected readonly nodes = answerTo(() => this.turn(), () => this.sdk.get<{ items: OpsNode[] }>('/api/v1/admin/ops/nodes').pipe(map(page => page.items)));
  protected readonly metrics = answerTo(() => this.turn(), () => recordedMetrics(this.sdk));
  protected readonly all = signal(false);

  protected readonly parts = computed(() => AREAS.filter(part => this.metrics.value()?.some(metric => areaOf(metric.name) === part)));
  protected readonly shown = computed(() => this.parts().find(part => part === this.area()) ?? this.parts().at(0));
  private readonly inPart = computed(() => (this.metrics.value() ?? []).filter(metric => areaOf(metric.name) === this.shown()));
  protected readonly charts = computed(() => this.all() ? this.inPart() : this.inPart().slice(0, FIRST));
  protected readonly hidden = computed(() => this.inPart().length - this.charts().length);

  protected readonly columns = computed<DataColumn<OpsNode>[]>(() => {
    const say = (key: string) => this.lang.translate(`opsOverview.${key}`);
    return [
      { key: 'node', label: say('server'), kind: 'code' },
      { key: 'healthy', label: say('state'), kind: 'status', value: node => say(node.healthy ? 'healthy' : 'silent'), tone: node => node.healthy ? 'good' : 'danger' },
      { key: 'version', label: say('version') },
      { key: 'last_seen', label: say('seen'), kind: 'ago' },
    ];
  });

  protected choose(area: Area): void {
    this.all.set(false);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { area }, queryParamsHandling: 'merge' });
  }
}
