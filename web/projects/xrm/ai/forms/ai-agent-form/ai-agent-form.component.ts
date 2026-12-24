import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';

import { AiAgentAutonomyComponent } from '../../autonomy/agent-autonomy.component';
import { AiAgentCustomerAccessComponent } from '../../autonomy/agent-customer-access.component';
import { AiAgentPermissionsComponent } from '../../autonomy/agent-permissions.component';
import { AiAgentTrialComponent } from '../../autonomy/agent-trial.component';

/** An agent (`ai_agent`): how it behaves, what it does without asking, for customers, and how it did in its trial. */
@Component({
  selector: 'attome-ai-agent-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiAgentAutonomyComponent, AiAgentCustomerAccessComponent, AiAgentPermissionsComponent, AiAgentTrialComponent, FormSectionComponent, ReactiveFormsModule, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './ai-agent-form.component.html',
})
export class AiAgentFormComponent extends EngineFormBase {
  protected override defineTabs(): XrmFormTabDef[] {
    const say = (key: string) => this.lang.translate(key);
    return [
      { id: 'details', label: say('xrmForm.tabs.details'), icon: 'las la-list-alt' },
      { id: 'autonomy', label: say('aiAutonomy.tab'), icon: 'las la-robot' },
      { id: 'customer-access', label: say('aiCustomerAccess.tab'), icon: 'las la-users' },
      { id: 'permissions', label: say('aiPermissions.tab'), icon: 'las la-user-shield' },
      { id: 'trial', label: say('aiTrial.tab'), icon: 'las la-stopwatch' },
      ...recordTabDefs(this.name(), say),
    ];
  }
}
