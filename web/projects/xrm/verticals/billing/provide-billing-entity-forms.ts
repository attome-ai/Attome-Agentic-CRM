import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

// The billing pack's entity forms (roadmap F4-T15). `invoice` itself is the
// finance vertical's form, which shows billing's sections when the pack is
// installed; `region_tax_rate` is the regions pack's entity, which billing's
// tax engine reads. An entity that is not installed leaves its registration
// inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly (260KB lazy-chunk cap).
export function registerBillingEntityForms(registry: EntityRouteRegistry): void {
  registry.register('invoice_line', { loadFormComponent: () => import('./forms/invoice-line-form/invoice-line-form.component').then(m => m.InvoiceLineFormComponent) });
  registry.register('invoice_schedule', { loadFormComponent: () => import('./forms/invoice-schedule-form/invoice-schedule-form.component').then(m => m.InvoiceScheduleFormComponent) });
  registry.register('region_tax_rate', { loadFormComponent: () => import('./forms/region-tax-rate-form/region-tax-rate-form.component').then(m => m.RegionTaxRateFormComponent) });
}
