import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LineRulesFactory, RecordValues } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { invoiceLines } from './invoice-lines';
import { orderLines, quoteLines } from './sold-lines';

const RATES = { country: 'SA', rates: [{ category: 'standard', percent: '15' }, { category: 'zero_rated', percent: '0' }, { category: 'exempt', percent: '0' }] };
const PRICE = { unit_price: '2900', vat_category: 'standard', vat_rate: '15' };

function setUp(make: LineRulesFactory, about: RecordValues = { currency: 'SAR' }, answers: { rates?: unknown; price?: unknown } = {}) {
  const get = vi.fn((path: string, _query?: object) => path.endsWith('/vat-rates') ? answers.rates ?? of(RATES) : of(answers.price ?? PRICE));
  TestBed.configureTestingModule({ providers: pageProviders({ get }) });
  const document = signal(about);
  const rules = TestBed.runInInjectionContext(() => make(document));
  TestBed.tick();
  return { rules, document, get };
}
const amounts = (totals: readonly { field: string; amount: number }[]) => Object.fromEntries(totals.map(total => [total.field, total.amount]));

describe('the lines of quotes, orders and invoices', () => {
  it('works a quote line out and adds the quote up with its own discount', () => {
    const { rules, document } = setUp(quoteLines, { currency: 'SAR', discount_percent: 10 });
    const lines = [{ quantity: 3, unit_price: 100, discount_amount: 50, vat_category: 'standard' }, { quantity: 1, unit_price: 200 }].map(line => ({ ...line, ...rules.workOut(line) }));
    expect(lines[0]).toMatchObject({ line_total: 250, tax_amount: 37.5, vat_rate: '15' });
    const totals = rules.totals(lines);
    expect(amounts(totals)).toEqual({ subtotal: 500, discount_total: 95, vat_estimate: 60.75, grand_total: 465.75 });
    expect(totals.find(total => total.field === 'vat_estimate')?.percent).toBe(15);
    document.set({ currency: 'SAR' });
    expect(amounts(rules.totals(lines))).toMatchObject({ discount_total: 50, grand_total: 517.5 });
  });

  it('counts in the decimals of the currency', () => {
    const { rules } = setUp(quoteLines, { currency: 'KWD' }, { rates: of({ rates: [{ category: 'standard', percent: '5' }] }) });
    expect(rules.workOut({ quantity: 3, unit_price: 0.333 })).toMatchObject({ line_total: 0.999, tax_amount: 0.05 });
  });

  it('adds what shipping costs to an order', () => {
    const { rules } = setUp(orderLines, { currency: 'SAR', shipping_total: 20 });
    const line = { quantity: 1, unit_price: 100, vat_category: 'standard' };
    const totals = rules.totals([{ ...line, ...rules.workOut(line) }]);
    expect(totals.map(total => total.field)).toEqual(['subtotal', 'discount_total', 'shipping_total', 'tax_total', 'grand_total']);
    expect(amounts(totals)).toMatchObject({ shipping_total: 20, tax_total: 18, grand_total: 138 });
  });

  it('shows an invoice line before VAT and stores it with VAT', () => {
    const { rules } = setUp(invoiceLines, { currency: 'SAR', supply_date: '2026-06-30T00:00:00Z' });
    const line = { description: 'Repair', quantity: 2, unit_price: 100, discount: 20, vat_category: 'standard' };
    const worked = { ...line, ...rules.workOut(line) };
    expect(worked).toMatchObject({ vat_amount: 27, line_total: 207 });
    expect(rules.columns?.['line_total']?.value?.(worked)).toBe(180);
    expect(amounts(rules.totals([worked]))).toEqual({ net_total: 180, vat_total: 27, grand_total: 207 });
  });

  it('asks for the VAT of the day an invoice is for, once a day', () => {
    const { rules, document, get } = setUp(invoiceLines, { currency: 'SAR', issued_date: '2026-06-30T00:00:00Z' });
    const days = () => get.mock.calls.filter(([path]) => path.endsWith('/vat-rates')).map(([, query]) => (query as { day?: string } | undefined)?.day);
    expect(days()).toEqual(['2026-06-30']);
    document.set({ currency: 'SAR', issued_date: '2026-06-30T00:00:00Z', supply_date: '2026-05-01T00:00:00Z' });
    rules.workOut({ quantity: 1, unit_price: 1 });
    TestBed.tick();
    document.set({ currency: 'SAR', issued_date: '2026-06-30T00:00:00Z' });
    TestBed.tick();
    expect(days()).toEqual(['2026-06-30', '2026-05-01']);
  });

  it('says VAT as a percent, and by name where a percent does not say it', () => {
    const { rules } = setUp(quoteLines);
    const vat = rules.columns!['vat_category']!;
    expect(vat.text?.({ vat_category: 'standard', vat_rate: 5 })).toBe('5%');
    expect(vat.text?.({ vat_category: 'exempt', vat_rate: 0 })).toBe('xrmLines.vatKinds.exempt');
    expect(vat.text?.({})).toBe('');
    expect(vat.choices?.({}).map(choice => choice.label)).toEqual(['15%', '0% xrmLines.vatKinds.zero_rated', 'xrmLines.vatKinds.exempt']);
    // One that has no rate here is still offered where a line has it.
    expect(vat.choices?.({ vat_category: 'reduced' }).map(choice => choice.value)).toContain('reduced');
  });

  it('asks what a product costs this customer, in the currency and for the quantity', () => {
    const { rules, get } = setUp(quoteLines, { currency: 'SAR', account_ref: 'a1' });
    const heard = vi.fn();
    rules.known!.ask({ product_ref: 'p1', quantity: 8 }).subscribe(heard);
    expect(get).toHaveBeenLastCalledWith('/api/v1/sales/products/p1/price', { account: 'a1', currency: 'SAR', quantity: '8' });
    expect(heard).toHaveBeenCalledWith({ values: { unit_price: 2900, vat_category: 'standard' } });
  });

  it('says when no price list has the product', () => {
    const { rules } = setUp(orderLines, { currency: 'SAR' }, { price: { unit_price: null, vat_category: 'exempt', vat_rate: '0' } });
    const heard = vi.fn();
    rules.known!.ask({ product_ref: 'p1' }).subscribe(heard);
    expect(heard).toHaveBeenCalledWith({ values: { vat_category: 'exempt' }, missing: { unit_price: 'no_price' } });
  });

  it('learns the rate of a shop without rates of its country from its prices', () => {
    const { rules } = setUp(orderLines, { currency: 'SAR' }, { rates: throwError(() => ({ status: 503 })) });
    expect(rules.workOut({ quantity: 1, unit_price: 100 })).toMatchObject({ vat_rate: null, tax_amount: 0 });
    rules.known!.ask({ product_ref: 'p1' }).subscribe();
    expect(rules.workOut({ quantity: 1, unit_price: 100 })).toMatchObject({ vat_rate: '15', tax_amount: 15 });
  });

  it('closes the lines of what is no draft, and says why', () => {
    const { rules, document } = setUp(orderLines);
    expect(rules.closed()).toBeNull();
    document.set({ status: 'confirmed' });
    expect(rules.closed()).toBe('xrmLines.orderClosed');
    document.set({ status: 'draft', source: 'shopify' });
    expect(rules.closed()).toBe('xrmLines.orderFromShop');
    const quote = TestBed.runInInjectionContext(() => quoteLines(signal({ status: 'sent' })));
    const invoice = TestBed.runInInjectionContext(() => invoiceLines(signal({ status: 'issued' })));
    expect([quote.closed(), invoice.closed()]).toEqual(['xrmLines.quoteClosed', 'xrmLines.invoiceClosed']);
  });
});
