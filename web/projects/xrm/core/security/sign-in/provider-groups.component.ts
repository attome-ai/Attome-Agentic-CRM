import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, RecordNames } from '@attome/xrm/core/shipped-names';

import { type OidcGroupMappingItem, SecurityAdminService } from '../security-admin.service';

/** The groups a provider reports, and the role or team each of them gives at sign-in. */
@Component({
  selector: 'xrm-provider-groups',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, OutcomeComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe],
  template: `
    <p class="muted">{{ 'oidcAdmin.groupsIntro' | translate }}</p>
    <base-outcome [work]="work" />
    @if (!readonly()) {
      <form class="card field-stack" (submit)="$event.preventDefault(); add(group)">
        <div class="form-row-3">
          <label class="field"><span>{{ 'oidcAdmin.claimValue' | translate }}</span><input #group required dir="ltr" autocomplete="off" data-group /></label>
          <div class="field"><label for="group-role">{{ 'oidcAdmin.role' | translate }}</label><xrm-record-picker entity="role" inputId="group-role" testId="group-role" [(value)]="role" /></div>
          <div class="field"><label for="group-team">{{ 'oidcAdmin.team' | translate }}</label><xrm-record-picker entity="team" inputId="group-team" testId="group-team" [(value)]="team" /></div>
        </div>
        <div class="btn-row"><button type="submit" class="btn" data-add-group [disabled]="work.busy() || (!role() && !team())">{{ 'oidcAdmin.addMapping' | translate }}</button></div>
      </form>
    }
    <base-data-table testId="provider-groups" sort="claim_value" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'oidcAdmin.tab.groups' | translate" [emptyHeading]="'oidcAdmin.noMappings' | translate">
      <ng-template [baseRowActions]="readonly() ? null : found.value()" let-row><button type="button" class="btn-text" [attr.data-remove]="row.claim_value" [disabled]="work.busy()" (click)="drop(row)">{{ 'oidcAdmin.remove' | translate }}</button></ng-template>
    </base-data-table>
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class ProviderGroupsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly records = inject(RecordNames);
  private readonly names = inject(EntityNames);

  readonly provider = input.required<string>();
  readonly readonly = input(false);

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ provider: this.provider(), turn: this.turn() }), ({ provider }) => this.service.listOidcGroupMappings(provider));
  protected readonly role = signal<string | null>(null);
  protected readonly team = signal<string | null>(null);
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<OidcGroupMappingItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`oidcAdmin.${key}`);
    return [
      { key: 'claim_value', label: say('claimValue'), kind: 'code' },
      { key: 'role_id', label: say('role'), value: row => this.names.shipped(this.records.record('role', row.role_id)) },
      { key: 'team_id', label: say('team'), value: row => this.records.record('team', row.team_id) },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async add(group: HTMLInputElement): Promise<void> {
    const claim_value = group.value.trim();
    if (!claim_value || (!this.role() && !this.team())) return;
    if (!await this.work.run(this.service.createOidcGroupMapping(this.provider(), { claim_value, role_id: this.role(), team_id: this.team() }), this.lang.translate('oidcAdmin.mappingAdded', { group: claim_value }))) return;
    group.value = '';
    this.role.set(null);
    this.team.set(null);
  }

  protected async drop({ id, claim_value }: OidcGroupMappingItem): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('oidcAdmin.removeGroupTitle', { group: claim_value }), message: this.lang.translate('oidcAdmin.removeGroupAsk'),
      confirmText: this.lang.translate('oidcAdmin.remove'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.deleteOidcGroupMapping(this.provider(), id), this.lang.translate('oidcAdmin.mappingRemoved', { group: claim_value }));
  }
}
