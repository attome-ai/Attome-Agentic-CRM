import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The crm vertical's entity forms (verticals/crm/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerCrmEntityForms(registry: EntityRouteRegistry): void {
  registry.register('account', { loadFormComponent: () => import('./forms/account-form/account-form.component').then(m => m.AccountFormComponent) });
  registry.register('activity', { loadFormComponent: () => import('./forms/activity-form/activity-form.component').then(m => m.ActivityFormComponent) });
  registry.register('contact', { loadFormComponent: () => import('./forms/contact-form/contact-form.component').then(m => m.ContactFormComponent) });
  registry.register('lead', { loadFormComponent: () => import('./forms/lead-form/lead-form.component').then(m => m.LeadFormComponent) });
  registry.register('opportunity', { loadFormComponent: () => import('./forms/opportunity-form/opportunity-form.component').then(m => m.OpportunityFormComponent) });
}
