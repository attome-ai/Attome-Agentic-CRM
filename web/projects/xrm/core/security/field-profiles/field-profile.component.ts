import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, OutcomeComponent, PageHeaderComponent, pageWork, RowActionsDirective } from '@attome/base/ui';
import { FieldNames } from '@attome/xrm/core/entity/data';
import { OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';
import { map } from 'rxjs';

import { type FieldSecurityProfileFieldItem, type FieldSecurityProfileItem, SecurityAdminService } from '../security-admin.service';
import { FieldRightComponent, shownAs } from './field-right.component';
import { ProfileRolesComponent } from './profile-roles.component';

const TABS = ['fields', 'roles'] as const;

/** One field profile: the fields it opens, and the roles it is given to. */
@Component({
  selector: 'xrm-field-profile',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, FieldRightComponent, OutcomeComponent, OwnerLayerBadgeComponent, PageHeaderComponent, ProfileRolesComponent, RowActionsDirective, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="types.shipped(profile().name)" [lead]="types.shipped(profile().description)" [crumb]="'fieldProfiles.title' | translate" crumbLink="/xrm/admin/security/field-profiles">
        <xrm-owner-layer-badge titleNote [layer]="profile().owner_layer" />
      </base-page-header>
      <div role="tablist" [attr.aria-label]="profile().name">
        @for (one of tabs; track one) {
          <button type="button" role="tab" [id]="'profile-tab-' + one" aria-controls="profile-panel" [attr.aria-selected]="shown() === one" (click)="show(one)">{{ 'fieldProfiles.tabs.' + one | translate }}</button>
        }
      </div>
      <div id="profile-panel" class="page-stack" role="tabpanel" [attr.aria-labelledby]="'profile-tab-' + shown()">
        @if (shown() === 'roles') { <xrm-profile-roles [profile]="profile().id" /> }
        @else {
          @if (found.value()?.length) { <div class="btn-row"><button type="button" class="btn btn-primary" data-add-field (click)="editing.set(null); open.set(true)">{{ 'fieldProfiles.addField' | translate }}</button></div> }
          <base-outcome [work]="work" />
          <base-data-table testId="profile-fields" sort="entity" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="reload()" [label]="'fieldProfiles.tabs.fields' | translate" [emptyHeading]="'fieldProfiles.noFields' | translate" [emptyText]="'fieldProfiles.noFieldsText' | translate">
            <button emptyAction type="button" class="btn btn-primary" data-add-field (click)="editing.set(null); open.set(true)">{{ 'fieldProfiles.addField' | translate }}</button>
            <ng-template [baseRowActions]="found.value()" let-row>
              <button type="button" class="btn btn-sm" [attr.data-change]="row.field_logicalname" (click)="editing.set(row); open.set(true)">{{ 'fieldProfiles.change' | translate }}</button>
              <button type="button" class="btn-text" [attr.data-close]="row.field_logicalname" [disabled]="work.busy()" (click)="close(row)">{{ 'fieldProfiles.close' | translate }}</button>
            </ng-template>
          </base-data-table>
        }
      </div>
    </section>
    @if (open()) { <xrm-field-right [profile]="profile().id" [field]="editing()" (saved)="saved()" (closed)="open.set(false)" /> }
  `,
})
export class FieldProfileComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly dialogs = inject(DialogService);
  private readonly lang = inject(LangService);
  private readonly fields = inject(FieldNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly types = inject(EntityNames);

  readonly profile = input.required<FieldSecurityProfileItem>();
  readonly tab = input<string>();

  protected readonly tabs = TABS;
  protected readonly shown = computed(() => TABS.find(one => one === this.tab()) ?? 'fields');
  private readonly turn = signal(0);
  /** A right that was taken away stays stored as "neither see nor change" and is not listed. */
  protected readonly found = answerTo(() => ({ id: this.profile().id, turn: this.turn() }), ({ id }) => this.service.listFieldProfileFields(id).pipe(map(all => all.filter(one => one.can_read || one.can_update))));
  protected readonly open = signal(false);
  protected readonly editing = signal<FieldSecurityProfileFieldItem | null>(null);
  protected readonly work = pageWork(() => this.reload());
  protected readonly columns = computed<DataColumn<FieldSecurityProfileFieldItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`fieldProfiles.${key}`);
    return [
      { key: 'entity', label: say('type'), value: right => this.types.label(right.entity_logicalname), choose: say('everyType') },
      { key: 'field', label: say('field'), value: right => this.fields.of(right.entity_logicalname, right.field_logicalname), codeName: right => right.field_logicalname },
      { key: 'can_read', label: say('shown'), value: right => say(right.can_read ? `as.${shownAs(right)}` : 'no'), note: right => right.read_condition },
      { key: 'can_update', label: say('mayChange'), kind: 'yes-no' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected show(tab: string): void { void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === TABS[0] ? null : tab }, queryParamsHandling: 'merge' }); }

  protected saved(): void {
    this.open.set(false);
    this.work.clear();
    this.work.done.set(this.lang.translate('fieldProfiles.saved'));
    this.reload();
  }

  protected async close({ entity_logicalname, field_logicalname }: FieldSecurityProfileFieldItem): Promise<void> {
    const field = this.fields.of(entity_logicalname, field_logicalname);
    const sure = await this.dialogs.confirm({
      title: this.lang.translate('fieldProfiles.closeTitle', { field }), message: this.lang.translate('fieldProfiles.closeAsk'),
      confirmText: this.lang.translate('fieldProfiles.close'), cancelText: this.lang.translate('work.keep'), variant: 'danger',
    });
    if (sure) await this.work.run(this.service.setFieldProfileField(this.profile().id, { entity_logicalname, field_logicalname, can_read: false, can_update: false }), this.lang.translate('fieldProfiles.closed', { field }));
  }
}
