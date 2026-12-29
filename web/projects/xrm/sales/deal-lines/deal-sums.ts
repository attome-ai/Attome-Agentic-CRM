import { Exact } from '@attome/base';
import type { RecordValues } from '@attome/xrm/core/entity/data';
import { isEmptyFieldValue } from '@attome/xrm/core/entity/rules';

/*
 * The arithmetic of the server (`attome_sales::pricing`), so that what somebody
 * sees while typing is what will be stored. All pure.
 */

/** How a line is paid when it is not paid again and again. */
export const ONCE = 'once';

/** Whether a line is paid every month or year. */
export function isRecurring(line: RecordValues): boolean {
  const paid = line['recurrence'];
  return !isEmptyFieldValue(paid) && paid !== ONCE;
}

/** For how many months a recurring line is agreed, where it says so. */
export function monthsOf(line: RecordValues): number | undefined {
  const months = Math.trunc(Number(line['term_months']));
  return months > 0 ? months : undefined;
}

/** What a line comes to. The discounts, `off` all lines the last, come off the price of one; only the line is rounded. */
export function lineTotal(line: RecordValues, off: Exact, places: number): Exact {
  const price = Exact.of(isEmptyFieldValue(line['sales_price']) ? line['list_price'] : line['sales_price']);
  const own = price.minus(price.percent(Exact.of(line['discount_percent']))).minus(Exact.of(line['discount_amount'])).atLeast(Exact.zero);
  const quantity = Exact.of(isEmptyFieldValue(line['quantity']) ? 1 : line['quantity']);
  return own.minus(own.percent(off)).times(quantity).round(places);
}

/** What is paid once, what a year brings, and all of it over the term of each line. */
export interface DealTotals { once: Exact; perYear: Exact; overTerm: Exact }

export function dealTotals(lines: readonly RecordValues[], off: Exact, places: number): DealTotals {
  const once = Exact.sum(lines.filter(line => !isRecurring(line)).map(line => lineTotal(line, off, places)));
  const years = lines.filter(isRecurring).map(line => ({
    total: lineTotal(line, off, places).times(Exact.of(line['recurrence'] === 'yearly' ? 1 : 12)),
    months: Exact.of(monthsOf(line) ?? 12),
  }));
  const months = Exact.sum(years.map(year => year.total.times(year.months)));
  return { once, perYear: Exact.sum(years.map(year => year.total)), overTerm: once.plus(months.over(Exact.of(12), places)) };
}
