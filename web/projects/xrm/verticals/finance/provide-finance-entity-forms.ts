import { type EntityRouteRegistry, type RecordStep, type RecordValues, stepsOf } from '@attome/xrm/core/entity/data';

// The finance vertical's entity forms (verticals/finance/bundle.json).
// They stand on the shared record page (`xrm-base-form`). The vertical's entities
// exist only where its pack is installed, so an unused registration is inert.
//
// Called from `EntityRouteRegistry.ensureLoaded`'s lazy `import()`, not
// eagerly — see that class's doc comment for why (260KB lazy-chunk cap).
export function registerFinanceEntityForms(registry: EntityRouteRegistry): void {
  registry.register('invoice', {
    loadFormComponent: () => import('./forms/invoice-form/invoice-form.component').then(m => m.InvoiceFormComponent),
    recordActions: () => import('./documents/invoice-actions').then(m => m.invoiceActions),
    recordSteps: invoiceSteps,
  });
}

/** With the billing app an invoice is issued, and its payment told apart; a credit note ends with that. */
function invoiceSteps(invoice: RecordValues): RecordStep[] {
  if (!('payment_status' in invoice)) return stepsOf('status', 'draft', 'sent', 'paid');
  const issued = [...stepsOf('status', 'draft'), { field: 'status', states: ['issued', 'sent'] }];
  return (invoice['kind'] ?? 'invoice') === 'invoice' ? [...issued, ...stepsOf('payment_status', 'paid')] : issued;
}
