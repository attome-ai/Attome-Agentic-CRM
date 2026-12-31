import { Exact } from '@attome/base';
import { describe, expect, it } from 'vitest';

import { billedLine, commonRate, rateOf, soldLine, soldTotals, withShipping } from './sums';

const line = (quantity: number, unit_price: number, discount_amount = 0, vat_rate: number | string | null = null, tax_amount = 0) =>
  ({ quantity, unit_price, discount_amount, vat_rate, tax_amount });
const words = (amounts: object) => Object.fromEntries(Object.entries(amounts).map(([name, amount]) => [name, String((amount as Exact).toNumber())]));

/** The figures are those of the server's own tests (`attome_sales::quote`, `attome_billing::tax`). */
describe('sums of quotes, orders and invoices', () => {
  it('never lets a line come to less than nothing, and rounds to the currency', () => {
    expect(soldLine(line(3, 100, 50), 2).net.toNumber()).toBe(250);
    expect(soldLine(line(1, 10, 50), 2).net.toNumber()).toBe(0);
    // regression: the price of one was rounded before it was multiplied, and 100,000 messages at 0.045 were sold at 0.05.
    expect(soldLine(line(100_000, 0.045), 2).net.toNumber()).toBe(4500);
    // A dinar has three decimals.
    expect(soldLine(line(3, 0.3335), 3).net.toNumber()).toBe(1.001);
  });

  it('takes VAT on what the discounts leave', () => {
    const lines = [line(3, 100, 50, 15), line(1, 200, 0, '15')].map(one => soldLine(one, 2));
    expect(words(soldTotals(lines, Exact.of(10), 2))).toEqual({ subtotal: '500', discount: '95', vat: '60.75', total: '465.75' });
    // VAT that was given as an amount shrinks the same way.
    expect(soldTotals([soldLine(line(3, 100, 50, null, 37.5), 2)], Exact.of(10), 2).vat.toNumber()).toBe(33.75);
  });

  it('spreads a discount to the last cent', () => {
    const lines = Array.from({ length: 7 }, () => soldLine(line(1, 0.05), 2));
    expect(soldTotals(lines, Exact.of(33), 2).discount.toNumber()).toBe(0.12);
    expect(soldTotals(lines, Exact.of(250), 2).discount.toNumber()).toBe(0.35);
    expect(soldTotals(lines, Exact.of(-5), 2).discount.toNumber()).toBe(0);
  });

  it('adds what shipping costs, with its VAT', () => {
    const totals = soldTotals([soldLine(line(1, 100, 0, 15), 2)], Exact.zero, 2);
    expect(words(withShipping(totals, Exact.of(20), Exact.of(15), 2))).toMatchObject({ subtotal: '100', vat: '18', total: '138' });
    expect(withShipping(totals, Exact.of(20), null, 2).total.toNumber()).toBe(135);
  });

  it('works an invoice line out, with its VAT in the total', () => {
    expect(words(billedLine({ quantity: 1, unit_price: 0.105, vat_rate: 15 }, 2))).toEqual({ net: '0.11', vat: '0.02', total: '0.13' });
    expect(words(billedLine({ quantity: '2', unit_price: '10', discount: '5' }, 2))).toEqual({ net: '15', vat: '0', total: '15' });
  });

  it('names a percent only when every line that costs something has it', () => {
    const at = (net: number, rate: number | null) => ({ net: Exact.of(net), rate: rateOf(rate) });
    expect(commonRate([at(10, 15), at(5, 15), at(0, 0)])).toBe(15);
    expect(commonRate([at(10, 15), at(5, 0)])).toBeNull();
    expect(commonRate([at(10, 15), at(5, null)])).toBeNull();
    expect(commonRate([])).toBeNull();
  });
});
