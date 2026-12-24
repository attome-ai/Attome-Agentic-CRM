import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/**
 * The form of a `queue_item_skill` record.
 *
 * Hand-coded form for `queue_item_skill` (changesets/platform/0076-attome-service-queue-skills.json), on the shared base
 * form (D-773). One details section with the entity's fields in the bundle's order;
 * the bundle stays the source of truth for the fields themselves.
 */
@Component({
  selector:   'attome-queue-item-skill-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent],
  templateUrl: './queue-item-skill-form.component.html',
})
export class QueueItemSkillFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'details', label: this.lang.translate('xrmForm.tabs.details'), icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
