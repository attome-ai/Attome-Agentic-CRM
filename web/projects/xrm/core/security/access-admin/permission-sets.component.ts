import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, PageHeaderComponent } from '@attome/base/ui';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { layerName } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { type PermissionSetItem, SECURITY_FLAGS, SecurityAdminService, SwitchedOffComponent } from '@attome/xrm/core/security';

import { NewSetComponent } from './new-set.component';
import { PermissionSetComponent, setName } from './permission-set.component';

/** Permissions that are given on top of somebody's roles: the list, or one of them at `?id=`. */
@Component({
  selector: 'xrm-permission-sets',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, NewSetComponent, PageHeaderComponent, PermissionSetComponent, SwitchedOffComponent, TranslatePipe],
  template: `
    @if (on() && id(); as set) { <xrm-permission-set [id]="set" [tab]="tab()" (dropped)="dropped($event)" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'permissionSets.title' | translate" [lead]="'permissionSets.lead' | translate">
          @if (on() && found.value()?.length) { <button type="button" class="btn btn-primary" data-new-set (click)="adding.set(true)">{{ 'permissionSets.add' | translate }}</button> }
        </base-page-header>
        @if (!on()) { <xrm-switched-off [feature]="feature" [heading]="'permissionSets.offTitle' | translate" [text]="'permissionSets.offText' | translate" /> }
        @else {
          @if (gone(); as name) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ 'permissionSets.deleted' | translate: { name } }}</p> }
          <base-data-table testId="permission-sets" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'permissionSets.title' | translate"
                           [emptyHeading]="'permissionSets.none' | translate" [emptyText]="'permissionSets.noneText' | translate">
            <button emptyAction type="button" class="btn btn-primary" data-new-set (click)="adding.set(true)">{{ 'permissionSets.add' | translate }}</button>
          </base-data-table>
        }
      </section>
      @if (adding()) { <xrm-new-set (made)="open($event)" (closed)="adding.set(false)" /> }
    }
  `,
})
export class PermissionSetsComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();
  readonly tab = input<string>();

  protected readonly feature = SECURITY_FLAGS.permissionSets;
  protected readonly on = computed(() => this.flags.isOn(this.feature));
  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => (this.on() && !this.id() ? { turn: this.turn() } : null), () => this.service.listPermissionSets());
  protected readonly adding = signal(false);
  protected readonly gone = signal<string | null>(null);
  protected readonly columns = computed<DataColumn<PermissionSetItem>[]>(() => [
    { key: 'name', label: this.lang.translate('permissionSets.name'), value: set => setName(set, this.lang.current()), note: set => set.description, link: set => `/xrm/admin/security/permission-sets?id=${set.id}` },
    { key: 'owner_layer', label: this.lang.translate('permissionSets.from'), value: set => layerName(this.lang, set.owner_layer), choose: this.lang.translate('permissionSets.fromAnywhere') },
  ]);

  constructor() { this.flags.ensureLoaded(); }

  protected open(id: string): void {
    this.adding.set(false);
    this.gone.set(null);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id } });
  }

  protected dropped(name: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: {} });
    this.gone.set(name);
  }
}
