import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, ModalComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { EntityNames, PERSON, RecordNameComponent, ShippedNamePipe } from '@attome/xrm/core/shipped-names';

import { type ClientLimit, type IntegrationClient, IntegrationClientsService, RIGHTS, type Right } from './integration-clients.service';

/** What a client may do: what the roles of its account allow, and within that only the record types named here. */
@Component({
  selector: 'xrm-client-rights',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, ModalComponent, OutcomeComponent, RecordNameComponent, RouterLink, RowActionsDirective, ShippedNamePipe, TranslatePipe, TypePickerComponent],
  template: `
    @if (client().service_user_ref; as account) {
      <section class="card">
        <div class="section-header"><div><h2>{{ 'integrationClients.rights.roles' | translate }}</h2><p class="muted">{{ 'integrationClients.rights.rolesLead' | translate }}</p></div>
          <a class="btn" data-roles routerLink="/xrm/admin/security/users" [queryParams]="{ id: account }">{{ 'integrationClients.rights.change' | translate }}</a></div>
        <dl class="facts">
          <dt>{{ 'integrationClients.rights.account' | translate }}</dt><dd><xrm-record-name [entity]="person" [id]="account" /></dd>
          @if (roles(); as all) {
            <dt>{{ 'integrationClients.rights.held' | translate }}</dt>
            <dd data-held>@for (role of all; track role.id; let last = $last) { <a routerLink="/xrm/entity/role/form" [queryParams]="{ id: role.id }">{{ role.name | shippedName }}</a>{{ last ? '' : ', ' }} } @empty { {{ 'integrationClients.rights.noRole' | translate }} }</dd>
          }
        </dl>
      </section>
    }
    <div class="section-header"><div><h2>{{ 'integrationClients.rights.limits' | translate }}</h2><p class="muted">{{ (client().permissions.length ? 'integrationClients.rights.limited' : 'integrationClients.rights.open') | translate }}</p></div>
      <button type="button" class="btn" data-limit-new (click)="edit(null)">{{ 'integrationClients.rights.add' | translate }}</button></div>
    @if (!draft()) { <base-outcome [work]="work" /> }
    @if (client().permissions.length) {
      <base-data-table testId="client-limits" rowKey="entity_name" sort="entity_name" [columns]="columns()" [rows]="client().permissions" [label]="'integrationClients.rights.limits' | translate">
        <ng-template [baseRowActions]="client().permissions" let-row>
          <button type="button" class="btn-text" [attr.data-edit]="row.entity_name" (click)="edit(row)">{{ 'integrationClients.rights.edit' | translate }}</button>
          <button type="button" class="btn-text" [attr.data-remove]="row.entity_name" [disabled]="work.busy()" (click)="drop(row)">{{ 'integrationClients.remove' | translate }}</button>
        </ng-template>
      </base-data-table>
    }
    @if (draft(); as now) {
      <base-modal side testId="client-limit" [open]="true" [heading]="'integrationClients.rights.add' | translate" [lead]="'integrationClients.rights.addLead' | translate" (closed)="draft.set(null)">
        <form id="client-limit" class="field-stack" (submit)="$event.preventDefault(); save()">
          <div class="field"><label for="limit-type">{{ 'integrationClients.rights.type' | translate }}</label>
            <xrm-type-picker required inputId="limit-type" testId="limit-type" [disabled]="known(now.entity_name)" [value]="now.entity_name || null" (valueChange)="draft.set({ ...now, entity_name: $event ?? '' })" /></div>
          <fieldset><legend>{{ 'integrationClients.rights.may' | translate }}</legend>
            <div class="form-row-2">
              @for (right of rights; track right) { <label class="checkbox-row"><input type="checkbox" [attr.data-right]="right" [checked]="has(now, right)" (change)="allow(right, $any($event.target).checked)" />{{ 'integrationClients.rights.can.' + right | translate }}</label> }
            </div></fieldset>
          <base-outcome [work]="work" />
        </form>
        <ng-container modalActions>
          <button type="button" class="btn" (click)="draft.set(null)">{{ 'work.keep' | translate }}</button>
          <button type="submit" form="client-limit" class="btn btn-primary" data-save-limit [disabled]="work.busy() || !now.entity_name">{{ 'integrationClients.save' | translate }}</button>
        </ng-container>
      </base-modal>
    }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ClientRightsComponent {
  private readonly service = inject(IntegrationClientsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);

  readonly client = input.required<IntegrationClient>();
  /** The roles of its account; null when the reader may not see them. */
  readonly roles = input.required<readonly { id: string; name: string }[] | null>();
  readonly changed = output<void>();

  protected readonly person = PERSON;
  protected readonly rights = RIGHTS;
  protected readonly draft = signal<Omit<ClientLimit, 'id'> | null>(null);
  protected readonly work = pageWork(() => this.changed.emit());
  protected readonly columns = computed<DataColumn<ClientLimit>[]>(() => [
    { key: 'entity_name', label: this.lang.translate('integrationClients.rights.type'), value: row => this.names.label(row.entity_name) },
    ...RIGHTS.map((right): DataColumn<ClientLimit> => ({ key: `can_${right}`, label: this.lang.translate(`integrationClients.rights.can.${right}`), kind: 'yes-no' })),
  ]);

  protected known(type: string): boolean { return this.client().permissions.some(one => one.entity_name === type); }
  protected has(limit: Omit<ClientLimit, 'id'>, right: Right): boolean { return limit[`can_${right}`]; }
  protected allow(right: Right, on: boolean): void { this.draft.update(draft => draft && { ...draft, [`can_${right}`]: on }); }
  protected edit(limit: ClientLimit | null): void {
    this.work.clear();
    this.draft.set(limit ?? { entity_name: '', can_read: true, can_create: false, can_update: false, can_delete: false, can_export: false, can_bulk: false });
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    if (!draft?.entity_name) return;
    const { entity_name, can_read, can_create, can_update, can_delete, can_export, can_bulk } = draft;
    const done = await this.work.run(this.service.limit(this.client().id, { entity_name, can_read, can_create, can_update, can_delete, can_export, can_bulk }), this.lang.translate('integrationClients.saved'));
    if (done) this.draft.set(null);
  }

  protected async drop({ entity_name }: ClientLimit): Promise<void> {
    const last = this.client().permissions.length === 1;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('integrationClients.rights.removeTitle', { type: this.names.label(entity_name) }), message: this.lang.translate(`integrationClients.rights.${last ? 'removeLast' : 'removeAsk'}`),
      confirmText: this.lang.translate('integrationClients.remove'), cancelText: this.lang.translate('work.keep'), variant: last ? 'danger' : 'warning',
    });
    if (sure) await this.work.run(this.service.unlimit(this.client().id, entity_name), this.lang.translate('integrationClients.saved'));
  }
}
