import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { DayPipe, LangService, LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, PageHeaderComponent, StatusComponent, type Tone } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { type ClientSummary, IntegrationClientsService } from './integration-clients.service';
import { NewClientComponent } from './new-client.component';

/** For how many days before its end a client is marked: its owner is reminded then too. */
const SOON_DAYS = 14;
export const STATE_TONES: Record<ClientSummary['status'], Tone> = { active: 'good', suspended: 'warning', revoked: 'danger' };

/** Other systems that work with this one: who answers for each, how it signs in, and whether it is still used. */
@Component({
  selector: 'xrm-integration-clients',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, DayPipe, NewClientComponent, PageHeaderComponent, StatusComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'integrationClients.title' | translate" [lead]="'integrationClients.lead' | translate">
        @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-new (click)="making.set(true)">{{ 'integrationClients.new' | translate }}</button> }
      </base-page-header>
      <base-data-table testId="integration-clients" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'integrationClients.title' | translate"
                       [emptyHeading]="'integrationClients.none' | translate" [emptyText]="'integrationClients.noneText' | translate">
        <button emptyAction type="button" class="btn btn-primary" data-new (click)="making.set(true)">{{ 'integrationClients.new' | translate }}</button>
        <ng-template [baseCell]="found.value()" column="expires_at" let-row>
          @if (row.expires_at; as end) { @if (isSoon(end)) { <base-status tone="warning" [label]="lastDay(end) | day" /> } @else { {{ lastDay(end) | day }} } } @else { — }
        </ng-template>
      </base-data-table>
    </section>
    @if (making()) { <xrm-new-client (made)="open($event)" (closed)="making.set(false)" /> }
  `,
})
export class IntegrationClientsComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly records = inject(RecordNames);
  private readonly router = inject(Router);

  protected readonly turn = signal(0);
  protected readonly making = signal(false);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.list());
  protected readonly columns = computed<DataColumn<ClientSummary>[]>(() => {
    const say = (key: string) => this.lang.translate(`integrationClients.${key}`);
    return [
      { key: 'name', label: say('name'), link: row => `/xrm/admin/s2s/clients/${row.id}`, note: row => row.purpose ?? row.client_id },
      { key: 'status', label: say('state'), kind: 'status', value: row => say(`states.${row.status}`), tone: row => STATE_TONES[row.status], choose: say('everyState') },
      { key: 'environment', label: say('environment'), value: row => (row.environment ? say(`environments.${row.environment}`) : null), choose: say('everyEnvironment'), wideOnly: true },
      { key: 'owner_user_ref', label: say('owner'), value: row => (row.owner_user_ref ? this.records.record(PERSON, row.owner_user_ref) : null) },
      { key: 'methods', label: say('signsIn'), value: row => (row.methods.length ? this.format.list(row.methods.map(method => say(`methods.${method}`))) : say('methods.none')), wideOnly: true },
      { key: 'expires_at', label: say('lastDay'), kind: 'day' },
      { key: 'last_used_at', label: say('lastUsed'), kind: 'ago', wideOnly: true },
    ];
  });

  protected lastDay(end: string): string { return this.format.lastDay(end); }
  protected isSoon(end: string): boolean { return this.lastDay(end) <= addDays(this.format.today(), SOON_DAYS); }

  protected open(id: string): void {
    this.making.set(false);
    void this.router.navigate(['/xrm/admin/s2s/clients', id]);
  }
}
