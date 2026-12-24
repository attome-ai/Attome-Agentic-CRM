import { apiErrorOf } from '@attome/base';
import { throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { AiCollectionsPanelComponent } from './ai-collections-panel.component';
import { type PaymentPromise, awaitsReview, stillOpen } from './ai-collections.service';

const PENDING: PaymentPromise = {
  id: 'p1', promised_amount: 1250.5, promised_date: '2027-03-04', source: 'agent', status: 'open', review_status: 'pending', note: 'سأدفع يوم الخميس', created_at: '2027-03-01T08:00:00Z', row_version: 3,
};
const CONFIRMED: PaymentPromise = { ...PENDING, id: 'p2', review_status: 'confirmed', row_version: 5 };
const REMINDER = { id: 'm1', reason: 'invoice_overdue', status: 'sent', window_start: '2027-02-20', updated_at: null };
const INVOICE = 'invoices/inv1/';

async function open(promises: PaymentPromise[] | null, reminders: unknown[] = [], options = {}) {
  const page = (items: unknown[]) => ({ items, total: items.length, page: 1, page_size: 100 });
  const stub = adminPage('/api/v1/ai/collections/', { ...(promises ? { [`${INVOICE}promises`]: page(promises) } : {}), [`${INVOICE}reminders`]: page(reminders) }, options);
  return { ...stub, ...await openInTest(AiCollectionsPanelComponent, { invoiceId: 'inv1', currency: 'SAR' }) };
}

describe('Promises to pay on an invoice', () => {
  it('knows which wait for a person and which are still open', () => {
    expect([PENDING, CONFIRMED].map(awaitsReview)).toEqual([true, false]);
    expect([CONFIRMED, { ...CONFIRMED, status: 'kept' }, { ...PENDING, review_status: 'rejected' }].map(stillOpen)).toEqual([true, false, false]);
  });

  it('are shown in the invoice’s currency, with the customer’s own words', async () => {
    const page = await open([PENDING], [REMINDER]);
    expect(page.text('[data-promise="p1"]')).toMatch(/SAR\s?1,250\.50.*4 Mar 2027/);
    expect(page.text('[data-promise="p1"] q')).toBe('سأدفع يوم الخميس');
    expect(page.text('[data-reminder="m1"]')).toContain('aiCollections.reason.invoice_overdue');
  });

  it('are confirmed in the version the reader saw, and marked only after that', async () => {
    const page = await open([PENDING, CONFIRMED]);
    expect(page.has('[data-promise="p1"] [data-kept]')).toBe(false);
    expect(page.has('[data-promise="p2"] [data-confirm]')).toBe(false);
    await page.press('[data-promise="p1"] [data-confirm]');
    await page.press('[data-promise="p2"] [data-broken]');
    expect(page.sent).toEqual([['post', 'promises/p1/confirm', {}, { ifMatch: 3 }], ['post', 'promises/p2/status', { status: 'broken' }, { ifMatch: 5 }]]);
  });

  it('says so when somebody else was first', async () => {
    const page = await open([PENDING], [], { refuse: 'promises/p1' });
    await page.press('[data-reject]');
    expect(page.has('[data-failed]')).toBe(true);
  });

  it('take no room while there are none', async () => {
    const page = await open([]);
    expect(page.page.textContent?.trim()).toBe('');
  });

  it('take none either where there are no such reminders at all', async () => {
    const page = await open(null);
    expect(page.has('[data-failed-read]')).toBe(false);
  });

  it('say so when they could not be read', async () => {
    const stub = adminPage('/api/v1/ai/collections/', { [`${INVOICE}reminders`]: { items: [] } });
    stub.api.get.mockImplementation((path: string) => (path.includes('promises') ? throwError(() => apiErrorOf(503, { error: 'unavailable', message: 'x' }, null)) : throwError(() => apiErrorOf(404, null, null))));
    const page = await openInTest(AiCollectionsPanelComponent, { invoiceId: 'inv1' });
    expect(page.text('[data-failed-read]')).toBe('words for the error');
  });
});
