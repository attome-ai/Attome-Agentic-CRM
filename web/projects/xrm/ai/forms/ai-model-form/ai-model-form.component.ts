import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

/**
 * The form of a `ai_model` record.
 */
@Component({
  selector:   'attome-ai-model-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent],
  templateUrl: './ai-model-form.component.html',
})
export class AiModelFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'identity', label: 'Identity', icon: 'las la-list-alt' },
      { id: 'provider_deployment', label: 'Provider & Deployment', icon: 'las la-list-alt' },
      { id: 'model_capabilities', label: 'Model Capabilities', icon: 'las la-list-alt' },
      { id: 'cost', label: 'Cost', icon: 'las la-list-alt' },
      { id: 'lifecycle_governance', label: 'Lifecycle & Governance', icon: 'las la-list-alt' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
