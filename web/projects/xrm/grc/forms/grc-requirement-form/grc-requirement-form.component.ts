import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FormSectionComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { JoinedRecordsComponent } from '@attome/xrm/core/entity/tabs';

/**
 * The form of a `grc_requirement` record.
 */
@Component({
  selector:   'attome-grc-requirement-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormSectionComponent, JoinedRecordsComponent, ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './grc-requirement-form.component.html',
})
export class GrcRequirementFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
