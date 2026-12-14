/**
 * "dashboard component can also be used in normal forms": embed a dashboard
 * by id or by tag(s) inside any unrelated record's form, and the home page.
 *
 * AA14-T6: its own entry point, and it loads the viewer (`@attome/xrm/dashboard`)
 * only once there is a dashboard to show, so the home page's "no home
 * dashboard yet" card renders without the viewer, the charts and the record
 * form code.
 */
export { DashboardEmbedComponent } from './dashboard-embed/dashboard-embed.component';
