import { Exact } from '@attome/base';
import type { RecordValues } from '@attome/xrm/core/entity/data';

/*
 * The arithmetic of the server (`attome_sales::quote`, `attome_billing::tax`),
 * so that what somebody sees while typing is what will be stored. Every amount
 * is rounded to the currency's decimals where the server rounds it: what a
 * line comes to, never the price of one, which may be finer. All pure.
 */

const HUNDRED = Exact.of(100);

/** A percent as a line has it; null while no rate is known. */
export function rateOf(value: unknown): Exact | null {
  return value === null || value === undefined || value === '' ? null : Exact.of(value);
}

/** A line of a quote or an order. `net` is before VAT, and never less than nothing. */
export interface SoldLine { gross: Exact; net: Exact; rate: Exact | null; vat: Exact }

export function soldLine(line: RecordValues, places: number): SoldLine {
  const gross = Exact.of(line['quantity']).times(Exact.of(line['unit_price'])).round(places);
  const net = gross.minus(Exact.of(line['discount_amount'])).atLeast(Exact.zero);
  const rate = rateOf(line['vat_rate']);
  return { gross, net, rate, vat: rate ? net.percent(rate).round(places) : Exact.of(line['tax_amount']) };
}

/** The VAT on a line that comes to `net` after the document's own discount: by its rate, else that part of the VAT it has. */
function vatOn(line: SoldLine, net: Exact, places: number): Exact {
  return line.rate ? net.percent(line.rate).round(places) : line.vat.times(net).over(line.net, places);
}

export interface SoldTotals { subtotal: Exact; discount: Exact; vat: Exact; total: Exact }

/**
 * What the lines come to with `percent` off the whole document. Each line's
 * share of that discount is cut from the running total, so the shares come to
 * exactly the discount.
 */
export function soldTotals(lines: readonly SoldLine[], percent: Exact, places: number): SoldTotals {
  const off = percent.atLeast(Exact.zero);
  const part = off.atLeast(HUNDRED).is(HUNDRED) ? off : HUNDRED;
  let running = Exact.zero;
  let given = Exact.zero;
  let subtotal = Exact.zero;
  let vat = Exact.zero;
  let net = Exact.zero;
  for (const line of lines) {
    running = running.plus(line.net);
    const share = running.percent(part).round(places).minus(given);
    given = given.plus(share);
    const rest = line.net.minus(share);
    subtotal = subtotal.plus(line.gross);
    vat = vat.plus(vatOn(line, rest, places));
    net = net.plus(rest);
  }
  return { subtotal, discount: subtotal.minus(net), vat, total: net.plus(vat) };
}

/** The totals of an order: what is charged for shipping comes on top, with its VAT. */
export function withShipping(totals: SoldTotals, shipping: Exact, rate: Exact | null, places: number): SoldTotals {
  const vat = rate ? shipping.percent(rate).round(places) : Exact.zero;
  return { ...totals, vat: totals.vat.plus(vat), total: totals.total.plus(shipping).plus(vat) };
}

/** A line of an invoice: its total holds the VAT. */
export interface BilledLine { net: Exact; vat: Exact; total: Exact }

export function billedLine(line: RecordValues, places: number): BilledLine {
  const net = Exact.of(line['quantity']).times(Exact.of(line['unit_price'])).minus(Exact.of(line['discount'])).round(places);
  const vat = net.percent(rateOf(line['vat_rate']) ?? Exact.zero).round(places);
  return { net, vat, total: net.plus(vat) };
}

/** The one rate all the lines that cost something have; null when they differ or have none. */
export function commonRate(lines: readonly { net: Exact; rate: Exact | null }[]): number | null {
  const rates = lines.filter(line => !line.net.isZero).map(line => line.rate);
  const first = rates.at(0);
  return first && rates.every(rate => rate?.is(first)) ? first.toNumber() : null;
}
