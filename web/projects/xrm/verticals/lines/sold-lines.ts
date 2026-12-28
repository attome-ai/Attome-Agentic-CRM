import { Signal, computed, inject, signal } from '@angular/core';
import { CurrencyService, Exact } from '@attome/base';
import type { LineRules, LineRulesFactory, LineTotal, RecordValues } from '@attome/xrm/core/entity/data';

import { productPrice } from './product-price';
import { commonRate, soldLine, soldTotals, withShipping } from './sums';
import type { SoldTotals } from './sums';
import { rateFor, ratesOn, vatColumn } from './vat';

const isDraft = (document: RecordValues): boolean => { const status = document['status']; return !status || status === 'draft'; };

/** What quotes and orders have in common: a line's price is without VAT, and so is what the line comes to. */
function sold(document: Signal<RecordValues>, closed: Signal<string | null>, sums: { vat: string; total: (lines: readonly RecordValues[], places: number, rate: Exact | null) => SoldTotals; more?: (document: RecordValues) => LineTotal[] }): LineRules {
  const currencies = inject(CurrencyService);
  const rates = ratesOn(signal(null));
  const places = computed(() => { const code = document()['currency']; return currencies.decimals(typeof code === 'string' ? code : null); });
  return {
    closed,
    beside: { product_ref: 'sku' },
    columns: {
      product_ref: { label: 'xrmLines.product' },
      quantity: { label: 'xrmLines.quantity' },
      unit_price: { label: 'xrmLines.price', money: true },
      discount_amount: { label: 'xrmLines.discount', value: line => Number(line['discount_amount']) || null },
      vat_category: vatColumn(rates),
      line_total: { label: 'xrmLines.total', money: true, strong: true },
    },
    reads: ['vat_rate', 'tax_amount'],
    begins: { quantity: 1 },
    workedOut: ['line_total', 'tax_amount', 'vat_rate'],
    workOut: line => {
      // Without a rate the line keeps the VAT it was given.
      const vat_rate = rateFor(line, rates());
      const { net, vat } = soldLine({ ...line, vat_rate }, places());
      return { vat_rate, line_total: net.toNumber(), tax_amount: vat.toNumber() };
    },
    totals: lines => {
      const standard = rates().get('standard');
      const { subtotal, discount, vat, total } = sums.total(lines, places(), standard === undefined ? null : Exact.of(standard));
      return [
        { field: 'subtotal', label: 'xrmLines.subtotal', amount: subtotal.toNumber() },
        { field: 'discount_total', label: 'xrmLines.discount', amount: discount.toNumber(), optional: true },
        ...sums.more?.(document()) ?? [],
        { field: sums.vat, label: 'xrmLines.vatSum', amount: vat.toNumber(), percent: commonRate(lines.map(line => soldLine(line, places()))) },
        { field: 'grand_total', label: 'xrmLines.total', amount: total.toNumber() },
      ];
    },
    known: productPrice(document),
  };
}

/** The lines of a quote. The quote's own discount is a percent off all of them. */
export const quoteLines: LineRulesFactory = document => sold(
  document,
  computed(() => isDraft(document()) ? null : 'xrmLines.quoteClosed'),
  {
    vat: 'vat_estimate',
    total: (lines, places) => soldTotals(lines.map(line => soldLine(line, places)), Exact.of(document()['discount_percent']), places),
  },
);

/** The lines of an order, and what its shipping costs. One that came from a shop is as the customer placed it. */
export const orderLines: LineRulesFactory = document => sold(
  document,
  computed(() => document()['source'] ? 'xrmLines.orderFromShop' : isDraft(document()) ? null : 'xrmLines.orderClosed'),
  {
    vat: 'tax_total',
    total: (lines, places, rate) => withShipping(
      soldTotals(lines.map(line => soldLine(line, places)), Exact.zero, places), Exact.of(document()['shipping_total']), rate, places,
    ),
    more: order => [{ field: 'shipping_total', label: 'xrmLines.shipping', amount: Exact.of(order['shipping_total']).toNumber(), optional: true }],
  },
);
