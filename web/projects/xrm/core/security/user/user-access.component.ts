import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { StepUpService } from '@attome/base/step-up';
import { type DataColumn, DataTableComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, pageWork, RowActionsDirective, StatusComponent } from '@attome/base/ui';
import { type LinkedRecord, LinkedListComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames, MayDoComponent, PERSON, RecordNames } from '@attome/xrm/core/shipped-names';
import { concat, toArray } from 'rxjs';

import { GiveRoleComponent } from '../give-role.component';
import { type EffectiveAccessPreview, SecurityAdminService } from '../security-admin.service';
import { WorkAsComponent } from './work-as.component';

interface HeldRole { id: string; name: string; from: string; direct: boolean }

/** What one person may do and where it comes from: `?id=`. */
@Component({
  selector: 'xrm-user-access',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DataTableComponent, GiveRoleComponent, LinkedListComponent, MayDoComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, RecordPickerComponent, RouterLink, RowActionsDirective, StatusComponent,
    TranslatePipe, WorkAsComponent,
  ],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'userAccess.title' | translate" [lead]="'userAccess.lead' | translate" />
      <div class="filter-bar"><xrm-record-picker class="search" testId="access-person" [label]="'userAccess.person' | translate" [placeholder]="'userAccess.choose' | translate" [value]="id() ?? null" (valueChange)="show($event)" /></div>
      <base-outcome [work]="work" />
      @if (!id()) { <base-message kind="empty" icon="las la-user-shield" [heading]="'userAccess.nobody' | translate" [text]="'userAccess.nobodyText' | translate" /> }
      @else if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (shown(); as now) {
        <div class="card">
          <div class="section-header">
            <div><h2><a data-account routerLink="/xrm/entity/user_account/form" [queryParams]="{ id: now.user_id }">{{ name() }}</a></h2>@if (now.user_email && now.user_email !== name()) { <p class="muted">{{ now.user_email }}</p> }</div>
            <div class="btn-row-inline">
              <base-status [tone]="now.is_active ? 'good' : 'neutral'" [label]="(now.is_active ? 'usersList.active' : 'usersList.off') | translate" />
              @if (now.is_active) {
                <button type="button" class="btn" data-view-as (click)="workAs.set('view')">{{ 'workAs.view.button' | translate }}</button>
                <button type="button" class="btn" data-act-as (click)="workAs.set('act')">{{ 'workAs.act.button' | translate }}</button>
              }
            </div>
          </div>
          <dl class="facts">
            <dt>{{ 'userAccess.teams' | translate }}</dt>
            <dd>@for (team of now.configured.teams; track team.id; let last = $last) { <a routerLink="/xrm/entity/team/form" [queryParams]="{ id: team.id }">{{ team.name }}</a>{{ last ? '' : ', ' }} } @empty { — }</dd>
            <dt>{{ 'userAccess.position' | translate }}</dt><dd>{{ now.configured.position?.name ?? '—' }}</dd>
          </dl>
        </div>

        <div class="section-header"><h2>{{ 'userAccess.roles' | translate }}</h2><button type="button" class="btn btn-primary" data-give-role (click)="giving.set(true)">{{ 'giveRole.title' | translate }}</button></div>
        <base-data-table testId="person-roles" sort="name" [columns]="roleColumns()" [rows]="roles()" [label]="'userAccess.roles' | translate" [emptyHeading]="'userAccess.noRoles' | translate">
          <ng-template [baseRowActions]="roles()" let-row>
            @if (row.direct) { <button type="button" class="btn-text" [attr.data-take]="row.id" [disabled]="work.busy()" (click)="take(row)">{{ 'rolePeople.take' | translate }}</button> }
          </ng-template>
        </base-data-table>

        <h2>{{ 'userAccess.organizations' | translate }}</h2>
        <p class="muted">{{ 'userAccess.organizationsHint' | translate }}</p>
        <xrm-linked-list entity="organization" [links]="organizations()" [addLabel]="'userAccess.addOrganization' | translate" [emptyText]="'userAccess.noOrganizations' | translate" [busy]="work.busy()"
                         [(adding)]="adding" (add)="join($event)" (remove)="leave($event)" />

        <h2>{{ 'userAccess.may' | translate }}</h2>
        <xrm-may-do [codes]="now.effective.privileges" [everything]="now.effective.is_admin ? ('userAccess.everything' | translate) : ''" [none]="'userAccess.nothing' | translate" />
      } @else { <base-message kind="loading" /> }
    </section>
    @if (giving() && id(); as person) { <xrm-give-role [person]="person" [lead]="name()" (given)="given($event)" (closed)="giving.set(false)" /> }
    @if (workAs() && id(); as person) { <xrm-work-as [person]="person" [name]="name()" [mode]="workAs()!" (closed)="workAs.set(null)" /> }
  `,
})
export class UserAccessComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly stepUp = inject(StepUpService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly records = inject(RecordNames);
  private readonly types = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();

  private readonly turn = signal(0);
  protected readonly found = answerTo(
    () => { const id = this.id(); return id ? { id, turn: this.turn() } : null; },
    ({ id }) => this.service.effectiveAccessPreview(id),
  );
  /** Only the person who is asked for; an answer about the one before them is not shown. */
  protected readonly shown = computed<EffectiveAccessPreview | null>(() => { const now = this.found.value(); return now && now.user_id === this.id() ? now : null; });
  protected readonly name = computed(() => this.records.record(PERSON, this.id()) || this.shown()?.user_email || this.lang.translate('names.unnamed'));
  protected readonly work = pageWork(() => this.reload());
  protected readonly giving = signal(false);
  protected readonly adding = signal(false);
  protected readonly workAs = signal<'view' | 'act' | null>(null);

  protected readonly roles = computed<HeldRole[]>(() => {
    const now = this.shown()?.configured;
    if (!now) return [];
    const direct = now.direct_roles.map(role => ({ id: role.id, name: this.types.shipped(role.name), from: this.lang.translate('userAccess.directly'), direct: true }));
    // A role somebody has twice stands here once for each way it came.
    const through = now.teams.flatMap(team => team.roles.map(role => ({ id: `${team.id}:${role.id}`, name: this.types.shipped(role.name), from: this.lang.translate('userAccess.through', { team: team.name }), direct: false })));
    return [...direct, ...through];
  });
  protected readonly roleColumns = computed<DataColumn<HeldRole>[]>(() => [
    { key: 'name', label: this.lang.translate('giveRole.role'), link: role => `/xrm/entity/role/form?id=${role.id.split(':').at(-1)}` },
    { key: 'from', label: this.lang.translate('userAccess.from') },
  ]);
  protected readonly organizations = computed<LinkedRecord[]>(() => this.shown()?.configured.organizations.map(({ id, name }) => ({ id, name: name ?? '' })) ?? []);

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(id: string | null): void {
    this.work.clear();
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id }, queryParamsHandling: 'merge' });
  }

  protected given(said: string): void {
    this.giving.set(false);
    this.work.clear();
    this.work.done.set(said);
    this.reload();
  }

  protected async take(role: HeldRole): Promise<void> {
    const [id, name] = [this.id(), this.name()];
    if (!id) return;
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('rolePeople.takeTitle'), message: this.lang.translate('rolePeople.takeAsk', { name, role: role.name }),
      confirmText: this.lang.translate('rolePeople.take'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.stepUp.run('role_change', () => this.service.removeUserRole(id, role.id)), this.lang.translate('rolePeople.taken', { name }));
  }

  protected async join(organizations: string[]): Promise<void> {
    const user_email = this.shown()?.user_email;
    if (!user_email) return;
    const done = await this.work.run(concat(...organizations.map(id => this.service.addOrganizationMember(id, { user_email }))).pipe(toArray()), this.lang.translate('userAccess.joined'));
    if (done) this.adding.set(false);
  }

  protected async leave(organization: LinkedRecord): Promise<void> {
    const id = this.id();
    if (id) await this.work.run(this.service.removeOrganizationMember(organization.id, id), this.lang.translate('userAccess.left', { name: organization.name }));
  }
}
