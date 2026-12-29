import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { AccessService } from '@attome/xrm/core/access/data';
import { PlanSectionComponent } from '@attome/xrm/core/entity/plan-form';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testChoice, testField, testLink } from '../../../../testing/list';
import { openInTest } from '../../../../testing/page';
import { recordProviders } from '../../../../testing/record';
import { InvoiceFormComponent } from './invoice-form.component';

/** What an invoice has without the billing app. */
const SIMPLE: FieldSchema[] = [
  testField('invoice_number'), testField('status'), testField('issued_date', 'date'), testField('due_date', 'date'), testField('amount', 'number'),
  testLink('project_ref', 'project'), testField('source'),
];
/** What the billing app adds. */
const BILLED: FieldSchema[] = [
  ...SIMPLE, testChoice('kind', ['invoice', 'credit_note', 'pro_forma']), testLink('account_ref', 'account'), testField('supply_date', 'date'),
  testField('payment_terms_days', 'number'), testField('currency'), testField('grand_total', 'number'), testField('payment_status'), testField('open_total', 'number'),
  testLink('original_invoice_ref', 'invoice'), testField('reason'), testField('billing_address'), testField('document'), testField('idempotency_key'),
];

async function openInvoice(data: Record<string, unknown>, { fields = BILLED, id = 'r1' as string | null, rights = ['invoice_line.create', 'invoice_line.update'] } = {}) {
  const record = recordProviders({ entity: 'invoice', name: 'Invoice', fields, data: { invoice_number: 'INV-7', ...data } });
  TestBed.configureTestingModule({
    providers: [
      ...record.providers,
      { provide: AccessService, useValue: { ready: () => of(true), hasPrivilege: (right: string) => rights.includes(right) } },
    ],
  });
  const page = await openInTest(InvoiceFormComponent, { name: 'invoice', id });
  return {
    ...page,
    headings: () => [...page.page.querySelectorAll('.xf-section-title')].map(title => title.textContent?.trim()),
    /** The cards beside the lines. */
    beside: () => [...page.page.querySelectorAll('xrm-record-facts h2')].map(title => title.textContent?.trim()),
  };
}

describe('an invoice', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T09:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  it('is one amount, filled in by hand, without the billing app', async () => {
    const invoice = await openInvoice({ status: 'draft', amount: 100 }, { fields: SIMPLE });
    expect(invoice.headings()).toEqual(['xrmForm.tabs.details', 'xrmForm.moreDetails']);
    expect(invoice.has('xrm-plan-section')).toBe(false);
    expect(invoice.has('.page-lead')).toBe(false);
  });

  it('asks as a draft for the customer, the terms and the lines, and nothing that issuing sets', async () => {
    const invoice = await openInvoice({ status: 'draft' });
    expect(invoice.text('.page-lead')).toBe('invoiceForm.lead');
    await invoice.press('[data-testid="entity-edit"]');
    expect(invoice.headings()).toEqual(['invoiceForm.customerDates', 'xrmForm.tabs.lines', 'xrmForm.moreDetails']);
    const asked = invoice.page.textContent ?? '';
    for (const set of ['issued_date', 'due_date', 'payment_status', 'idempotency_key', 'amount']) expect(asked).not.toContain(set);
  });

  it('is kept as a draft by the button beside "Issue invoice"', async () => {
    const invoice = await openInvoice({}, { id: null });
    expect(invoice.text('[data-testid="entity-edit-submit"]')).toBe('invoiceForm.saveDraft');
  });

  it('says when it would have to be paid', async () => {
    const invoice = await openInvoice({ status: 'draft', payment_terms_days: 30 });
    await invoice.press('[data-testid="entity-edit"]');
    expect(invoice.page.textContent).toMatch(/invoiceForm\.dueOn .*27 Jan 2027/);
    await invoice.type('#payment_terms_days', '');
    expect(invoice.page.textContent).toContain('invoiceForm.dueAtOnce');
  });

  it('is read by its lines, with its dates and its payment beside them once it is issued', async () => {
    const invoice = await openInvoice({ status: 'issued', kind: 'invoice', issued_date: '2026-12-01', due_date: '2026-12-31', open_total: 50, payment_status: 'unpaid', billing_address: 'Olaya St' });
    expect(invoice.has('.page-lead')).toBe(false);
    expect(invoice.has('[data-testid="invoice-kind"]')).toBe(false);
    expect(invoice.headings()).toEqual(['xrmForm.tabs.lines']);
    // Its document is not there yet, so there is no card for it.
    expect(invoice.beside()).toEqual(['invoiceForm.customerDates', 'invoiceForm.payment', 'xrmForm.moreDetails']);
  });

  it('keeps its lines where they are when a change starts', async () => {
    const invoice = await openInvoice({ status: 'draft', currency: 'SAR' });
    const lines = invoice.find('xrm-plan-section');
    await invoice.press('[data-testid="entity-edit"]');
    expect(invoice.beside()).toEqual([]);
    expect(invoice.find('xrm-plan-section')).toBe(lines);
  });

  it('says what a note is, and what it corrects before anything else', async () => {
    const invoice = await openInvoice({ status: 'draft', kind: 'credit_note', original_invoice_ref: 'i1', reason: 'Wrong price' });
    expect(invoice.text('[data-testid="invoice-kind"]')).toBe('Credit note');
    expect(invoice.beside()[0]).toBe('invoiceForm.corrections');
  });

  it('lets only those type lines who may add and change them', async () => {
    const lists = async (rights: string[]) => {
      const invoice = await openInvoice({ status: 'draft' }, { rights });
      const [list] = invoice.part(PlanSectionComponent).lists();
      invoice.fixture.destroy();
      TestBed.resetTestingModule();
      return list;
    };
    expect(await lists(['invoice_line.create', 'invoice_line.update'])).toMatchObject({ entity: 'invoice_line', via: 'invoice_ref', editable: true });
    expect((await lists(['invoice_line.create'])).editable).toBe(false);
  });
});
