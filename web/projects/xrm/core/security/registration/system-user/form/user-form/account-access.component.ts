import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { type ApiComponents, LangService, MomentPipe, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { StepUpService } from '@attome/base/step-up';
import { MessageComponent, OutcomeComponent, pageWork } from '@attome/base/ui';
import { type LinkedRecord, LinkedListComponent } from '@attome/xrm/core/entity/pickers';
import { JoinedRecordsComponent } from '@attome/xrm/core/entity/tabs';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, MayDoComponent, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { concat, defer, map, of, catchError, toArray, throwError } from 'rxjs';

type Access = ApiComponents['schemas']['EffectiveAccessPreview'];
type RoleGiven = ApiComponents['schemas']['AssignUserRoleResponse'];

const USERS = '/api/v1/admin/security/users';

/**
 * What an account may do: the roles, teams and permissions it was given, what
 * they add up to, and how its person signs in.
 *
 * It asks the server itself: the service of the security pages would bring all
 * of them into the forms every record is opened with.
 */
@Component({
  selector: 'xrm-account-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [JoinedRecordsComponent, LinkedListComponent, MayDoComponent, MessageComponent, MomentPipe, OutcomeComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <base-outcome [work]="work" />
    <section class="card" data-roles aria-labelledby="account-roles">
      <h2 id="account-roles">{{ 'userForm.access.roles' | translate }}</h2>
      <p class="hint">{{ 'userForm.access.rolesHint' | translate }}</p>
      @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else {
        <xrm-linked-list entity="role" [links]="roles()" [addLabel]="'userForm.access.addRoles' | translate" [emptyText]="'userForm.access.noRoles' | translate"
                         [busy]="work.busy()" [(adding)]="adding" (add)="give($event)" (remove)="take($event)" />
      }
    </section>
    <section class="card" aria-labelledby="account-teams">
      <h2 id="account-teams">{{ 'userForm.teams' | translate }}</h2>
      <p class="hint">{{ 'userForm.teamsHelp' | translate }}</p>
      <xrm-joined-records through="user_account_mm_team" own="user_ref" [recordId]="userId()" other="team_ref" entity="team"
                          [addLabel]="'userForm.addTeams' | translate" [emptyText]="'userForm.noTeams' | translate" (changed)="reload()" />
    </section>
    <section class="card" aria-labelledby="account-own">
      <h2 id="account-own">{{ 'userForm.directPrivileges' | translate }}</h2>
      <p class="hint">{{ 'userForm.directPrivilegesHelp' | translate }}</p>
      <xrm-joined-records through="user_account_mm_privilege" own="user_ref" [recordId]="userId()" other="privilege_ref" entity="privilege"
                          [addLabel]="'userForm.grantPrivilege' | translate" [emptyText]="'userForm.noPrivileges' | translate" (changed)="reload()" />
    </section>
    <section class="card" aria-labelledby="account-sign-in">
      <h2 id="account-sign-in">{{ 'userForm.access.signIn' | translate }}</h2>
      <dl class="facts">
        <dt>{{ 'userForm.access.lastSignIn' | translate }}</dt>
        <dd data-last-sign-in>{{ lastLogin() ? (lastLogin() | moment) : ('userForm.access.never' | translate) }}</dd>
      </dl>
      <p class="hint">{{ 'userForm.access.resetHint' | translate }}</p>
      <button type="button" class="btn" data-reset [disabled]="work.busy()" (click)="reset()">{{ 'userForm.access.reset' | translate }}</button>
    </section>
    <h2>{{ 'userAccess.may' | translate }}</h2>
    @if (now(); as access) {
      <xrm-may-do [codes]="access.effective.privileges" [everything]="access.effective.is_admin ? ('userAccess.everything' | translate) : ''" [none]="'userAccess.nothing' | translate" />
    } @else if (!found.error()) { <base-message kind="loading" [rows]="3" /> }
  `,
  styles: `.facts { margin-block-end: .75rem; } .btn { margin-block-start: .5rem; }`,
})
export class AccountAccessComponent {
  private readonly sdk = inject(SdkService);
  private readonly stepUp = inject(StepUpService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly records = inject(RecordNames);

  readonly userId = input.required<string>();
  /** When its person signed in last. */
  readonly lastLogin = input<string | null>(null);

  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.userId(), turn: this.turn() }), ({ id }) => this.sdk.get<Access>(`${USERS}/${id}/effective-access`));
  protected readonly now = computed(() => { const access = this.found.value(); return access?.user_id === this.userId() ? access : null; });
  protected readonly roles = computed<LinkedRecord[] | null>(() => this.now()?.configured.direct_roles.map(role => ({ id: role.id, name: this.names.shipped(role.name) })) ?? null);
  protected readonly adding = signal(false);
  protected readonly work = pageWork(() => this.reload());

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected async give(roles: string[]): Promise<void> {
    const body = (role_id: string) => ({ body: { role_id } });
    const done = await this.work.run(concat(...roles.map(id => this.stepUp.run('role_change', () => this.sdk.post<RoleGiven>(`${USERS}/${this.userId()}/roles`, body(id))))).pipe(toArray()),
      // Where two people must agree, nobody has the role yet.
      answers => this.lang.translate(answers.some(one => one.approval_pending) ? 'giveRole.waits' : 'userForm.access.given', { count: roles.length }));
    this.adding.set(false);
    if (done) this.reload();
  }

  protected async take(role: LinkedRecord): Promise<void> {
    const name = this.records.record(PERSON, this.userId()) || this.lang.translate('names.unnamed');
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('rolePeople.takeTitle'), message: this.lang.translate('rolePeople.takeAsk', { name, role: role.name ?? '' }),
      confirmText: this.lang.translate('rolePeople.take'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.stepUp.run('role_change', () => this.sdk.delete(`${USERS}/${this.userId()}/roles/${role.id}`)), this.lang.translate('rolePeople.taken', { name }));
  }

  protected async reset(): Promise<void> {
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('userForm.access.resetTitle'), message: this.lang.translate('userForm.access.resetAsk'),
      confirmText: this.lang.translate('userForm.access.reset'), cancelText: this.lang.translate('work.keep'), variant: 'warning',
    });
    if (!sure) return;
    const asked = this.stepUp.run('admin_mfa_reset', () => this.sdk.post(`${USERS}/${this.userId()}/mfa/reset`, { body: {} })).pipe(
      map(() => true),
      // "Not found" is the answer about somebody who has not set it up.
      catchError((why: { kind?: string }) => why.kind === 'not_found' ? of(false) : throwError(() => why)),
    );
    await this.work.run(defer(() => asked), had => this.lang.translate(had ? 'userForm.access.wasReset' : 'userForm.access.nothingToReset'));
  }
}
