import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, pageWork } from '@attome/base/ui';
import { layerName } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { EntityNames } from '@attome/xrm/core/shipped-names';

import { type FieldSecurityProfileItem, SecurityAdminService } from '../security-admin.service';
import { FieldProfileComponent } from './field-profile.component';

/** Protected fields and who may see or change them: the list of profiles, or one of them at `?id=`. */
@Component({
  selector: 'xrm-field-security-profiles',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, FieldProfileComponent, MessageComponent, ModalComponent, OutcomeComponent, PageHeaderComponent, TranslatePipe],
  template: `
    @if (id() && one(); as profile) { <xrm-field-profile [profile]="profile" [tab]="tab()" /> }
    @else {
      <section class="page-stack">
        <base-page-header [heading]="'fieldProfiles.title' | translate" [lead]="'fieldProfiles.lead' | translate" [crumb]="id() ? ('fieldProfiles.title' | translate) : ''" [crumbLink]="id() ? '/xrm/admin/security/field-profiles' : ''">
          @if (!id() && found.value()?.length) { <button type="button" class="btn btn-primary" data-new-profile (click)="adding.set(true)">{{ 'fieldProfiles.add' | translate }}</button> }
        </base-page-header>
        @if (id() && found.value()) { <base-message kind="empty" [heading]="'fieldProfiles.gone' | translate" /> }
        @else {
          <base-data-table testId="field-profiles" sort="name" [columns]="columns()" [rows]="found.value()" [error]="found.error()" (retry)="turn.set(turn() + 1)" [label]="'fieldProfiles.title' | translate" [emptyHeading]="'fieldProfiles.none' | translate" [emptyText]="'fieldProfiles.noneText' | translate">
            <button emptyAction type="button" class="btn btn-primary" data-new-profile (click)="adding.set(true)">{{ 'fieldProfiles.add' | translate }}</button>
          </base-data-table>
        }
      </section>
      @if (adding()) {
        <base-modal testId="new-profile" [open]="true" [heading]="'fieldProfiles.add' | translate" [lead]="'fieldProfiles.addLead' | translate" (closed)="adding.set(false)">
          <form id="new-profile" class="field-stack" (submit)="$event.preventDefault(); create(name.value, description.value)">
            <label class="field"><span>{{ 'fieldProfiles.name' | translate }}</span><input #name required maxlength="200" dir="auto" autocomplete="off" data-name /></label>
            <label class="field"><span>{{ 'fieldProfiles.description' | translate }}</span><textarea #description rows="2" maxlength="2000" dir="auto" data-description></textarea></label>
            <base-outcome [work]="work" />
          </form>
          <ng-container modalActions>
            <button type="button" class="btn" (click)="adding.set(false)">{{ 'work.keep' | translate }}</button>
            <button type="submit" form="new-profile" class="btn btn-primary" data-create [disabled]="work.busy()">{{ 'fieldProfiles.create' | translate }}</button>
          </ng-container>
        </base-modal>
      }
    }
  `,
})
export class FieldSecurityProfilesComponent {
  private readonly service = inject(SecurityAdminService);
  private readonly lang = inject(LangService);
  private readonly names = inject(EntityNames);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly id = input<string>();
  readonly tab = input<string>();

  protected readonly turn = signal(0);
  protected readonly found = answerTo(() => this.turn() + 1, () => this.service.listFieldProfiles());
  protected readonly one = computed(() => this.found.value()?.find(profile => profile.id === this.id()));
  protected readonly adding = signal(false);
  protected readonly work = pageWork();
  protected readonly columns = computed<DataColumn<FieldSecurityProfileItem>[]>(() => [
    { key: 'name', label: this.lang.translate('fieldProfiles.name'), value: profile => this.names.shipped(profile.name), note: profile => this.names.shipped(profile.description), link: profile => `/xrm/admin/security/field-profiles?id=${profile.id}` },
    { key: 'owner_layer', label: this.lang.translate('permissionSets.from'), value: profile => layerName(this.lang, profile.owner_layer), choose: this.lang.translate('permissionSets.fromAnywhere') },
  ]);

  protected async create(name: string, description: string): Promise<void> {
    if (!name.trim()) return;
    const done = await this.work.run(this.service.createFieldProfile({ name: name.trim(), description: description.trim() || undefined }));
    if (!done) return;
    this.adding.set(false);
    this.turn.update(turn => turn + 1);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { id: done.answer.id } });
  }
}
