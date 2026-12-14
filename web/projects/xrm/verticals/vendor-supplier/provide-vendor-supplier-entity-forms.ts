import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The vendor-supplier vertical's entity forms (verticals/vendor-supplier/bundle.json).
// SYSTEM-CHANGES.md Topic 14: every entity has its own form in code; these are
// bundle scaffolds (scripts/bundle-to-form-component.mjs) on the shared base
// form, still to be designed by hand (D-773). The vertical's entities exist
// only where its bundle is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerVendorSupplierEntityForms(registry: EntityRouteRegistry): void {
  registry.register('vendor', { loadFormComponent: () => import('./forms/vendor-form/vendor-form.component').then(m => m.VendorFormComponent) });
  registry.register('vendor_compliance_document', { loadFormComponent: () => import('./forms/vendor-compliance-document-form/vendor-compliance-document-form.component').then(m => m.VendorComplianceDocumentFormComponent) });
  registry.register('vendor_evaluation', { loadFormComponent: () => import('./forms/vendor-evaluation-form/vendor-evaluation-form.component').then(m => m.VendorEvaluationFormComponent) });
}
