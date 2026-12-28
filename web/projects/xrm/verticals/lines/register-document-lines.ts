import type { EntityRouteRegistry } from '@attome/xrm/core/entity/data';

import { invoiceLines } from './invoice-lines';
import { orderLines, quoteLines } from './sold-lines';

/** Tells the table of lines about prices, VAT and totals. The types exist only where their pack is installed. */
export function registerDocumentLines(registry: Pick<EntityRouteRegistry, 'register'>): void {
  registry.register('quote_line', { lines: quoteLines });
  registry.register('order_line', { lines: orderLines });
  registry.register('invoice_line', { lines: invoiceLines });
}
