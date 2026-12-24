import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';

import { type ClientRequest, IntegrationClientsService } from './integration-clients.service';

const PAGE = 50;

/** What a client asked of the server, the newest first. */
@Component({
  selector: 'xrm-client-requests',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  template: `
    <base-data-table testId="client-requests" [columns]="columns()" [rows]="found.value()?.items" [total]="found.value()?.total ?? 0" [at]="page()" [pageSize]="size" (turned)="page.set($event)"
                     [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'integrationClients.tab.requests' | translate"
                     [emptyHeading]="'integrationClients.requests.none' | translate" [emptyText]="'integrationClients.requests.noneText' | translate" />
  `,
})
export class ClientRequestsComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  readonly client = input.required<string>();

  protected readonly size = PAGE;
  protected readonly turn = signal(0);
  protected readonly page = linkedSignal<string, number>({ source: this.client, computation: () => 1 });
  protected readonly found = answerTo(() => ({ client: this.client(), page: this.page(), turn: this.turn() }), ({ client, page }) => this.service.requests(client, page, PAGE));
  protected readonly columns = computed<DataColumn<ClientRequest>[]>(() => {
    const say = (key: string) => this.lang.translate(`integrationClients.requests.${key}`);
    return [
      { key: 'created_at', label: say('when'), kind: 'moment', sortable: false },
      { key: 'path', label: say('request'), kind: 'code', value: row => `${row.method} ${row.path}`, sortable: false },
      { key: 'status_code', label: say('answer'), kind: 'status', value: row => this.answer(row), tone: row => (!row.status_code || row.status_code >= 500 ? 'danger' : row.status_code >= 400 ? 'warning' : 'good'), sortable: false },
      { key: 'response_time_ms', label: say('took'), value: row => (row.response_time_ms === null ? null : this.format.number(row.response_time_ms, { style: 'unit', unit: 'millisecond' })), sortable: false, wideOnly: true },
      { key: 'ip_address', label: say('from'), kind: 'code', sortable: false, wideOnly: true },
    ];
  });

  /** How it went in words, with the code whoever runs the other system will look for. */
  private answer({ status_code }: ClientRequest): string {
    if (!status_code) return this.lang.translate('integrationClients.requests.noAnswer');
    const how = status_code < 400 ? 'ok' : status_code === 401 || status_code === 403 ? 'refused' : status_code === 404 ? 'missing' : status_code === 429 ? 'tooMany' : status_code < 500 ? 'wrong' : 'failed';
    return `${this.lang.translate(`integrationClients.requests.answers.${how}`)} (${status_code})`;
  }
}
