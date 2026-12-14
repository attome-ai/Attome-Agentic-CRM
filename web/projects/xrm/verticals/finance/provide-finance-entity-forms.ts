import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The finance vertical's entity forms (verticals/finance/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerFinanceEntityForms(registry: EntityRouteRegistry): void {
  registry.register('budget', { loadFormComponent: () => import('./forms/budget-form/budget-form.component').then(m => m.BudgetFormComponent) });
  registry.register('cost_center', { loadFormComponent: () => import('./forms/cost-center-form/cost-center-form.component').then(m => m.CostCenterFormComponent) });
  registry.register('expense', { loadFormComponent: () => import('./forms/expense-form/expense-form.component').then(m => m.ExpenseFormComponent) });
  registry.register('invoice', { loadFormComponent: () => import('./forms/invoice-form/invoice-form.component').then(m => m.InvoiceFormComponent) });
  registry.register('payment', { loadFormComponent: () => import('./forms/payment-form/payment-form.component').then(m => m.PaymentFormComponent) });
}
