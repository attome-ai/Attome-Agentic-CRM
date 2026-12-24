import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LangService, TranslatePipe, compareText } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type ComboOption, type DataColumn, DataTableComponent, OutcomeComponent, PageHeaderComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ConflictRule, SECURITY_FLAGS, SecurityAdminService, SwitchedOffComponent } from '@attome/xrm/core/security';
import { EntityNames, PERSON, PrivilegeNames, RecordNames } from '@attome/xrm/core/shipped-names';
import { forkJoin } from 'rxjs';

import type { ConflictKind } from './conflict-side.component';
import { NewConflictComponent } from './new-conflict.component';
import { setName } from './permission-set.component';

interface Clash { id: string; person: string; user_id: string; rule: string; reason: string }

/** Roles and permissions nobody should have together, and who has them together today. */
@Component({
  selector: 'xrm-role-conflicts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, NewConflictComponent, OutcomeComponent, PageHeaderComponent, RowActionsDirective, SwitchedOffComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'roleConflicts.title' | translate" [lead]="'roleConflicts.lead' | translate">
        @if (on() && rules()?.length) { <button type="button" class="btn btn-primary" data-new-rule (click)="adding.set(true)">{{ 'roleConflicts.add' | translate }}</button> }
      </base-page-header>
      @if (!on()) { <xrm-switched-off [feature]="feature" [heading]="'roleConflicts.offTitle' | translate" [text]="'roleConflicts.offText' | translate" /> }
      @else {
        <base-outcome [work]="work" />
        <h2>{{ 'roleConflicts.rules' | translate }}</h2>
        <base-data-table testId="conflict-rules" [columns]="columns()" [rows]="rules()" [error]="found.error()" (retry)="reload()" [label]="'roleConflicts.rules' | translate" [emptyHeading]="'roleConflicts.noRules' | translate" [emptyText]="'roleConflicts.noRulesText' | translate">
          <button emptyAction type="button" class="btn btn-primary" data-new-rule (click)="adding.set(true)">{{ 'roleConflicts.add' | translate }}</button>
          <ng-template [baseRowActions]="rules()" let-row>
            <button type="button" class="btn-text" [attr.data-delete]="row.id" [disabled]="work.busy()" (click)="drop(row)">{{ 'roleConflicts.delete' | translate }}</button>
          </ng-template>
        </base-data-table>
        @if (rules()?.length) {
          <h2>{{ 'roleConflicts.today' | translate }}</h2>
          <base-data-table testId="conflicts-today" sort="person" [columns]="todayColumns()" [rows]="today()" [error]="found.error()" (retry)="reload()" [label]="'roleConflicts.today' | translate" [emptyHeading]="'roleConflicts.nobody' | translate" />
        }
      }
    </section>
    @if (adding() && choices(); as all) { <xrm-new-conflict [choices]="all" (made)="made()" (closed)="adding.set(false)" /> }
  `,
})
export class RoleConflictsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly privileges = inject(PrivilegeNames);
  private readonly records = inject(RecordNames);

  protected readonly feature = SECURITY_FLAGS.roleConflicts;
  protected readonly on = computed(() => this.flags.isOn(this.feature));
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => (this.on() ? { turn: this.turn() } : null), () => forkJoin({
    rules: this.service.listConflictRules(), today: this.service.listCurrentConflicts(),
    roles: this.service.listRoles(), privileges: this.service.listPrivileges(), sets: this.service.listPermissionSets(),
  }));
  protected readonly rules = computed(() => this.found.value()?.rules);
  protected readonly adding = signal(false);
  protected readonly work = pageWork(() => this.reload());

  /** What a side can name, by name. */
  protected readonly choices = computed<Record<ConflictKind, ComboOption[]> | null>(() => {
    const all = this.found.value();
    if (!all) return null;
    const sorted = (options: ComboOption[]) => options.sort((a, b) => compareText(a.label, b.label));
    return {
      role: sorted(all.roles.map(role => ({ value: role.id, label: this.names.shipped(role.name) }))),
      privilege: sorted(all.privileges.map(one => ({ value: one.id, label: this.privileges.of(one.key, one.name) }))),
      set: sorted(all.sets.map(set => ({ value: set.id, label: setName(set, this.lang.current()) }))),
    };
  });
  protected readonly columns = computed<DataColumn<ConflictRule>[]>(() => {
    const say = (key: string) => this.lang.translate(`roleConflicts.${key}`);
    const kind = (side: string) => say(`kinds.${side}`);
    return [
      { key: 'left', label: say('first'), value: rule => this.sideName(rule.left_kind, rule.left_ref), note: rule => kind(rule.left_kind) },
      { key: 'right', label: say('second'), value: rule => this.sideName(rule.right_kind, rule.right_ref), note: rule => kind(rule.right_kind) },
      { key: 'mode', label: say('mode'), value: rule => say(`modes.${rule.mode}`) },
      { key: 'reason', label: say('reason') },
    ];
  });
  protected readonly today = computed<Clash[] | undefined>(() => this.found.value()?.today.map(({ rule_id, user_id }) => {
    const rule = this.rules()?.find(one => one.id === rule_id);
    return {
      id: `${rule_id}:${user_id}`, user_id, person: this.records.record(PERSON, user_id) || this.lang.translate('names.unnamed'), reason: rule?.reason ?? '',
      rule: rule ? this.lang.translate('roleConflicts.both', { first: this.sideName(rule.left_kind, rule.left_ref), second: this.sideName(rule.right_kind, rule.right_ref) }) : '',
    };
  }));
  protected readonly todayColumns = computed<DataColumn<Clash>[]>(() => [
    { key: 'person', label: this.lang.translate('roleConflicts.person'), link: clash => `/xrm/admin/security/users?id=${clash.user_id}` },
    { key: 'rule', label: this.lang.translate('roleConflicts.has') },
    { key: 'reason', label: this.lang.translate('roleConflicts.reason') },
  ]);

  constructor() { this.flags.ensureLoaded(); }

  private sideName(kind: string, ref: string): string {
    return this.choices()?.[kind as ConflictKind]?.find(option => option.value === ref)?.label ?? this.lang.translate('roleConflicts.goneSide');
  }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected made(): void {
    this.adding.set(false);
    this.work.clear();
    this.work.done.set(this.lang.translate('roleConflicts.created'));
    this.reload();
  }

  protected async drop(rule: ConflictRule): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('roleConflicts.deleteTitle'),
      message: this.lang.translate('roleConflicts.deleteAsk', { first: this.sideName(rule.left_kind, rule.left_ref), second: this.sideName(rule.right_kind, rule.right_ref) }),
      confirmText: this.lang.translate('roleConflicts.delete'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.deleteConflictRule(rule.id), this.lang.translate('roleConflicts.deleted'));
  }
}
