import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The enterprise-architecture vertical's entity forms (verticals/enterprise-architecture/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerEnterpriseArchitectureEntityForms(registry: EntityRouteRegistry): void {
  registry.register('ea_application', { loadFormComponent: () => import('./forms/ea-application-form/ea-application-form.component').then(m => m.EaApplicationFormComponent) });
  registry.register('ea_capability', { loadFormComponent: () => import('./forms/ea-capability-form/ea-capability-form.component').then(m => m.EaCapabilityFormComponent) });
  registry.register('ea_system', { loadFormComponent: () => import('./forms/ea-system-form/ea-system-form.component').then(m => m.EaSystemFormComponent) });
  registry.register('ea_technology', { loadFormComponent: () => import('./forms/ea-technology-form/ea-technology-form.component').then(m => m.EaTechnologyFormComponent) });
}
