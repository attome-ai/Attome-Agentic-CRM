import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { RoleRecordRightsComponent } from '../rights/role-record-rights.component';
import { type RoleItem, SecurityAdminService } from '../security-admin.service';
import { RoleAboutComponent } from './role-about.component';
import { RoleOtherRightsComponent } from './role-other-rights.component';
import { RolePeopleComponent } from './role-people.component';
import { RoleSignInComponent } from './role-sign-in.component';

const TABS = ['records', 'other', 'people', 'sign-in', 'about'] as const;

/** One role: what it may do, who has it and how they sign in. Without `?id=` it makes a new one. */
@Component({
  selector: 'xrm-role-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, OwnerLayerBadgeComponent, PageHeaderComponent, RoleAboutComponent, RoleOtherRightsComponent, RolePeopleComponent, RoleRecordRightsComponent, RoleSignInComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (!id()) {
        <base-page-header [heading]="'roleForm.newRole' | translate" [lead]="'roleForm.newLead' | translate" [crumb]="'roleForm.roles' | translate" crumbLink="/xrm/entity/role/list" />
        <xrm-role-about (saved)="made($event)" />
      } @else if (roles.error(); as text) {
        <base-page-header [heading]="'roleForm.role' | translate" [crumb]="'roleForm.roles' | translate" crumbLink="/xrm/entity/role/list" />
        <base-message kind="error" [text]="text" (retry)="reload()" />
      } @else if (role(); as now) {
        <base-page-header [heading]="names.shipped(now.name)" [lead]="names.shipped(now.description)" [crumb]="'roleForm.roles' | translate" crumbLink="/xrm/entity/role/list"><xrm-owner-layer-badge titleNote [layer]="now.owner_layer" /></base-page-header>
        <div role="tablist" [attr.aria-label]="names.shipped(now.name)">
          @for (one of tabs; track one) {
            <button type="button" role="tab" [id]="'role-tab-' + one" [attr.aria-controls]="'role-panel'" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'roleForm.tabs.' + one | translate }}</button>
          }
        </div>
        <div id="role-panel" role="tabpanel" [attr.aria-labelledby]="'role-tab-' + shown()">
          @switch (shown()) {
            @case ('records') { <xrm-role-record-rights [role]="now.id" /> }
            @case ('other') { <xrm-role-other-rights [role]="now.id" /> }
            @case ('people') { <xrm-role-people [role]="now.id" [name]="names.shipped(now.name)" /> }
            @case ('sign-in') { <xrm-role-sign-in [role]="now.id" /> }
            @case ('about') { <xrm-role-about [role]="now" (saved)="reload()" /> }
          }
        </div>
      } @else if (roles.value()) {
        <base-page-header [heading]="'roleForm.role' | translate" [crumb]="'roleForm.roles' | translate" crumbLink="/xrm/entity/role/list" />
        <base-message kind="empty" [heading]="'roleForm.gone' | translate" />
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class RoleFormComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly names = inject(EntityNames);

  readonly id = input<string>();
  readonly tab = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'records');
  private readonly turn = signal(0);
  protected readonly roles = answerTo(() => (this.id() ? { id: this.id(), turn: this.turn() } : null), () => this.service.listRoles());
  protected readonly role = computed<RoleItem | undefined>(() => this.roles.value()?.find(one => one.id === this.id()));

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(tab: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === TABS[0] ? null : tab }, queryParamsHandling: 'merge' });
  }

  /** The new role opens where it is given its rights. */
  protected made(role: RoleItem | null): void {
    if (role) void this.router.navigate([], { relativeTo: this.route, queryParams: { id: role.id } });
  }
}
