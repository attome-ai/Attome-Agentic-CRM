// @attome/xrm/workflow: flows beyond what the pages of any record type can do:
// starting one, its designer, the templates it can start from, and its runs.
// The list and the record of a flow are generic pages with a few parts of
// their own (`@attome/xrm/workflow/registration`, a lighter entry point that
// does not bring the designer along).
export { WorkflowAdminService }        from './services/workflow-admin.service';
export { WorkflowCreatePageComponent } from './workflow-definition/page/workflow-create-page/workflow-create-page.component';
export { WorkflowDesignerComponent }   from './workflow-designer/workflow-designer.component';
export { FlowRunsComponent }           from './runs/flow-runs.component';
export { FlowRunComponent }            from './runs/flow-run.component';
export { FlowTemplatesComponent }      from './templates/flow-templates.component';
export { FlowWords }                   from './flow-words';
export type {
  DefinitionListItem, DefinitionDetail, VersionSummary, VersionDetail,
  CreateDefinitionBody, UpdateDefinitionBody, CreateVersionBody, UpdateVersionGraphBody,
  StepHandlerInfo, FlowRun, FlowRunDetail, FlowStepRun, StartInstanceBody,
} from './services/workflow-admin.service';
