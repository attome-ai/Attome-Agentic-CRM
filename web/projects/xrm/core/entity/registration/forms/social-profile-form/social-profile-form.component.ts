import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import {
  FormSectionComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/**
 * The form of a `social_profile` record.
 *
 * Hand-coded form for `social_profile` (changesets/platform/0079-attome-omnichannel-social-profile.json), on the shared base
 * form (D-773). One details section with the entity's fields in the bundle's order;
 * the bundle stays the source of truth for the fields themselves.
 */
@Component({
  selector:   'attome-social-profile-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FormSectionComponent],
  templateUrl: './social-profile-form.component.html',
})
export class SocialProfileFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.overview'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
