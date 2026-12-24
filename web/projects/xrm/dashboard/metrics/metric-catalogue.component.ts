import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { CellDirective, DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { AddRecordComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames, RecordNameComponent, ShippedNamePipe } from '@attome/xrm/core/shipped-names';
import { Metric, MetricService } from '@attome/xrm/dashboard/data';
import { METRIC, MetricValuesComponent } from './metric-values.component';

/** Every metric: how it comes about, how often, who answers for it and whether somebody vouched for it. A metric opens beside the list. */
@Component({
  selector: 'xrm-metric-catalogue',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddRecordComponent, CellDirective, DataTableComponent, MetricValuesComponent, PageHeaderComponent, RecordNameComponent, ShippedNamePipe, TranslatePipe],
  template: `
    <div class="page-stack">
      <base-page-header [heading]="'metricViews.catalogue.title' | translate" [lead]="'metricViews.catalogue.lead' | translate">
        <xrm-add-record main [entity]="entity" testId="new-metric">{{ 'metricViews.catalogue.add' | translate }}</xrm-add-record>
      </base-page-header>
      <base-data-table testId="metrics" sort="name" [label]="'metricViews.catalogue.title' | translate" [searchLabel]="'metricViews.catalogue.search' | translate"
                       [columns]="columns()" [rows]="metrics()" [error]="fault()" [selected]="open()?.id ?? null" (retry)="load()"
                       [emptyHeading]="'metricViews.catalogue.empty' | translate" [emptyText]="'metricViews.catalogue.emptyText' | translate">
        <ng-template [baseCell]="metrics()" column="name" let-metric>
          <button type="button" class="btn-link" [attr.data-metric]="metric.key" (click)="open.set(metric)">{{ metric.name | shippedName }}</button>
        </ng-template>
        <ng-template [baseCell]="metrics()" column="steward_ref" let-metric>
          @if (metric.steward_ref; as person) { <xrm-record-name [id]="person" avatar /> } @else { — }
        </ng-template>
      </base-data-table>
    </div>
    @if (open(); as metric) {
      <xrm-metric-values [metricId]="metric.id" [name]="metric.name" (closed)="open.set(null)" />
    }
  `,
})
export class MetricCatalogueComponent implements OnInit {
  private readonly api = inject(MetricService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);

  protected readonly entity = METRIC;
  readonly metrics = signal<readonly Metric[] | null>(null);
  protected readonly fault = signal('');
  /** The metric whose values stand beside the list. */
  readonly open = signal<Metric | null>(null);

  protected readonly columns = computed<DataColumn<Metric>[]>(() => {
    const say = (key: string) => this.lang.translate(key);
    return [
      { key: 'name', label: say('metricViews.catalogue.metric'), value: metric => this.names.shipped(metric.name) },
      { key: 'source_kind', label: say('dashboard.explain.how'), value: metric => say(`dashboard.explain.source.${metric.source_kind}`), choose: say('metricViews.catalogue.everySource') },
      { key: 'period', label: say('metricViews.catalogue.period'), value: metric => say(`metricViews.every.${metric.period}`), choose: say('metricViews.catalogue.everyPeriod') },
      { key: 'steward_ref', label: say('metricViews.catalogue.steward'), sortable: false, wideOnly: true },
      { key: 'certified', label: say('metricViews.catalogue.vouched'), kind: 'status', tone: () => 'good', value: metric => (metric.certified ? say('metricViews.catalogue.certified') : '') },
      { key: 'review_due', label: say('metricViews.catalogue.reviewDue'), kind: 'day', wideOnly: true },
      { key: 'used_in', label: say('metricViews.catalogue.usedIn'), kind: 'number' },
    ];
  });

  ngOnInit(): void { this.load(); }

  protected load(): void {
    this.fault.set('');
    this.api.all().subscribe({
      next: metrics => this.metrics.set(metrics),
      error: (e: ApiError) => this.fault.set(this.lang.errorText(e)),
    });
  }
}
