import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import type { SavedReport } from './report';
import { ReportsService } from './reports.service';

/** The reports somebody saved that this person can open. */
@Component({
  selector: 'xrm-ready-reports',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <h2>{{ 'reportBuilder.ready' | translate }}</h2>
    <base-data-table testId="ready-reports" sort="name" [columns]="columns()" [rows]="rows.value()" [loading]="rows.loading()" [error]="rows.error()" [label]="'reportBuilder.ready' | translate"
                     [emptyHeading]="'reportBuilder.noneReady' | translate" [emptyText]="'reportBuilder.noneReadyText' | translate" (retry)="turn.set(turn() + 1)" />
  `,
})
export class ReadyReportsComponent {
  private readonly reports = inject(ReportsService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);

  protected readonly turn = signal(1);
  protected readonly rows = answerTo(() => this.turn(), () => this.reports.all());
  protected readonly columns = computed<DataColumn<SavedReport>[]>(() => [
    { key: 'name', label: this.lang.translate('reportBuilder.name'), link: row => `/xrm/reports/builder?report=${row.id}` },
    { key: 'about', label: this.lang.translate('reportBuilder.about'), value: row => this.names.label(String(row.query_spec['entity'])) },
    { key: 'access', label: this.lang.translate('reportBuilder.youCan'), value: row => this.lang.translate(`reportBuilder.access.${row.access}`), wideOnly: true },
  ]);
}
