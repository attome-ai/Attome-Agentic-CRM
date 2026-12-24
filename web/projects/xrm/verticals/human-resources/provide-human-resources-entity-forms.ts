import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The human-resources vertical's entity forms (verticals/human-resources/bundle.json).
// They stand on the shared record page (`xrm-base-form`). The vertical's entities
// exist only where its pack is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerHumanResourcesEntityForms(registry: EntityRouteRegistry): void {
  registry.register('performance_review', { loadFormComponent: () => import('./forms/performance-review-form/performance-review-form.component').then(m => m.PerformanceReviewFormComponent) });
}
