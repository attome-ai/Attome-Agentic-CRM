import { Exact } from '@attome/base';
import { describe, expect, it } from 'vitest';
import { dealTotals, lineTotal } from './deal-sums';

const none = Exact.zero;
const total = (line: object, off = none, places = 2) => lineTotal(line as Record<string, unknown>, off, places).toString();

describe('what a line of a deal comes to (D6-T3)', () => {
  it('is its price, less a percent, less an amount off each, less the discount on all lines, times how many', () => {
    expect(total({ quantity: 3, list_price: 19.99 })).toBe('59.97');
    expect(total({ quantity: 2, list_price: 100, sales_price: 90 })).toBe('180.00');
    expect(total({ quantity: 2, sales_price: 100, discount_percent: 10, discount_amount: 5 }, Exact.of(20))).toBe('136.00');
    expect(total({ sales_price: 70 })).toBe('70.00');
  });

  it('is never less than nothing, and rounded once, to what the currency has', () => {
    expect(total({ quantity: 1, sales_price: 10, discount_amount: 20 })).toBe('0.00');
    expect(total({ quantity: 3, sales_price: 0.335 })).toBe('1.01');
    expect(total({ quantity: 3, list_price: 1.2345 }, none, 3)).toBe('3.704');
  });

  it('adds up what is paid once, what a year brings, and the whole term', () => {
    const { once, perYear, overTerm } = dealTotals([
      { quantity: 1, sales_price: 500, recurrence: 'once' },
      { quantity: 2, sales_price: 10, recurrence: 'monthly', term_months: 24 },
      { quantity: 1, sales_price: 100, recurrence: 'yearly', term_months: -3 },
    ], none, 2);
    expect([once, perYear, overTerm].map(sum => sum.toNumber())).toEqual([500, 340, 1080]);
  });
});
