import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The vendor-supplier vertical's entity forms (verticals/vendor-supplier/bundle.json).
// They stand on the shared record page (`xrm-base-form`). The vertical's entities
// exist only where its pack is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerVendorSupplierEntityForms(registry: EntityRouteRegistry): void {
  registry.register('vendor', { loadFormComponent: () => import('./forms/vendor-form/vendor-form.component').then(m => m.VendorFormComponent) });
  registry.register('vendor_evaluation', { loadFormComponent: () => import('./forms/vendor-evaluation-form/vendor-evaluation-form.component').then(m => m.VendorEvaluationFormComponent) });
}
