import { computed, inject } from '@angular/core';
import { CurrencyService, Exact } from '@attome/base';
import { dayOf } from '@attome/xrm';
import type { LineRulesFactory } from '@attome/xrm/core/entity/data';

import { productPrice } from './product-price';
import { billedLine, commonRate, rateOf } from './sums';
import { rateFor, ratesOn, vatColumn } from './vat';

/**
 * The lines of an invoice. Each is about a product or only described, and its
 * VAT is the one of the day the invoice is for. The table shows what a line
 * comes to before VAT; `line_total` is stored with it.
 */
export const invoiceLines: LineRulesFactory = document => {
  const currencies = inject(CurrencyService);
  const places = computed(() => { const code = document()['currency']; return currencies.decimals(typeof code === 'string' ? code : null); });
  const rates = ratesOn(computed(() => dayOf(document()['supply_date']) ?? dayOf(document()['issued_date'])));
  return {
    closed: computed(() => { const status = document()['status']; return !status || status === 'draft' ? null : 'xrmLines.invoiceClosed'; }),
    item: { record: 'product_ref', words: 'description' },
    beside: { product_ref: 'sku' },
    columns: {
      product_ref: { label: 'xrmLines.productOrService' },
      quantity: { label: 'xrmLines.quantity' },
      unit_price: { label: 'xrmLines.price' },
      discount: { label: 'xrmLines.discount', value: line => Number(line['discount']) || null },
      vat_category: vatColumn(rates),
      line_total: { label: 'xrmLines.total', strong: true, value: line => billedLine(line, places()).net.toNumber() },
    },
    reads: ['vat_rate', 'vat_amount'],
    begins: { quantity: 1, vat_category: 'standard' },
    workedOut: ['line_total', 'vat_amount', 'vat_rate'],
    workOut: line => {
      const vat_rate = rateFor(line, rates());
      const { vat, total } = billedLine({ ...line, vat_rate }, places());
      return { vat_rate, vat_amount: vat.toNumber(), line_total: total.toNumber() };
    },
    totals: lines => {
      const billed = lines.map(line => ({ ...billedLine(line, places()), rate: rateOf(line['vat_rate']) }));
      const sum = (part: 'net' | 'vat' | 'total') => Exact.sum(billed.map(line => line[part])).toNumber();
      return [
        { field: 'net_total', label: 'xrmLines.subtotal', amount: sum('net') },
        { field: 'vat_total', label: 'xrmLines.vatSum', amount: sum('vat'), percent: commonRate(billed) },
        { field: 'grand_total', label: 'xrmLines.total', amount: sum('total') },
      ];
    },
    known: productPrice(document),
  };
};
