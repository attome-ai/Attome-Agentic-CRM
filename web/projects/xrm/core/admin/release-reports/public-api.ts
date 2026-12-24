// Solution 7 Phase 2 (D-788, D-791): what each release did that somebody
// should know about: the list (`/xrm/admin/release-reports`) and one release
// with its decisions (`/xrm/admin/release-reports/{id}`, where the
// notification after an update leads). Its own entry point, so that routes
// that load the `@attome/xrm/core/admin` barrel do not download these pages
// too (D-314).
export { ReleaseReportListComponent } from './report-list/release-report-list.component';
export { ReleaseReportDetailComponent } from './report-detail/release-report-detail.component';
