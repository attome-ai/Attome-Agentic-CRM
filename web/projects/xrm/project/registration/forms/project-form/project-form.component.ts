import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { EngineFormBase, FormSectionComponent, XrmBaseFormComponent, XrmTabDirective, recordTabDefs } from '@attome/xrm/core/entity';
import type { XrmFormTabDef } from '@attome/xrm/core/entity';
import { RelatedGridComponent } from '@attome/xrm/core/entity/tabs';
import { ProjectChangeRequestsTabComponent, ProjectOverviewTabComponent, ProjectWorkPlanTabComponent } from '@attome/xrm/project';

/** What belongs to a project and is shown as a plain list on a tab of its own. */
const LISTS = [
  { id: 'deliverables', entity: 'project_deliverable', icon: 'las la-clipboard-check' },
  { id: 'issues', entity: 'project_issue', icon: 'las la-exclamation-triangle' },
  { id: 'teams', entity: 'project_team', icon: 'las la-users' },
  { id: 'meetings', entity: 'project_meeting', icon: 'las la-calendar' },
  { id: 'lessons', entity: 'project_lesson', icon: 'las la-lightbulb' },
] as const;

/**
 * The form of a project: how it stands and what it is about on the first tab,
 * then its work plan, deliverables, issues and change requests. The parts that
 * draw the plan come with `@attome/xrm/project` once a saved project is opened.
 */
@Component({
  selector:   'attome-project-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormSectionComponent, MessageComponent, ProjectChangeRequestsTabComponent, ProjectOverviewTabComponent, ProjectWorkPlanTabComponent, ReactiveFormsModule,
    RelatedGridComponent, RouterLink, TranslatePipe, XrmBaseFormComponent, XrmTabDirective,
  ],
  templateUrl: './project-form.component.html',
  styleUrl: './project-form.component.css',
})
export class ProjectFormComponent extends EngineFormBase {
  protected readonly about = ['name', 'project_code', 'organization_id', 'program_id', 'owner_id', 'delivery_type', 'status', 'health', 'priority', 'is_confidential'];
  protected readonly time = ['start_date', 'target_end_date', 'actual_start_date', 'actual_end_date', 'budget_amount', 'budget_consumed'];
  protected readonly purpose = ['description', 'objectives', 'success_criteria', 'assumptions', 'constraints'];
  protected readonly lists = LISTS;
  /** What everything on the project's tabs is filtered by, and starts with. */
  protected readonly ofProject = computed(() => [{ field: 'project_id', value: this.id() ?? '' }]);

  protected override defineTabs(): XrmFormTabDef[] {
    const word = (key: string) => this.lang.translate(`projectForm.${key}`);
    const own: XrmFormTabDef[] = this.isEdit() ? [
      { id: 'plan', label: word('plan'), icon: 'las la-tasks' },
      { id: 'changes', label: word('changes'), icon: 'las la-exchange-alt' },
      ...LISTS.map(({ id, icon }) => ({ id, label: word(id), icon })),
    ] : [];
    return [
      { id: 'details', label: word('overview'), icon: 'las la-list-alt' },
      ...own,
      ...recordTabDefs(this.name(), key => this.lang.translate(key)),
    ];
  }
}
