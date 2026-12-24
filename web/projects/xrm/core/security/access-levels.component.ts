import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe, compareText } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { RoleRecordRightsComponent } from './rights/role-record-rights.component';
import { SecurityAdminService } from './security-admin.service';

/** How far each role reaches, one role at a time: `?role=`. */
@Component({
  selector: 'xrm-access-levels',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RoleRecordRightsComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'accessLevels.title' | translate" [lead]="'accessLevels.lead' | translate">
        <a class="btn" routerLink="/xrm/admin/security/role-templates">{{ 'accessLevels.templates' | translate }}</a>
        @if (chosen(); as role) { <a class="btn" data-open-role routerLink="/xrm/entity/role/form" [queryParams]="{ id: role.id }">{{ 'accessLevels.open' | translate }}</a> }
      </base-page-header>
      @if (roles.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (chosen(); as role) {
        <xrm-role-record-rights [role]="role.id">
          <label rightsFilter class="inline-field"><span>{{ 'accessLevels.role' | translate }}</span>
            <select data-role (change)="show($any($event.target).value)">
              @for (one of named(); track one.id) { <option [value]="one.id" [selected]="one.id === role.id">{{ one.label }}</option> }
            </select></label>
        </xrm-role-record-rights>
      } @else if (roles.value()) { <base-message kind="empty" [heading]="'accessLevels.noRoles' | translate" /> }
      @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class AccessLevelsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly names = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly role = input<string>();

  protected readonly turn = signal(0);
  protected readonly roles = answerTo(() => this.turn() + 1, () => this.service.listRoles());
  protected readonly named = computed(() => (this.roles.value() ?? []).map(({ id, name }) => ({ id, label: this.names.shipped(name) })).sort((a, b) => compareText(a.label, b.label)));
  protected readonly chosen = computed(() => this.named().find(one => one.id === this.role()) ?? this.named().at(0));

  protected show(role: string): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { role }, queryParamsHandling: 'merge' }); }
}
