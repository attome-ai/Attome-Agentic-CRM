import { EntityRouteRegistry } from '@attome/xrm/core/entity';
import { DashboardPageRecordComponent } from './dashboard-page-record.component';
import { DashboardEditorComponent } from './dashboard/form/dashboard-editor/dashboard-editor.component';
import { dashboardActions } from './dashboard.actions';

/**
 * What stands in for the plain form of a dashboard and of its pages. A
 * dashboard has its details, its review and its versions on its own form;
 * what its pages show is arranged in the designer (`@attome/xrm/dashboard/designer`),
 * which is also where the record of a page leads.
 *
 * Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, so none of
 * it is loaded with another module's pages. The other records of a dashboard
 * register from `@attome/xrm/dashboard/layout-forms` and
 * `@attome/xrm/dashboard/modeling-forms`.
 */
export function registerDashboardEntityForms(registry: EntityRouteRegistry): void {
  registry.register('attome_dashboard', { formComponent: DashboardEditorComponent, selectionActions: dashboardActions() });
  registry.register('dashboard_page', { formComponent: DashboardPageRecordComponent });
}
