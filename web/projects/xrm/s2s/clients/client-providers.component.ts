import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';

import { IntegrationClientsService, type TrustedProvider } from './integration-clients.service';

const PARTS = ['issuer', 'audience', 'subject', 'jwks_uri'] as const;
const EMPTY: Omit<TrustedProvider, 'id'> = { issuer: '', audience: '', subject: '', jwks_uri: '' };

/** Providers, like the cloud another system runs in, whose tokens let it in as this client. */
@Component({
  selector: 'xrm-client-providers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, OutcomeComponent, RowActionsDirective, TranslatePipe],
  template: `
    <div class="section-header"><div><h2>{{ 'integrationClients.providers.title' | translate }}</h2><p class="muted">{{ 'integrationClients.providers.lead' | translate }}</p></div>
      <button type="button" class="btn" data-add-provider (click)="open()">{{ 'integrationClients.providers.add' | translate }}</button></div>
    @if (!adding()) { <base-outcome [work]="work" /> }
    @if (providers().length) {
      <base-data-table testId="client-providers" sort="issuer" [columns]="columns()" [rows]="providers()" [label]="'integrationClients.providers.title' | translate">
        <ng-template [baseRowActions]="providers()" let-row><button type="button" class="btn-text" [attr.data-remove]="row.id" [disabled]="work.busy()" (click)="drop(row)">{{ 'integrationClients.remove' | translate }}</button></ng-template>
      </base-data-table>
    }
    @if (adding()) {
      <base-modal side testId="add-provider" [open]="true" [heading]="'integrationClients.providers.add' | translate" [lead]="'integrationClients.providers.addLead' | translate" (closed)="adding.set(false)">
        <form id="add-provider" class="field-stack" (submit)="$event.preventDefault(); add()">
          @for (one of parts; track one) {
            <label class="field"><span>{{ 'integrationClients.providers.' + one | translate }}</span>
              <input required [type]="one === 'jwks_uri' ? 'url' : 'text'" dir="ltr" autocomplete="off" [attr.data-part]="one" [value]="draft()[one]" (input)="patch(one, $any($event.target).value)" /><span class="hint">{{ 'integrationClients.providers.hint.' + one | translate }}</span></label>
          }
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="add-provider" class="btn btn-primary" data-save-provider [disabled]="work.busy() || !ready()">{{ 'integrationClients.providers.add' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ClientProvidersComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);

  readonly client = input.required<string>();
  readonly providers = input.required<readonly TrustedProvider[]>();
  readonly changed = output<void>();

  protected readonly parts = PARTS;
  protected readonly adding = signal(false);
  protected readonly draft = signal(EMPTY);
  protected readonly ready = computed(() => PARTS.every(one => !!this.draft()[one].trim()));
  protected readonly work = pageWork(() => this.changed.emit());
  protected readonly columns = computed<DataColumn<TrustedProvider>[]>(() => PARTS.slice(0, 3).map(key => ({ key, label: this.lang.translate(`integrationClients.providers.${key}`), kind: 'code' })));

  protected open(): void {
    this.work.clear();
    this.draft.set(EMPTY);
    this.adding.set(true);
  }
  protected patch(part: typeof PARTS[number], value: string): void { this.draft.update(draft => ({ ...draft, [part]: value })); }

  protected async add(): Promise<void> {
    if (!this.ready()) return;
    const { issuer, audience, subject, jwks_uri } = this.draft();
    const done = await this.work.run(this.service.trust(this.client(), { issuer: issuer.trim(), audience: audience.trim(), subject: subject.trim(), jwks_uri: jwks_uri.trim() }), this.lang.translate('integrationClients.providers.added'));
    if (done) this.adding.set(false);
  }

  protected async drop({ id, issuer }: TrustedProvider): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('integrationClients.providers.removeTitle'), message: this.lang.translate('integrationClients.providers.removeAsk', { issuer }),
      confirmText: this.lang.translate('integrationClients.remove'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.distrust(this.client(), id), this.lang.translate('integrationClients.providers.removed'));
  }
}
