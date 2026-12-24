import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

/** `attome_server::metrics::RouteLatency`. */
export interface RouteLatency {
  method: string;
  endpoint: string;
  count: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
}

/** A request whose 95% mark is at or above this is slow. */
export const SLOW_P95_MS = 500;

/** AA1-T7: how long this server takes to answer each kind of request, the slowest first. */
@Component({
  selector: 'xrm-latency',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'latencyPage.title' | translate" [lead]="'latencyPage.lead' | translate" />
      @if (report.value()?.enabled === false) {
        <base-message kind="empty" icon="las la-stopwatch" [heading]="'latencyPage.off' | translate" [text]="'latencyPage.offText' | translate" />
      } @else {
        <base-data-table rowKey="key" testId="latency" sort="-p95_ms" [columns]="columns()" [rows]="routes()" [error]="report.error()" [label]="'latencyPage.title' | translate"
                         [searchLabel]="'latencyPage.search' | translate" [emptyHeading]="'latencyPage.none' | translate" (retry)="turn.set(turn() + 1)" />
      }
    </section>
  `,
})
export class LatencyComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly turn = signal(1);
  protected readonly report = answerTo(() => this.turn(), () => this.sdk.get<{ enabled: boolean; routes: RouteLatency[] }>('/api/v1/admin/latency'));
  protected readonly routes = computed(() => this.report.value()?.routes.map(route => ({ ...route, key: `${route.method} ${route.endpoint}` })));

  protected readonly columns = computed<DataColumn<RouteLatency & { key: string }>[]>(() => {
    const say = (key: string) => this.lang.translate(`latencyPage.${key}`);
    const time = (key: 'p50_ms' | 'p95_ms' | 'p99_ms', label: string): DataColumn<RouteLatency & { key: string }> =>
      ({ key, label: say(label), kind: 'number', written: row => this.time(row[key]) });
    return [
      { key: 'key', label: say('request'), kind: 'code' },
      { key: 'count', label: say('count'), kind: 'number' },
      time('p50_ms', 'half'), time('p95_ms', 'most'), time('p99_ms', 'nearly'),
      { key: 'state', label: say('state'), kind: 'status', value: row => row.p95_ms >= SLOW_P95_MS ? say('slow') : null, tone: () => 'warning' },
    ];
  });

  private time(ms: number): string {
    return ms < 1000
      ? this.format.number(ms, { style: 'unit', unit: 'millisecond', maximumFractionDigits: ms < 10 ? 1 : 0 })
      : this.format.number(ms / 1000, { style: 'unit', unit: 'second', maximumFractionDigits: 1 });
  }
}
