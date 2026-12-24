import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, MessageComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { ChangesetContextService, FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { OwnerLayerBadgeComponent, isLockedLayer } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Levels, OtherRightsComponent, type PermissionSetItem, RecordRightsComponent, type Rights, type RightsChange, SECURITY_FLAGS, SecurityAdminService, openLevels } from '@attome/xrm/core/security';
import { type Observable, concat, of, toArray } from 'rxjs';

import { SetAboutComponent } from './set-about.component';
import { SetHoldersComponent } from './set-holders.component';

const TABS = ['records', 'other', 'people', 'about'] as const;
/** The one permission a set never carries: it would make everybody who has it an administrator. */
const NEVER = ['system.admin'];

/** One permission set: what it adds, and who has it. */
@Component({
  selector: 'xrm-permission-set',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MenuComponent, MessageComponent, OtherRightsComponent, OutcomeComponent, OwnerLayerBadgeComponent, PageHeaderComponent, RecordRightsComponent, SetAboutComponent, SetHoldersComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="name()" [lead]="found.value()?.description ?? ''" [crumb]="'permissionSets.title' | translate" crumbLink="/xrm/admin/security/permission-sets">
        @if (found.value(); as now) { <xrm-owner-layer-badge titleNote [layer]="now.owner_layer" /> }
        @if (found.value() && !locked()) {
          <base-menu icon="las la-ellipsis-h" [label]="'ui.moreActions' | translate"><button type="button" role="menuitem" class="danger" data-delete (click)="drop()">{{ 'permissionSets.delete' | translate }}</button></base-menu>
        }
      </base-page-header>
      <base-outcome [work]="work" />
      @if (found.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (found.value(); as now) {
        <div role="tablist" [attr.aria-label]="name()">
          @for (one of tabs; track one) {
            <button type="button" role="tab" [id]="'set-tab-' + one" aria-controls="set-panel" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'permissionSets.tabs.' + one | translate }}</button>
          }
        </div>
        <div id="set-panel" role="tabpanel" [attr.aria-labelledby]="'set-tab-' + shown()">
          @switch (shown()) {
            @case ('records') { <xrm-record-rights [rights]="rights()" [known]="known()" [error]="catalog.error()" [readonly]="locked()" [below]="below()" [save]="save" (changed)="reload()" /> }
            @case ('other') { <xrm-other-rights [rights]="rights()" [catalog]="catalog.value()" [without]="never" [error]="catalog.error()" [readonly]="locked()" [save]="turnRight" (changed)="reload()" /> }
            @case ('people') { <xrm-set-holders [set]="now.id" [name]="name()" /> }
            @case ('about') { <xrm-set-about [set]="now" [readonly]="locked()" (saved)="reload()" /> }
          }
        </div>
      } @else { <base-message kind="loading" /> }
    </section>
  `,
})
export class PermissionSetComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly flags = inject(FeatureFlagsService);
  private readonly changesets = inject(ChangesetContextService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input.required<string>();
  readonly tab = input<string>();
  /** It is gone; the list says so. */
  readonly dropped = output<string>();

  protected readonly tabs = TABS;
  protected readonly never = NEVER;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'records');
  private readonly turn = signal(0);
  protected readonly found = answerTo(() => ({ id: this.id(), turn: this.turn() }), ({ id }) => this.service.getPermissionSet(id));
  protected readonly catalog = answerTo(() => 1, () => this.service.listPrivileges());
  protected readonly known = computed<ReadonlySet<string>>(() => new Set(this.catalog.value()?.map(one => one.key)));
  protected readonly locked = computed(() => isLockedLayer(this.changesets, this.found.value()?.owner_layer));
  protected readonly below = computed(() => this.flags.isOn(SECURITY_FLAGS.childUnits));
  protected readonly name = computed(() => { const now = this.found.value(); return now ? setName(now, this.lang.current()) : this.lang.translate('permissionSets.one'); });
  protected readonly rights = computed<Rights | null>(() => {
    const now = this.found.value();
    return now ? {
      // The code itself takes a permission away again.
      granted: new Map(now.privileges.map(code => [code, { id: code, conditions: 0 }])),
      levels: new Map(now.entity_access.map(({ entity, ...levels }): [string, Levels] => [entity, { ...openLevels(), ...levels }])), follows: false,
    } : null;
  });
  protected readonly work = pageWork();

  constructor() { this.flags.ensureLoaded(); }

  protected readonly save = (change: RightsChange): Observable<unknown> => {
    const [id, levels] = [this.id(), change.levels];
    return concat(
      ...change.add.map(code => this.service.addPermissionSetPrivilege(id, code)),
      ...change.remove.map(code => this.service.removePermissionSetPrivilege(id, code)),
      levels ? this.service.setPermissionSetEntityAccess(id, setLevels(change.entity, levels)) : of(null),
    ).pipe(toArray());
  };
  protected readonly turnRight = (code: string, on: boolean): Observable<unknown> =>
    (on ? this.service.addPermissionSetPrivilege(this.id(), code) : this.service.removePermissionSetPrivilege(this.id(), code));

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(tab: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === TABS[0] ? null : tab }, queryParamsHandling: 'merge' });
  }

  protected async drop(): Promise<void> {
    const name = this.name();
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('permissionSets.deleteTitle', { name }), message: this.lang.translate('permissionSets.deleteAsk'),
      confirmText: this.lang.translate('permissionSets.delete'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure && await this.work.run(this.service.deletePermissionSet(this.id()))) this.dropped.emit(name);
  }
}

/** Its name in the reader's language. */
export function setName({ name, name_ar }: Pick<PermissionSetItem, 'name' | 'name_ar'>, language: string): string {
  return language === 'ar' ? name_ar || name : name;
}

/** The levels as a set keeps them: without a word about a person's own records. */
export function setLevels(entity: string, levels: Levels) {
  const { read_access_level, write_access_level, delete_access_level, create_access_level, assign_access_level, share_access_level, export_access_level, bulk_access_level,
    read_bu_children, write_bu_children, delete_bu_children, assign_bu_children, share_bu_children } = levels;
  return {
    entity, read_access_level, write_access_level, delete_access_level, create_access_level, assign_access_level, share_access_level, export_access_level, bulk_access_level,
    read_bu_children, write_bu_children, delete_bu_children, assign_bu_children, share_bu_children,
  };
}
