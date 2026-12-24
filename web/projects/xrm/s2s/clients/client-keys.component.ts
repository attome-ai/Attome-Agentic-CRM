import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ATTOME_CONFIG, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CopyComponent, type DataColumn, DataTableComponent, OutcomeComponent, RowActionsDirective, SecretOnceComponent, pageWork } from '@attome/base/ui';

import { ClientProvidersComponent } from './client-providers.component';
import { ClientTokensComponent } from './client-tokens.component';
import { type ClientKey, type IntegrationClient, IntegrationClientsService, type NewKey, type TrustedProvider } from './integration-clients.service';
import { secretParts } from './new-client.component';

/** A client has room for two keys, so that a new one can take over before the old one goes. */
const SLOTS = ['primary', 'secondary'];

/** How a client signs in: its keys, and the two ways that need no shared secret. */
@Component({
  selector: 'xrm-client-keys',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ClientProvidersComponent, ClientTokensComponent, CopyComponent, DataTableComponent, OutcomeComponent, RowActionsDirective, SecretOnceComponent, TranslatePipe],
  template: `
    <base-outcome [work]="work" />
    <div class="section-header"><div><h2>{{ 'integrationClients.keys.title' | translate }}</h2><p class="muted">{{ (free() ? 'integrationClients.keys.renew' : 'integrationClients.keys.both') | translate }}</p></div>
      @if (free() && active().length) { <button type="button" class="btn" data-new-key [disabled]="work.busy()" (click)="make()">{{ 'integrationClients.keys.new' | translate }}</button> }</div>
    <base-data-table testId="client-keys" rowKey="public_id" [columns]="columns()" [rows]="active()" [label]="'integrationClients.keys.title' | translate" [emptyHeading]="'integrationClients.keys.none' | translate">
      <button emptyAction type="button" class="btn btn-primary" data-new-key [disabled]="work.busy()" (click)="make()">{{ 'integrationClients.keys.new' | translate }}</button>
      <ng-template [baseRowActions]="active()" let-row><button type="button" class="btn-text" [attr.data-revoke]="row.public_id" [disabled]="work.busy()" (click)="revoke(row)">{{ 'integrationClients.keys.revoke' | translate }}</button></ng-template>
    </base-data-table>
    <section class="card"><h2>{{ 'integrationClients.reach' | translate }}</h2>
      <dl class="facts">
        <dt>{{ 'integrationClients.server' | translate }}</dt><dd><code dir="ltr">{{ server }}</code>&ngsp;<base-copy [text]="server" /></dd>
        <dt>{{ 'integrationClients.tokenAddress' | translate }}</dt><dd><code dir="ltr" data-token-address>{{ tokens }}</code>&ngsp;<base-copy [text]="tokens" /></dd>
        <dt>{{ 'integrationClients.clientId' | translate }}</dt><dd><code dir="ltr">{{ client().client_id }}</code>&ngsp;<base-copy [text]="client().client_id" /></dd>
      </dl>
    </section>
    <xrm-client-tokens [client]="client()" (saved)="changed.emit()" />
    <xrm-client-providers [client]="client().id" [providers]="providers()" (changed)="changed.emit()" />
    @if (secret(); as key) { <base-secret-once [heading]="'integrationClients.keys.secretTitle' | translate" [parts]="parts(key)" (closed)="secret.set(null)" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ClientKeysComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  protected readonly server = new URL('/', inject(ATTOME_CONFIG).apiUrl || location.origin).origin;
  protected readonly tokens = `${this.server}/api/v1/oauth/token`;

  readonly client = input.required<IntegrationClient>();
  readonly providers = input.required<readonly TrustedProvider[]>();
  readonly changed = output<void>();

  protected readonly active = computed(() => this.client().keys.filter(key => key.status === 'active'));
  protected readonly free = computed(() => SLOTS.find(slot => !this.active().some(key => key.slot === slot)));
  protected readonly secret = signal<NewKey | null>(null);
  protected readonly work = pageWork(() => this.changed.emit());
  protected readonly columns = computed<DataColumn<ClientKey>[]>(() => {
    const say = (key: string) => this.lang.translate(`integrationClients.keys.${key}`);
    return [
      { key: 'public_id', label: say('id'), kind: 'code' },
      { key: 'secret_last4', label: say('secret'), kind: 'code', written: row => (row.secret_last4 ? `…${row.secret_last4}` : '—') },
      { key: 'created_at', label: say('made'), kind: 'day' },
      { key: 'last_used_at', label: this.lang.translate('integrationClients.lastUsed'), kind: 'ago' },
    ];
  });

  protected parts(key: NewKey) { return secretParts(this.lang, this.client().client_id, key); }

  protected async make(): Promise<void> {
    const slot = this.free();
    if (!slot) return;
    const done = await this.work.run(this.service.newKey(this.client().id, slot));
    if (done) this.secret.set(done.answer);
  }

  protected async revoke({ slot, public_id }: ClientKey): Promise<void> {
    const only = this.active().length === 1;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('integrationClients.keys.revokeTitle', { id: public_id }), message: this.lang.translate(`integrationClients.keys.${only ? 'revokeLast' : 'revokeAsk'}`),
      confirmText: this.lang.translate('integrationClients.keys.revoke'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.revokeKey(this.client().id, slot), this.lang.translate('integrationClients.keys.revoked'));
  }
}
