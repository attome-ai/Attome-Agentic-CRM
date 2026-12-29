import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';
import { LEAD_ACTIONS } from './lead.actions';

// The crm vertical's entity forms (verticals/crm/bundle.json).
// They stand on the shared record page (`xrm-base-form`). The vertical's entities
// exist only where its pack is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerCrmEntityForms(registry: EntityRouteRegistry): void {
  registry.register('account', {
    loadFormComponent: () => import('./forms/account-form/account-form.component').then(m => m.AccountFormComponent),
    recordActions: () => import('./crm-pages').then(m => m.accountActions),
  });
  // Its form comes with the pack.
  registry.register('lead', { selectionActions: [...LEAD_ACTIONS] });
  registry.register('contact', { loadFormComponent: () => import('./forms/contact-form/contact-form.component').then(m => m.ContactFormComponent) });
  registry.register('opportunity', {
    loadFormComponent: () => import('./forms/opportunity-form/opportunity-form.component').then(m => m.OpportunityFormComponent),
    recordActions: () => import('./crm-pages').then(m => m.dealActions),
  });
}
