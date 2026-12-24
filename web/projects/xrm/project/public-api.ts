// Project management: the pages that are no plain list or record (timesheets,
// bookings, capacity) and the parts a project's own form draws on its tabs
// (`@attome/xrm/project/registration`).
export { ProjectOverviewTabComponent }  from './tab/project-overview-tab/project-overview-tab.component';
export { ProjectWorkPlanTabComponent }  from './tab/project-work-plan-tab/project-work-plan-tab.component';
export { ProjectChangeRequestsTabComponent } from './tab/project-change-requests-tab/project-change-requests-tab.component';
export { ProjectService }               from './services/project.service';
export type {
  BaselineReason,
  ProjectSummary,
  WorkItemRollupRow,
  CaptureBaselineRequest,
  CaptureBaselineResponse,
  ChangeRequestDecisionResponse,
  TimesheetDecisionResponse,
} from './services/project.service';

export { ProjectTimesheetListComponent } from './timesheet/list/project-timesheet-list/project-timesheet-list.component';
export { TimesheetGridComponent } from './timesheet/timesheet-grid.component';

export { ResourceCapacityPageComponent } from './capacity/resource-capacity-page/resource-capacity-page.component';
export { ResourceCapacityService }        from './services/resource-capacity.service';
export type { CapacityRow, CapacityQuery } from './services/resource-capacity.service';
