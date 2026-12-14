import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The human-resources vertical's entity forms (verticals/human-resources/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerHumanResourcesEntityForms(registry: EntityRouteRegistry): void {
  registry.register('attendance', { loadFormComponent: () => import('./forms/attendance-form/attendance-form.component').then(m => m.AttendanceFormComponent) });
  registry.register('employee', { loadFormComponent: () => import('./forms/employee-form/employee-form.component').then(m => m.EmployeeFormComponent) });
  registry.register('leave_request', { loadFormComponent: () => import('./forms/leave-request-form/leave-request-form.component').then(m => m.LeaveRequestFormComponent) });
  registry.register('performance_review', { loadFormComponent: () => import('./forms/performance-review-form/performance-review-form.component').then(m => m.PerformanceReviewFormComponent) });
}
