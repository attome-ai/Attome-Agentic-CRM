// The forms of the project records, apart from `@attome/xrm/project` (the pages
// and the parts that draw a plan): the app's composition root
// (`src/app/attome-metadata-form-loaders.ts`) imports this entry only once one
// of these records is opened. The project's own form fetches the drawing parts
// itself (`@defer`), so opening a timesheet or an issue does not wait for them.
export { ProjectFormComponent }                from './forms/project-form/project-form.component';
export { ProjectWorkItemFormComponent }        from './work-item/form/work-item-form/work-item-form.component';
export { ProjectDeliverableFormComponent }     from './deliverable/form/deliverable-form/deliverable-form.component';
export { ProjectIssueFormComponent }           from './issue/form/issue-form/issue-form.component';
export { ProjectChangeRequestFormComponent }   from './change-request/form/change-request-form/change-request-form.component';
export { ProjectPortfolioFormComponent }              from './forms/project-portfolio-form/project-portfolio-form.component';
export { ProjectProgramFormComponent }                from './forms/project-program-form/project-program-form.component';
export { ProjectWorkItemDependencyFormComponent }     from './forms/project-work-item-dependency-form/project-work-item-dependency-form.component';
export { ProjectBaselineFormComponent }               from './forms/project-baseline-form/project-baseline-form.component';
export { ProjectBaselineItemFormComponent }           from './forms/project-baseline-item-form/project-baseline-item-form.component';
export { ProjectResourceRateFormComponent }           from './forms/project-resource-rate-form/project-resource-rate-form.component';
export { ProjectTimesheetFormComponent }              from './forms/project-timesheet-form/project-timesheet-form.component';
export { ProjectTimeEntryFormComponent }              from './forms/project-time-entry-form/project-time-entry-form.component';
export { ProjectTeamFormComponent }                   from './forms/project-team-form/project-team-form.component';
export { ResourceAllocationFormComponent }            from './forms/resource-allocation-form/resource-allocation-form.component';
export { ProjectTemplateFormComponent }               from './forms/project-template-form/project-template-form.component';
export { ProjectMeetingFormComponent }                from './forms/project-meeting-form/project-meeting-form.component';
export { ProjectLessonFormComponent }                 from './forms/project-lesson-form/project-lesson-form.component';
export { registerProjectEntityForms }   from './provide-project-entity-forms';
