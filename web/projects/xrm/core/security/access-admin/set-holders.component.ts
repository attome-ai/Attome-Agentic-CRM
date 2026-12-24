import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type PermissionSetAssignment, SecurityAdminService } from '@attome/xrm/core/security';
import { PERSON, RecordNames } from '@attome/xrm/core/shipped-names';

import { GiveSetComponent } from './give-set.component';

/** The people and teams that have a permission set. */
@Component({
  selector: 'xrm-set-holders',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, GiveSetComponent, OutcomeComponent, RowActionsDirective, TranslatePipe],
  template: `
    <div class="section-header"><p class="muted">{{ 'permissionSets.holdersLead' | translate }}</p>
      @if (found.value()?.length) { <button type="button" class="btn btn-primary" data-give-set (click)="giving.set(true)">{{ 'permissionSets.give' | translate }}</button> }
    </div>
    <base-outcome [work]="work" />
    <base-data-table testId="set-holders" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'permissionSets.tabs.people' | translate" [emptyHeading]="'permissionSets.nobody' | translate">
      <button emptyAction type="button" class="btn btn-primary" data-give-set (click)="giving.set(true)">{{ 'permissionSets.give' | translate }}</button>
      <ng-template [baseRowActions]="found.value()" let-row>
        <button type="button" class="btn-text" [attr.data-take]="row.id" [disabled]="work.busy()" (click)="take(row)">{{ 'rolePeople.take' | translate }}</button>
      </ng-template>
    </base-data-table>
    @if (giving()) { <xrm-give-set [set]="set()" [name]="name()" (given)="given()" (closed)="giving.set(false)" /> }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class SetHoldersComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly format = inject(LocalFormat);

  readonly set = input.required<string>();
  /** The set by name. */
  readonly name = input('');

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ set: this.set(), turn: this.turn() }), ({ set }) => this.service.listPermissionSetAssignments(set));
  protected readonly work = pageWork(() => this.reload());
  protected readonly giving = signal(false);
  protected readonly columns = computed<DataColumn<PermissionSetAssignment>[]>(() => {
    const say = (key: string) => this.lang.translate(key);
    return [
      { key: 'holder', label: say('permissionSets.holder'), value: row => this.nameOf(row), link: row => (row.team_id ? `/xrm/entity/team/form?id=${row.team_id}` : `/xrm/admin/security/users?id=${row.user_id}`) },
      { key: 'kind', label: say('permissionSets.kind'), value: row => say(row.team_id ? 'permissionSets.team' : 'permissionSets.person'), choose: say('permissionSets.everyKind') },
      { key: 'created_at', label: say('rolePeople.since'), kind: 'day' },
      { key: 'ends_at', label: say('giveRole.until'), kind: 'day', value: row => this.format.lastDay(row.ends_at) },
      { key: 'reason', label: say('giveRole.reason'), wideOnly: true },
    ];
  });

  private nameOf(row: PermissionSetAssignment): string {
    return this.names.record(row.team_id ? 'team' : PERSON, row.team_id ?? row.user_id) || this.lang.translate('names.unnamed');
  }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected given(): void {
    this.giving.set(false);
    this.work.clear();
    this.work.done.set(this.lang.translate('permissionSets.given'));
    this.reload();
  }

  protected async take(row: PermissionSetAssignment): Promise<void> {
    const name = this.nameOf(row);
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('permissionSets.takeTitle'), message: this.lang.translate('permissionSets.takeAsk', { name, set: this.name() }),
      confirmText: this.lang.translate('rolePeople.take'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.removePermissionSetAssignment(this.set(), row.id), this.lang.translate('permissionSets.taken', { name }));
  }
}
