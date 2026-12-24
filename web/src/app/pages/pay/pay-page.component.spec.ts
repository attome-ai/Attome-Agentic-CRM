import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ATTOME_CONFIG, LangService, SdkService, UserPreferencesService, apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PayPageComponent, PayView } from './pay-page.component';

const VIEW: PayView = {
  status: 'open', amount: '115.00', currency: 'SAR', invoice_number: 'INV-2026-000042', seller_name: 'Acme Trading', locale: 'en',
  expires_at: '2026-10-21T10:00:00Z',
};
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('PayPageComponent (F5-T15)', () => {
  afterEach(() => vi.useRealTimers());

  async function open(answers: unknown[] = [of(VIEW)], returned = false) {
    const get = vi.fn((_path: string): unknown => (answers.length > 1 ? answers.shift() : answers[0]));
    const post = vi.fn((_path: string, _options: unknown): unknown => of({ payment_id: 'p1', redirect_url: null, widget: null }));
    TestBed.configureTestingModule({ providers: [
      { provide: ATTOME_CONFIG, useValue: { apiUrl: '' } },
      { provide: SdkService, useValue: { get, post } },
      { provide: UserPreferencesService, useValue: { timezone: () => 'UTC', calendar: () => null, digits: () => null } },
      { provide: LangService, useValue: {
        translate: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${Object.values(params).join(' ')}` : key),
        current: signal('en'), isRtl: () => false, intlLocale: () => 'en-GB', errorText: () => 'words for the error',
      } },
    ] });
    const fixture = TestBed.createComponent(PayPageComponent);
    fixture.componentRef.setInput('token', 'pub.secret');
    fixture.componentRef.setInput('returned', returned);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const at = (id: string) => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    return {
      fixture, get, post, at,
      text: (id: string) => at(id)?.textContent.replace(/\u00a0/g, ' ').trim() ?? '',
      press: (id: string) => {
        at(id)?.click();
        fixture.detectChanges();
      },
      wait: (times: number) => {
        for (let i = 0; i < times; i++) {
          vi.advanceTimersByTime(3000);
          fixture.detectChanges();
        }
      },
    };
  }

  it('shows what is to be paid, and starts the checkout', async () => {
    const page = await open();
    expect(page.get).toHaveBeenCalledWith('/api/v1/pay/pub.secret');
    expect(page.text('pay-amount')).toBe('SAR 115.00');
    expect(page.fixture.nativeElement.textContent).toContain('pay.invoiceTitle INV-2026-000042');
    expect(page.fixture.nativeElement.textContent).toContain('Acme Trading');
    page.press('pay-button');
    expect(page.post).toHaveBeenCalledWith('/api/v1/pay/pub.secret/checkout', { body: {} });
    // The gateway gave nothing to go on with.
    expect(page.at('pay-failed')).not.toBeNull();
    expect(page.at('pay-button')?.disabled).toBe(false);
  });

  // regression: whoever came back from paying read that the link no longer works.
  it('waits for the payment on the way back, and says when it is there', async () => {
    vi.useFakeTimers();
    const page = await open([of(VIEW), of(VIEW), of({ ...VIEW, status: 'paid' })], true);
    expect(page.at('pay-waiting')).not.toBeNull();
    expect(page.at('pay-button')).toBeNull();
    page.wait(2);
    expect(page.at('pay-paid')?.textContent.replace(/\u00a0/g, ' ')).toContain('pay.paidInvoice SAR 115.00 INV-2026-000042');
    page.wait(5);
    expect(page.get).toHaveBeenCalledTimes(3);
  });

  it('warns against paying twice when nothing is heard', async () => {
    vi.useFakeTimers();
    const page = await open([of(VIEW)], true);
    page.wait(25);
    expect(page.get).toHaveBeenCalledTimes(20);
    expect(page.at('pay-unheard')).not.toBeNull();
    expect(page.at('pay-button')).toBeNull();
    page.press('pay-check');
    expect(page.get).toHaveBeenCalledTimes(21);
    page.press('pay-again');
    expect(page.at('pay-button')).not.toBeNull();
  });

  it('tells a link that is over from a server that does not answer', async () => {
    expect((await open([refused(404, 'not_found')])).at('pay-missing')).not.toBeNull();
    TestBed.resetTestingModule();
    const page = await open([refused(503, 'unavailable'), of(VIEW)]);
    expect(page.fixture.nativeElement.textContent).toContain('words for the error');
    page.press('try-again');
    expect(page.at('pay-button')).not.toBeNull();
  });
});
