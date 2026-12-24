import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, LocalFormat, SdkService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { map } from 'rxjs';

import { readerName } from './event-readers';

/** `attome_core::change_feed::ConsumerHealth`. */
export interface ConsumerHealth {
  consumer: string;
  kind: 'internal' | 'external';
  status: 'active' | 'expired';
  lag_events: number;
  lag_seconds: number;
  last_read_at: string;
  last_event_at: string | null;
  max_lag_hours: number;
}

/** Seconds a reader may be behind before it is flagged, as the alert has it. */
export const LAG_ALERT_SECONDS = 300;

export function isLagging(reader: ConsumerHealth): boolean {
  return reader.status === 'expired' || reader.lag_seconds > LAG_ALERT_SECONDS;
}

/** Y7-T6: everything that follows record changes and how far it has read, those behind first. */
@Component({
  selector: 'xrm-events-monitor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'eventsMonitor.title' | translate" [lead]="'eventsMonitor.lead' | translate" />
      <base-data-table rowKey="consumer" testId="event-readers" [columns]="columns()" [rows]="readers.value()" [error]="readers.error()"
                       [label]="'eventsMonitor.title' | translate" [emptyHeading]="'eventsMonitor.none' | translate" (retry)="turn.set(turn() + 1)" />
    </section>
  `,
})
export class EventsMonitorComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  protected readonly turn = signal(1);
  protected readonly readers = answerTo(() => this.turn(), () =>
    this.sdk.get<{ items: ConsumerHealth[] }>('/api/v1/admin/change-feed/consumers').pipe(
      map(page => [...page.items].sort((a, b) => Number(isLagging(b)) - Number(isLagging(a)) || b.lag_seconds - a.lag_seconds))));

  protected readonly columns = computed<DataColumn<ConsumerHealth>[]>(() => {
    const say = (key: string) => this.lang.translate(`eventsMonitor.${key}`);
    const state = (row: ConsumerHealth) => row.status === 'expired' ? 'expired' : isLagging(row) ? 'behind' : 'active';
    return [
      { key: 'consumer', label: say('reader'), value: row => readerName(row.consumer, this.lang.current()) },
      { key: 'kind', label: say('kind'), value: row => say(`kinds.${row.kind}`), choose: say('kinds.all') },
      { key: 'status', label: say('state'), kind: 'status', value: row => say(`states.${state(row)}`),
        tone: row => ({ active: 'good', behind: 'warning', expired: 'danger' } as const)[state(row)] },
      { key: 'lag_events', label: say('unread'), kind: 'number' },
      { key: 'lag_seconds', label: say('behind'), kind: 'number', written: row => row.lag_seconds < 60 ? '' : this.format.duration(row.lag_seconds * 1000) },
      { key: 'last_read_at', label: say('read'), kind: 'ago' },
    ];
  });
}
