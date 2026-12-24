import type { EntityRouteRegistry } from '@attome/xrm/core/entity';
import { WorkflowDefinitionFormComponent } from './workflow-definition/form/workflow-definition-form/workflow-definition-form.component';

// Workflows are listed and opened on the generic pages. Only two things are
// their own: "New" leads to the page that draws the first version, and the
// form has a way to the designer.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly: see that class for why.
export function registerWorkflowEntityForms(registry: EntityRouteRegistry): void {
  registry.register('workflow_definition', {
    newPage: '/xrm/admin/workflow/definitions/new',
    formComponent: WorkflowDefinitionFormComponent,
  });
}
