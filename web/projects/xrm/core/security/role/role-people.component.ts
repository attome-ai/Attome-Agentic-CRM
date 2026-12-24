import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { StepUpService } from '@attome/base/step-up';
import { type DataColumn, DataTableComponent, OutcomeComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { GiveRoleComponent } from '../give-role.component';
import { type RoleUserItem, SecurityAdminService } from '../security-admin.service';

/** The people who were given a role themselves, not through a team. */
@Component({
  selector: 'xrm-role-people',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, GiveRoleComponent, OutcomeComponent, RowActionsDirective, TranslatePipe],
  template: `
    <div class="section-header"><p class="muted">{{ 'rolePeople.lead' | translate }}</p>
      @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-give-role (click)="giving.set(true)">{{ 'rolePeople.add' | translate }}</button> }
    </div>
    <base-outcome [work]="work" />
    <base-data-table testId="role-people" sort="person" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'rolePeople.title' | translate" [emptyHeading]="'rolePeople.none' | translate">
      <button emptyAction type="button" class="btn btn-primary" data-give-role (click)="giving.set(true)">{{ 'rolePeople.add' | translate }}</button>
      <ng-template [baseRowActions]="found.value()" let-row>
        <button type="button" class="btn-text" [attr.data-take]="row.user_id" [disabled]="work.busy()" (click)="take(row)">{{ 'rolePeople.take' | translate }}</button>
      </ng-template>
    </base-data-table>
    @if (giving()) { <xrm-give-role [role]="role()" [lead]="name()" (given)="given($event)" (closed)="giving.set(false)" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class RolePeopleComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly stepUp = inject(StepUpService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);

  readonly role = input.required<string>();
  /** The role by name. */
  readonly name = input('');

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ role: this.role(), turn: this.turn() }), ({ role }) => this.service.listRoleUsers(role));
  protected readonly work = pageWork(() => this.reload());
  protected readonly giving = signal(false);

  protected readonly columns = computed<DataColumn<RoleUserItem>[]>(() => [
    { key: 'person', label: this.lang.translate('rolePeople.person'), value: row => this.nameOf(row), note: row => (row.email === this.nameOf(row) ? null : row.email), link: row => `/xrm/admin/security/users?id=${row.user_id}` },
    { key: 'granted_on', label: this.lang.translate('rolePeople.since'), kind: 'day' },
  ]);

  private nameOf(row: RoleUserItem): string { return row.user_name?.trim() || this.names.record(PERSON, row.user_id) || row.email || this.lang.translate('names.unnamed'); }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected given(said: string): void {
    this.giving.set(false);
    this.work.clear();
    this.work.done.set(said);
    this.reload();
  }

  protected async take(row: RoleUserItem): Promise<void> {
    const [name, role] = [this.nameOf(row), this.name()];
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('rolePeople.takeTitle'), message: this.lang.translate('rolePeople.takeAsk', { name, role }),
      confirmText: this.lang.translate('rolePeople.take'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.stepUp.run('role_change', () => this.service.removeUserRole(row.user_id, this.role())), this.lang.translate('rolePeople.taken', { name }));
  }
}
