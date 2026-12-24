import { TestBed } from '@angular/core/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { QuoteAcceptComponent, QuoteView } from './quote-accept.component';

const QUOTE: QuoteView = {
  quote_number: 'Q-1447-0012', name: 'Fleet maintenance', currency: 'SAR', valid_from: null,
  expires_on: '2026-11-30T00:00:00Z', payment_terms: '30 days', terms: 'Prices exclude delivery.',
  subtotal: '10000.00', discount_total: '500.00', vat_estimate: '1425.00', grand_total: '10925.00',
  status: 'sent', accepted_by_name: null, decided_at: null,
  lines: [{ product: 'Service plan', product_ar: 'خطة خدمة', quantity: '2', unit_price: '5000.00', discount_amount: null, tax_amount: null, line_total: '10000.00' }],
};
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('QuoteAcceptComponent (D9-T3)', () => {
  beforeEach(() => vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined));

  async function open(quotes: unknown[] = [of(QUOTE)], answer?: unknown, arabic = false) {
    const get = vi.fn((_path: string): unknown => (quotes.length > 1 ? quotes.shift() : quotes[0]));
    const post = vi.fn((_path: string, _body: unknown): unknown =>
      answer ?? of({ ...QUOTE, status: 'accepted', accepted_by_name: 'Fahad Al-Harbi', decided_at: '2026-11-02T10:00:00Z' }));
    TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
    if (arabic) (TestBed.inject(LangService) as unknown as { isRtl: () => boolean }).isRtl = () => true;
    const fixture = TestBed.createComponent(QuoteAcceptComponent);
    fixture.componentRef.setInput('token', 'tok.sig');
    await fixture.whenStable();
    const at = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return {
      get, post, at,
      text: (id: string) => at(id)?.textContent.replace(/\u00a0/g, ' ') ?? '',
      press: async (id: string) => {
        at(id)?.click();
        await fixture.whenStable();
        await fixture.whenStable();
      },
      sign: async (name: string) => {
        const field = at('qa-name') as HTMLInputElement;
        field.value = name;
        field.dispatchEvent(new Event('input'));
        await fixture.whenStable();
      },
    };
  }

  it('shows what is quoted, and accepts it with the customer\'s name', async () => {
    const page = await open();
    expect(page.get).toHaveBeenCalledWith('/api/v1/quote-acceptance/tok.sig');
    expect(page.text('qa-lines')).toContain('Service plan');
    expect(page.text('qa-sums')).toContain('\u2212SAR 500.00');
    expect(page.text('qa-total')).toBe('SAR 10,925.00');

    await page.press('qa-accept');
    expect(page.post).not.toHaveBeenCalled();
    await page.sign(' Fahad Al-Harbi ');
    await page.press('qa-accept');
    expect(page.post).toHaveBeenCalledWith('/api/v1/quote-acceptance/tok.sig', { decision: 'accept', name: 'Fahad Al-Harbi', note: null });
    expect(page.text('qa-decided')).toContain('quoteAccept.acceptedBy Fahad Al-Harbi 2 Nov 2026');
    expect(page.at('qa-form')).toBeNull();
  });

  it('names the products in Arabic where they have an Arabic name', async () => {
    expect((await open([of(QUOTE)], undefined, true)).text('qa-lines')).toContain('خطة خدمة');
  });

  // regression: whoever answered second was only told that it did not work.
  it('shows what was decided meanwhile', async () => {
    const page = await open([of(QUOTE), of({ ...QUOTE, status: 'rejected', accepted_by_name: 'Sara', decided_at: '2026-11-01T10:00:00Z' })], refused(409, 'conflict'));
    await page.sign('Fahad');
    await page.press('qa-accept');
    expect(page.text('qa-decided')).toContain('quoteAccept.rejectedBy Sara');
    expect(page.at('qa-form')).toBeNull();
  });

  it('keeps the answer when sending it fails, and says plainly that a link is over', async () => {
    const page = await open([of(QUOTE)], refused(500, 'internal'));
    await page.sign('Fahad');
    await page.press('qa-reject');
    expect(page.text('qa-error')).toContain('words for the error');
    expect((page.at('qa-name') as HTMLInputElement).value).toBe('Fahad');
    TestBed.resetTestingModule();
    expect((await open([refused(404, 'not_found')])).at('qa-missing')).not.toBeNull();
  });
});
