import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent, StatusComponent, type Tone } from '@attome/base/ui';
import { CapabilityRow, DependenciesService, type DependencyReport, OutboundRow } from '../data/services/dependencies.service';
import { partName } from './part-names';

/** A state's tone, and its place in the table: what does not answer stands first. */
const PART_TONE: Record<CapabilityRow['state'], Tone> = { unavailable: 'danger', unknown: 'neutral', available: 'good', disabled: 'neutral' };
const SERVICE_TONE: Record<OutboundRow['state'], Tone> = { open: 'danger', half_open: 'warning', closed: 'good' };

function problemsFirst<R extends { state: string }>(rows: readonly R[], tones: Record<string, Tone>): R[] {
  return [...rows].sort((a, b) => Object.keys(tones).indexOf(a.state) - Object.keys(tones).indexOf(b.state));
}

/**
 * AB6-T9 — the services this deployment needs: each part of Attome with its
 * state, and each outside service with how often its calls failed in the last
 * hour. What does not answer stands first. Webhooks lead to the messages that
 * were not delivered, where they are read and sent again.
 */
@Component({
  selector: 'xrm-dependencies',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack" data-dependencies>
      <base-page-header [heading]="'dependenciesAdmin.title' | translate" [lead]="'dependenciesAdmin.intro' | translate" />
      <h2>{{ 'dependenciesAdmin.capabilities' | translate }}</h2>
      <base-data-table [columns]="partColumns()" [rows]="parts()" rowKey="capability" [searchable]="false" [error]="error()" [loading]="loading()"
                       [label]="'dependenciesAdmin.capabilities' | translate" testId="parts" (retry)="load()">
        <ng-template [baseCell]="parts()" column="state" let-row>
          <base-status [state]="row.state" [tone]="partTone[row.state]" [label]="'dependenciesAdmin.capabilityState.' + row.state | translate" />
        </ng-template>
      </base-data-table>
      @if (!error()) {
        <h2>{{ 'dependenciesAdmin.outbound' | translate }}</h2>
        <base-data-table [columns]="serviceColumns()" [rows]="services()" rowKey="service" [searchable]="false" [loading]="loading()"
                         [label]="'dependenciesAdmin.outbound' | translate" testId="services"
                         [emptyHeading]="'dependenciesAdmin.noOutbound' | translate" [emptyText]="'dependenciesAdmin.noOutboundText' | translate">
          <ng-template [baseCell]="services()" column="state" let-row>
            <base-status [state]="row.state" [tone]="serviceTone[row.state]" [label]="'dependenciesAdmin.breakerState.' + row.state | translate" />
          </ng-template>
        </base-data-table>
        <p class="muted">{{ 'dependenciesAdmin.perNode' | translate }}</p>
      }
    </section>
  `,
})
export class DependenciesComponent {
  private readonly svc = inject(DependenciesService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly partTone = PART_TONE;
  protected readonly serviceTone = SERVICE_TONE;
  private readonly report = signal<DependencyReport | null>(null);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);

  readonly parts = computed(() => problemsFirst(this.report()?.capabilities?.gated_routes ?? [], PART_TONE));
  readonly services = computed(() => problemsFirst(this.report()?.outbound ?? [], SERVICE_TONE));

  readonly partColumns = computed<DataColumn<CapabilityRow>[]>(() => [
    { key: 'capability', label: this.lang.translate('dependenciesAdmin.capability'), value: row => partName(row.capability, this.lang) },
    { key: 'state', label: this.lang.translate('dependenciesAdmin.state') },
    { key: 'consecutive_failures', label: this.lang.translate('dependenciesAdmin.failures'), kind: 'number' },
  ]);
  readonly serviceColumns = computed<DataColumn<OutboundRow>[]>(() => [
    { key: 'service', label: this.lang.translate('dependenciesAdmin.service'), value: row => partName(row.service, this.lang),
      link: row => row.service === 'webhook' ? '/xrm/admin/jobs/dead-letters' : null },
    { key: 'state', label: this.lang.translate('dependenciesAdmin.state') },
    { key: 'error_rate', label: this.lang.translate('dependenciesAdmin.errorRate'), kind: 'text',
      value: row => row.error_rate === null || row.error_rate === undefined ? null : this.format.percent(row.error_rate) },
    { key: 'retries_1h', label: this.lang.translate('dependenciesAdmin.retries'), kind: 'number' },
    { key: 'endpoints', label: this.lang.translate('dependenciesAdmin.endpoints'), kind: 'number', wideOnly: true },
  ]);

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.svc.report().subscribe({
      next: report => { this.report.set(report); this.loading.set(false); },
      error: (e: ApiError) => { this.error.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }
}
