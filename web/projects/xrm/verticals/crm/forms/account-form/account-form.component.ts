import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { Customer360Component } from '@attome/xrm/core/entity/customer-360';
import {
  EngineFormBase, FormSectionComponent, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/**
 * The form of a `account` record.
 */
@Component({
  selector:   'xrm-account-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Customer360Component, FormSectionComponent, ReactiveFormsModule, XrmAsideDirective, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './account-form.component.html',
})
export class AccountFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
