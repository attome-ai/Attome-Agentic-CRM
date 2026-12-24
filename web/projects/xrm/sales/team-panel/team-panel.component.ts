import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { type ApiError, LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { CellDirective, type DataColumn, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, OutcomeComponent, RowActionsDirective, pageWork } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import { type Observable, catchError, forkJoin, map, throwError } from 'rxjs';
import { SalesApiService } from '../sales-api.service';
import { SalesTeamApiService, type TeamAccess, type TeamMember } from '../team-api';

/** The feature that turns deal teams on. */
export const TEAM_FLAG = 'sales.deal_teams';

/**
 * D7-T7: who works on an opportunity, as its Team tab: each person with a role
 * and what they may do. People are added, changed and taken off here, or copied
 * from the account's own team. The server checks that a person's roles allow
 * the access, and keeps the owner on the team.
 */
@Component({
  selector: 'xrm-sales-team-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DataTableComponent, MenuComponent, MessageComponent, ModalComponent, OutcomeComponent, RecordNameComponent, RecordPickerComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  templateUrl: './team-panel.component.html',
})
export class TeamPanelComponent {
  private readonly sales = inject(SalesApiService);
  private readonly team = inject(SalesTeamApiService);
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  private readonly dialogs = inject(DialogService);
  private readonly rights = inject(AccessService);
  protected readonly fields = inject(FieldNames);

  readonly entityName = input('opportunity');
  readonly recordId = input<string | null>(null);

  protected readonly person = PERSON;
  protected readonly levels: readonly TeamAccess[] = ['read', 'edit'];
  private readonly turn = signal(0);
  protected readonly on = answerTo(() => (this.recordId() ? { turn: this.turn() } : null), () => this.sales.featureOn(TEAM_FLAG));
  protected readonly found = answerTo(
    () => { const id = this.recordId(); return id && this.on.value() ? { id, turn: this.turn() } : null; },
    ({ id }) => forkJoin({ members: this.team.members(id), roles: this.team.roles() }),
  );
  protected readonly members = computed(() => this.found.value()?.members ?? null);
  protected readonly roles = computed(() => this.found.value()?.roles ?? []);
  protected readonly work = pageWork(() => this.again());

  private readonly settled = toSignal(this.rights.ready().pipe(map(() => true)), { initialValue: false });
  protected readonly mayChange = computed(() => this.settled() && this.rights.hasPrivilege('opportunity.update'));

  protected readonly columns = computed<DataColumn<TeamMember>[]>(() => [
    { key: 'person', label: this.say('member'), value: row => this.nameOf(row) },
    { key: 'role', label: this.say('role'), value: row => this.roles().find(one => one.id === row.team_role_ref)?.label },
    { key: 'access', label: this.say('access'), value: row => (row.user_ref ? this.accessText(row.access_level) : this.say('accessPortal')) },
  ]);

  // ── adding and changing ────────────────────────────────────────────────
  protected readonly editing = signal<{ member: TeamMember | null } | null>(null);
  protected readonly who = signal<string | null>(null);
  protected readonly role = signal('');
  protected readonly access = signal<TeamAccess>('read');

  // ── from the account's team ────────────────────────────────────────────
  protected readonly copying = signal(false);
  protected readonly accountRoles = computed(() => this.fields.choices('account_team_member', 'team_role') ?? []);
  protected readonly wanted = signal<readonly string[]>([]);

  protected again(): void { this.turn.update(turn => turn + 1); }

  protected nameOf(member: TeamMember): string {
    return member.user_ref ? this.names.record(PERSON, member.user_ref) || '' : this.names.record('contact', member.partner_contact_ref ?? '') || '';
  }
  protected accessText(level: string | null): string { return this.say(level === 'edit' ? 'accessEdit' : 'accessRead'); }

  protected open(member: TeamMember | null): void {
    this.work.clear();
    this.who.set(null);
    this.role.set(member?.team_role_ref ?? '');
    this.access.set(member?.access_level === 'edit' ? 'edit' : 'read');
    this.editing.set({ member });
  }

  protected async save(member: TeamMember | null): Promise<void> {
    const [id, who, role, access] = [this.recordId(), this.who(), this.role(), this.access()];
    if (!id || !role || (!member && !who)) return;
    const name = member ? this.nameOf(member) : this.names.record(PERSON, who!) || '';
    const what = member
      ? this.team.changeMember(id, member.id, member.user_ref ? { team_role_ref: role, access_level: access } : { team_role_ref: role })
      : this.team.addMember(id, { user_ref: who!, team_role_ref: role, access_level: access });
    if (await this.work.run(this.inWords(what, name), this.say(member ? 'changed' : 'added', { name }))) this.editing.set(null);
  }

  protected async remove(member: TeamMember): Promise<void> {
    const [id, name] = [this.recordId(), this.nameOf(member)];
    if (!id || !await this.dialogs.confirm({ message: this.say('removeAsk', { name }), confirmText: this.say('removeGo'), variant: 'danger' })) return;
    await this.work.run(this.team.removeMember(id, member.id), this.say('removed', { name }), this.say('ownerStays'));
  }

  protected want(role: string, on: boolean): void { this.wanted.update(all => (on ? [...all, role] : all.filter(one => one !== role))); }

  protected async copy(): Promise<void> {
    const id = this.recordId();
    if (!id) return;
    await this.work.run(this.team.copyAccountTeam(id, [...this.wanted()]), ({ added, skipped }) =>
      [this.say('copied', { count: added }), skipped ? this.say('leftOut', { count: skipped }) : ''].filter(Boolean).join(' '));
    this.copying.set(false);
  }

  /** The one refusal somebody can do something about, in words. */
  private inWords<T>(what: Observable<T>, name: string): Observable<T> {
    return what.pipe(catchError((error: ApiError) => throwError((): ApiError => (
      error.message?.startsWith('access_above_role') ? { ...error, message: this.say('accessAboveRole', { name }) } : error))));
  }

  private say(key: string, values?: Record<string, string | number>): string { return this.lang.translate(`xrm.sales.team.${key}`, values); }
}
