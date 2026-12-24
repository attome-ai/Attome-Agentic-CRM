// `@attome/xrm/dashboard/layout-forms`: the forms of a dashboard's parts (version, section, breakpoint, widget,
// variable, parameter). An entry of its own, so the page editor does not download record forms it never shows;
// the host app loads it when one of these records is first opened.
export { DashboardVersionFormComponent } from './dashboard-version-form/dashboard-version-form.component';
export { DashboardSectionFormComponent } from './dashboard-section-form/dashboard-section-form.component';
export { DashboardSectionBreakpointFormComponent } from './dashboard-section-breakpoint-form/dashboard-section-breakpoint-form.component';
export { DashboardWidgetFormComponent } from './dashboard-widget-form/dashboard-widget-form.component';
export { DashboardVariableFormComponent } from './dashboard-variable-form/dashboard-variable-form.component';
export { DashboardParameterFormComponent } from './dashboard-parameter-form/dashboard-parameter-form.component';
export { registerDashboardLayoutForms } from './register';
