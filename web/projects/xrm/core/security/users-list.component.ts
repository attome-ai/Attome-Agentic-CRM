import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent, RowActionsDirective } from '@attome/base/ui';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { SecurityAdminService, type UserListItem } from './security-admin.service';

const KINDS = ['people', 'system'] as const;
/** The domain of the accounts the product works with itself; nobody signs in with one. */
const OWN_DOMAIN = '@internal.attome';

/** Everybody with an account; `?kind=system` shows the accounts of agents and of the product itself. */
@Component({
  selector: 'xrm-users-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, PageHeaderComponent, RouterLink, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'usersList.title' | translate" [lead]="'usersList.lead' | translate">
        @if (adds()) { <a class="btn btn-primary" data-new routerLink="/xrm/entity/user_account/form">{{ 'usersList.add' | translate }}</a> }
      </base-page-header>
      <base-data-table testId="users" sort="name" [columns]="columns()" [rows]="rows()" [error]="found.error()" (retry)="turn.set(turn() + 1)"
                       [label]="'usersList.title' | translate" [emptyHeading]="'usersList.none.' + shown() | translate">
        <div tableFilter class="seg" role="group" [attr.aria-label]="'usersList.title' | translate">
          @for (one of kinds; track one) {
            <button type="button" [attr.data-kind]="one" [attr.aria-pressed]="shown() === one" (click)="show(one)">{{ 'usersList.kinds.' + one | translate }}</button>
          }
        </div>
        <ng-template [baseRowActions]="rows()" let-row>
          <a class="btn btn-sm" routerLink="/xrm/admin/security/users" [queryParams]="{ id: row.id }" [attr.data-access]="row.id">{{ 'usersList.access' | translate }}</a>
        </ng-template>
      </base-data-table>
    </section>
  `,
})
export class UsersListComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly access = inject(AccessService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly kind = input<string>();

  protected readonly kinds = KINDS;
  protected readonly shown = computed(() => KINDS.find(one => one === this.kind()) ?? 'people');
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.allUsers());
  private readonly rights = answerTo(() => 1, () => this.access.ready());
  protected readonly adds = computed(() => !this.rights.loading() && this.access.hasPrivilege('user_account.create'));
  protected readonly rows = computed(() => {
    const own = this.shown() === 'system';
    return this.found.value()?.filter(user => !!user.email?.toLowerCase().endsWith(OWN_DOMAIN) === own);
  });

  protected readonly columns = computed<DataColumn<UserListItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`usersList.${key}`);
    return [
      {
        key: 'name', label: say('name'), value: user => user.user_name?.trim() || user.email,
        note: user => (user.user_name?.trim() && this.shown() === 'people' ? user.email : null), link: user => `/xrm/entity/user_account/form?id=${user.id}`,
      },
      { key: 'state', label: say('state'), kind: 'status', value: user => say(user.is_active ? 'active' : 'off'), tone: user => (user.is_active ? 'good' : 'neutral'), choose: say('everyState') },
    ];
  });

  protected show(kind: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { kind: kind === KINDS[0] ? null : kind }, queryParamsHandling: 'merge' });
  }
}
