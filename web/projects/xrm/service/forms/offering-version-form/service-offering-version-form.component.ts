import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/**
 * The form of a `service_offering_version` record.
 *
 * Hand-coded form for `service_offering_version`, scaffolded from changesets/platform/0040-attome-service.json's attributes
 * (SYSTEM-CHANGES.md Topic 14: every entity has its own form on the shared
 * base form, D-773). The bundle JSON remains the source of truth for the
 * fields themselves; this file owns only their presentation.
 */
@Component({
  selector:   'attome-service-offering-version-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent],
  templateUrl: './service-offering-version-form.component.html',
})
export class ServiceOfferingVersionFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.details'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
