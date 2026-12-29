import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { AccessService } from '@attome/xrm/core/access/data';
import { FeatureFlagsService } from '@attome/xrm/core/admin/data';
import { EntityService, RECORD_PAGE } from '@attome/xrm/core/entity/data';
import { type RecordChange, RecordChangeNotifier } from '@attome/xrm/core/entity/fields';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { type Observable, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testChoice, testField, testLink } from '../../testing/list';
import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { testRecordPage } from '../../testing/record-page';
import { type SalesLine, SalesApiService, type SalesLinesBody } from '../sales-api.service';
import { DealLinesComponent } from './deal-lines.component';

const FIELDS = [
  { ...testLink('product_ref', 'product'), is_required: true }, testField('quantity', 'number'), testField('sales_price', 'currency'), testField('discount_percent', 'number'),
  testField('discount_amount', 'currency'), testChoice('recurrence', ['monthly', 'yearly']), testField('term_months', 'number'), testField('unit_cost', 'currency'),
  testField('line_total', 'currency'),
];
const LISTS = [
  { id: 'pl1', data: { name: 'Standard', currency: 'SAR' } }, { id: 'pl2', data: { name: 'Partners', currency: 'SAR', valid_from: '2020-01-01T00:00:00Z' } },
  { id: 'pl3', data: { name: 'Dollars', currency: 'USD' } }, { id: 'pl4', data: { name: 'Closed', currency: 'SAR', is_active_list: false } },
  { id: 'pl5', data: { name: 'Last year', currency: 'SAR', valid_to: '2020-12-31T00:00:00Z' } },
];

function line(id: string, part: Partial<SalesLine> = {}): SalesLine {
  return {
    id, product_ref: `p-${id}`, name: id, quantity: '2.000000', list_price: '100.000000', sales_price: null, discount_percent: null, discount_amount: null,
    line_total: '200.000000', line_kind: 'one_time', recurrence: null, term_months: null, ...part,
  };
}

describe('what is sold in a deal (D6-T10)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] }); });
  afterEach(() => { vi.useRealTimers(); });

  async function open(given: { lines?: SalesLine[]; deal?: object; lists?: object[]; features?: string[]; save?: Observable<unknown> } = {}) {
    const server = { lines: given.lines ?? [line('a')] };
    const sales = {
      lines: vi.fn(() => of(server.lines)),
      products: vi.fn((_list: string, which: { q?: string; product?: string }) => of([{ product_id: which.product ?? 'p-new', name: 'Plan', name_ar: null, sku: 'PL-1', list_price: '40.000000' }])),
      saveLines: vi.fn((_deal: string, _version: number, _body: SalesLinesBody) => given.save ?? of({})),
      takeQuoteLines: vi.fn(() => of({})),
    };
    const page = testRecordPage({ currency: 'SAR', price_list_ref: 'pl1', ...given.deal });
    const confirm = vi.fn(() => Promise.resolve(true));
    TestBed.configureTestingModule({ providers: [
      ...pageProviders({}),
      { provide: SalesApiService, useValue: sales },
      { provide: RECORD_PAGE, useValue: () => page },
      { provide: DialogService, useValue: { confirm } },
      { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: () => true } },
      { provide: FeatureFlagsService, useValue: { isOn: (key: string) => !!given.features?.includes(key), ensureLoaded: () => undefined } },
      { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: [], fields: FIELDS }), list: () => of({ data: given.lists ?? LISTS }) } },
    ] });
    const changed: RecordChange[] = [];
    TestBed.inject(RecordChangeNotifier).changes.subscribe(change => changed.push(change));
    const at = await openInTest(DealLinesComponent, { entityName: 'opportunity', recordId: 'd1' });
    const row = (n: number) => `[data-key="${at.page.querySelectorAll('tr[data-key]')[n - 1]?.getAttribute('data-key')}"]`;
    const box = (n: number, field: string) => `${row(n)} [data-field="${field}"] input`;
    const pause = async () => { vi.advanceTimersByTime(300); await at.settle(); };
    const change = async () => { page.edit(); await at.settle(); };
    const save = async () => { page.part().save('d1').subscribe({ error: () => undefined }); page.stop(); await at.settle(); };
    const columns = () => [...at.page.querySelectorAll('tr[data-key]:first-child [data-field]')].map(cell => cell.getAttribute('data-field'));
    const total = (field: string) => at.text(`[data-total="${field}"]`);
    return { ...at, given: page, server, sales, confirm, changed, row, box, pause, change, save, columns, total };
  }

  it('shows them to be read, with the price list and the discount on all of them', async () => {
    const page = await open({ deal: { deal_discount_percent: 10, one_time_total: 180 } });
    expect(page.text('[data-testid="deal-terms"]')).toBe('xrm.sales.lines.from name of pl1 · xrm.sales.lines.off 10%');
    expect(page.columns()).toEqual(['product_ref', 'quantity', 'sales_price', 'discount_percent', 'line_total']);
    expect(page.total('one_time_total')).toContain('180.00');
    expect([page.has('#deal-price-list'), page.has('[data-testid="deal-lines-take"]')]).toEqual([false, false]);
  });

  it('finds products on the price list, takes their price, and stores all lines with the deal', async () => {
    const page = await open({ lines: [line('a', { sales_price: '90.000000', line_total: '180.000000' })] });
    await page.press('[data-testid="deal-lines-add"]');
    await page.type(page.box(2, 'product_ref'), 'pla');
    await page.pause();
    expect(page.sales.products).toHaveBeenLastCalledWith('pl1', { q: 'pla' });
    expect([...document.querySelectorAll('[role="option"]')].map(option => option.textContent?.trim())).toEqual([expect.stringContaining('PL-1')]);
    page.part(RecordPickerComponent, `${page.row(2)} [data-field="product_ref"]`).value.set('p-new');
    await page.settle();
    await page.pause();
    expect(page.sales.products).toHaveBeenLastCalledWith('pl1', { product: 'p-new' });
    await page.type(page.box(2, 'discount_percent'), '25');
    await page.type('#deal-discount', '50');
    // 2 x 90 and 40 less a quarter, all of it at half.
    expect([1, 2].map(n => page.text(`${page.row(n)} [data-field="line_total"]`))).toEqual(['90.00', '15.00']);
    expect(page.total('one_time_total')).toContain('105.00');
    page.server.lines = [line('a', { sales_price: '90.000000', line_total: '90.000000' }), line('b', { list_price: '40.000000', discount_percent: '25', line_total: '15.000000' })];
    await page.save();
    // A price nobody set is the price list's, now and later.
    expect(page.sales.saveLines.mock.calls).toEqual([['d1', 1, {
      lines: [
        { id: 'a', product_ref: 'p-a', quantity: '2', sales_price: '90', line_kind: 'one_time' },
        { product_ref: 'p-new', quantity: '1', discount_percent: '25', line_kind: 'one_time' },
      ],
      price_list_ref: 'pl1', deal_discount_percent: '50',
    }]]);
    expect(page.given.part().changed()).toBe(false);
    expect(page.text('[data-testid="deal-terms"]')).toContain('xrm.sales.lines.off 50%');
    // The page reads the deal again: its amount follows the lines.
    expect(page.changed).toMatchObject([{ entityName: 'opportunity', recordId: 'd1' }]);
    expect(page.changed[0].fields).toContain('amount');
  });

  it('offers the price lists that count today, and takes the only one by itself', async () => {
    const page = await open({ lines: [], deal: { price_list_ref: null } });
    await page.press('[data-testid="deal-lines-add"]');
    // One has to be chosen first.
    expect(document.activeElement?.id).toBe('deal-price-list');
    page.find('#deal-price-list').click();
    await page.settle();
    expect([...document.querySelectorAll('[role="option"]')].map(option => option.getAttribute('data-value'))).toEqual(['pl1', 'pl2']);
    TestBed.resetTestingModule();
    const other = await open({ lines: [], deal: { price_list_ref: null }, lists: LISTS.filter(({ id }) => id !== 'pl2') });
    await other.press('[data-testid="deal-lines-add"]');
    expect(document.activeElement?.closest('tr')).toBe(other.find(other.row(1)));
    // Nobody changed anything yet.
    expect(other.given.part().changed()).toBe(false);
    other.part(RecordPickerComponent, `${other.row(1)} [data-field="product_ref"]`).value.set('p-new');
    await other.settle();
    await other.pause();
    await other.save();
    expect(other.sales.saveLines.mock.calls[0][2]).toMatchObject({ lines: [{ product_ref: 'p-new' }], price_list_ref: 'pl1' });
  });

  it('is not stored with a discount that is no number', async () => {
    const page = await open({ lines: [line('a')] });
    await page.change();
    await page.type('#deal-discount', '5x');
    expect(page.given.part().fits()).toBe(false);
    await page.settle();
    expect(document.activeElement?.id).toBe('deal-discount');
    expect(page.text('.terms [role="alert"]')).toBe('xrmLines.noNumber');
    await page.type('#deal-discount', '5');
    expect([page.given.part().fits(), page.has('.terms [role="alert"]')]).toEqual([true, false]);
  });

  it('says when there is no price list in the currency of the deal', async () => {
    const page = await open({ lines: [], deal: { price_list_ref: null, currency: 'KWD' } });
    await page.change();
    expect(page.text('[data-testid="deal-price-list-hint"]')).toBe('xrm.sales.lines.noList KWD');
  });

  it('puts the discount on all lines back', async () => {
    const page = await open({ deal: { deal_discount_percent: 10 } });
    await page.change();
    await page.type('#deal-discount', '400');
    expect(page.text(`${page.row(1)} [data-field="line_total"]`)).toBe('0.00');
    page.given.part().undo();
    page.given.stop();
    await page.settle();
    expect(page.given.part().changed()).toBe(false);
    expect(page.text('[data-testid="deal-terms"]')).toContain('xrm.sales.lines.off 10%');
  });

  it('tells what is paid again and again from what is paid once', async () => {
    const page = await open({ features: ['sales.recurring_lines'], lines: [line('a'), line('b', { line_kind: 'recurring', recurrence: 'monthly', term_months: '24.000000', line_total: '200.000000' })] });
    expect(page.columns()).toContain('recurrence');
    await page.change();
    // How long is asked only of what is paid again.
    expect([page.has(page.box(1, 'term_months')), page.has(page.box(2, 'term_months'))]).toEqual([false, true]);
    await page.type(page.box(1, 'quantity'), '1');
    expect([page.total('one_time_total'), page.total('recurring_annual'), page.total('total_contract_value')].map(text => text.replace(/[^\d.,]/g, '')))
      .toEqual(['100.00', '2,400.00', '4,900.00']);
    const paid = page.find<HTMLSelectElement>(`${page.row(1)} [data-field="recurrence"] select`);
    expect([...paid.options].map(option => option.value)).toEqual(['once', 'monthly', 'yearly']);
    paid.value = 'yearly';
    paid.dispatchEvent(new Event('change'));
    await page.settle();
    await page.save();
    expect(page.sales.saveLines.mock.calls[0][2].lines).toMatchObject([
      { id: 'a', line_kind: 'recurring', recurrence: 'yearly', term_months: undefined }, { id: 'b', line_kind: 'recurring', recurrence: 'monthly', term_months: 24 },
    ]);
  });

  it('says at the line which product is not on the price list', async () => {
    const refusal = apiErrorOf(422, { error: 'validation_error', message: 'x', details: [{ field: 'lines[1].product_ref', code: 'product_not_on_price_list', message: 'Not on it.' }] }, null);
    const page = await open({ lines: [line('a'), line('b')], save: throwError(() => refusal) });
    await page.change();
    await page.type(page.box(1, 'quantity'), '7');
    page.given.part().save('d1').subscribe({ error: () => undefined });
    await page.settle();
    expect(page.find(page.box(2, 'product_ref')).getAttribute('aria-invalid')).toBe('true');
    expect(page.text('.line-notes [role="alert"]')).toContain('Not on it.');
    expect(page.given.part().changed()).toBe(true);
  });

  it('takes the lines of its quote after asking', async () => {
    const page = await open({ features: ['sales.quote_sync'], deal: { primary_quote_ref: 'q9' } });
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-testid="deal-lines-take"]');
    expect(page.sales.takeQuoteLines).not.toHaveBeenCalled();
    await page.press('[data-testid="deal-lines-take"]');
    expect(page.sales.takeQuoteLines).toHaveBeenCalledWith('d1');
    expect(page.changed).toHaveLength(1);
    // Not in the middle of typing: it replaces everything.
    await page.change();
    expect(page.has('[data-testid="deal-lines-take"]')).toBe(false);
  });
});
