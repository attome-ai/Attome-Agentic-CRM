import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import {
  FieldInputComponent, XrmBaseFormComponent, EngineFormBase, XrmTabDirective, recordTabDefs,
} from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { AiAgentAutonomyComponent } from '../../autonomy/agent-autonomy.component';
import { AiAgentCustomerAccessComponent } from '../../autonomy/agent-customer-access.component';
import { AiAgentTrialComponent } from '../../autonomy/agent-trial.component';
import { AiAgentPermissionsComponent } from '../../autonomy/agent-permissions.component';

/**
 * The form of a `ai_agent` record.
 */
@Component({
  selector:   'attome-ai-agent-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, XrmBaseFormComponent, XrmTabDirective, FieldInputComponent, TranslatePipe, AiAgentAutonomyComponent, AiAgentTrialComponent, AiAgentPermissionsComponent, AiAgentCustomerAccessComponent],
  styleUrl: './ai-agent-form.component.css',
  templateUrl: './ai-agent-form.component.html',
})
export class AiAgentFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'general', label: 'General', icon: 'las la-list-alt' },
      // AH8: per-action autonomy levels.
      { id: 'autonomy', label: this.lang.translate('aiAutonomy.tab'), icon: 'las la-user-shield' },
      // N18: what it may do for visitors and signed-in customers.
      { id: 'customer-access', label: this.lang.translate('aiCustomerAccess.tab'), icon: 'las la-users' },
      // AH6: the trial report and go-live.
      { id: 'trial', label: this.lang.translate('aiTrial.tab'), icon: 'las la-vial' },
      // AH7-T5: the permission test.
      { id: 'permissions', label: this.lang.translate('aiPermissions.tab'), icon: 'las la-user-shield' },
      // D-773: the platform record tabs, rendered by <xrm-base-form>.
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
