import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@attome/base';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { JoinedRecordsComponent } from '@attome/xrm/core/entity/tabs';
import { TeamRolesPanelComponent } from '@attome/xrm/core/entity/team-roles-panel';

/** The form of a team: what it is, who is in it and which roles it gives them. */
@Component({
  selector:   'xrm-team-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormSectionComponent, JoinedRecordsComponent, ReactiveFormsModule, TeamRolesPanelComponent, TranslatePipe, XrmBaseFormComponent, XrmTabDirective],
  templateUrl: './team-form.component.html',
})
export class TeamFormComponent extends EngineFormBase {
  protected readonly names = computed(() => this.sortedFields().map(field => field.name));

  protected override defineTabs(): XrmFormTabDef[] {
    return [
      { id: 'general', label: 'General', icon: 'las la-list-alt' },
      ...(this.isEdit() ? [
        { id: 'users', label: this.lang.translate('teamForm.people'), icon: 'las la-user-friends' },
        { id: 'roles', label: this.lang.translate('teamForm.roles'), icon: 'las la-shield-alt' },
      ] : []),
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
