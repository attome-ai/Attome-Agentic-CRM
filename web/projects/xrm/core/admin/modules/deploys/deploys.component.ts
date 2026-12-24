import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

/** `attome_server::deploy_event::DeployEvent`. */
export interface DeployEvent {
  id: string;
  node: string;
  version: string;
  kind: 'start' | 'drain' | 'restart';
  started_by: string | null;
  started_at: string;
  finished_at: string | null;
  failed_requests: number | null;
}

/** Seconds from start to finish, or null while still running. */
export function durationSeconds(event: DeployEvent): number | null {
  if (!event.finished_at) return null;
  const ms = Date.parse(event.finished_at) - Date.parse(event.started_at);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null;
}

/** AB7-T9: when each server started or stopped, how long it took and what it cost the people using it. */
@Component({
  selector: 'xrm-deploys',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  template: `
    <h2>{{ 'deploysPage.title' | translate }}</h2>
    <base-data-table testId="restarts" [columns]="columns()" [rows]="events.value()" [error]="events.error()" [pageSize]="10" [searchFrom]="1000"
                     [label]="'deploysPage.title' | translate" [emptyHeading]="'deploysPage.none' | translate" (retry)="turn.set(turn() + 1)" />
  `,
  host: { class: 'page-stack' },
})
export class DeploysComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly turn = signal(1);
  protected readonly events = answerTo(() => this.turn(), () => this.sdk.get<{ items: DeployEvent[] }>('/api/v1/admin/deploys').pipe(map(page => page.items)));

  protected readonly columns = computed<DataColumn<DeployEvent>[]>(() => {
    const say = (key: string) => this.lang.translate(`deploysPage.${key}`);
    return [
      { key: 'started_at', label: say('when'), kind: 'moment' },
      { key: 'kind', label: say('what'), value: event => say(`kinds.${event.kind}`), note: event => event.started_by },
      { key: 'node', label: say('server'), kind: 'code' },
      { key: 'version', label: say('version') },
      { key: 'took', label: say('took'), kind: 'number', value: durationSeconds, written: event => this.took(durationSeconds(event) ?? 0) },
      { key: 'failed_requests', label: say('failed'), kind: 'status', value: event => event.failed_requests ? this.format.number(event.failed_requests) : null, tone: () => 'danger' },
    ];
  });

  private took(seconds: number): string {
    return seconds < 120 ? this.format.number(seconds, { style: 'unit', unit: 'second', unitDisplay: 'long' }) : this.format.duration(seconds * 1000);
  }
}
