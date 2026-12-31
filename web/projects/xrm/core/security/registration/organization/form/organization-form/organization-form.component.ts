import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import { FormSectionComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import { RelatedGridComponent } from '@attome/xrm/core/entity/tabs';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/**
 * The form of an organisation, with its teams and its people. Its parent
 * decides who sees which records, so a record write never changes it: a new
 * organisation goes under the one of whoever makes it, and no route moves it
 * afterwards.
 */
@Component({
  selector:   'xrm-organization-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, ReactiveFormsModule, XrmTabDirective, XrmBaseFormComponent, FormSectionComponent, RelatedGridComponent],
  templateUrl: './organization-form.component.html',
})
export class OrganizationFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'general', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      { id: 'teams', label: this.lang.translate('xrmForm.entities.team'), icon: 'las la-users' },
      { id: 'users', label: this.lang.translate('xrmForm.entities.user'), icon: 'las la-user' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
