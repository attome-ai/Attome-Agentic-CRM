import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { SignPageComponent, SignerView, codeComplete, standing } from './sign-page.component';

const view = (over: Partial<SignerView> = {}): SignerView => ({
  envelope_title: 'Non-disclosure agreement', envelope_status: 'sent', signer_name: 'Huda', signer_status: 'notified',
  may_sign: true, documents: [{ document_id: 'd1', name: 'NDA.pdf', sha256: 'ab'.repeat(32), download_url: 'https://files.example/nda' }], ...over,
});
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('the signer\'s words (K4-T1)', () => {
  it('needs six digits, in any digits people write', () => {
    expect(codeComplete('123456')).toBe(true);
    expect(codeComplete('١٢٣ ٤٥٦')).toBe(true);
    expect(codeComplete('12 34')).toBe(false);
  });

  it('says where the document stands', () => {
    const stands = (over: Partial<SignerView>) => standing(view({ may_sign: false, ...over })).key;
    expect(stands({ signer_status: 'waiting' })).toBe('notYourTurn');
    expect(stands({ signer_status: 'signed' })).toBe('signed');
    expect(stands({ signer_status: 'signed', envelope_status: 'completed' })).toBe('allSigned');
    expect(stands({ signer_status: 'declined', envelope_status: 'declined' })).toBe('declinedByYou');
    expect(stands({ envelope_status: 'declined' })).toBe('declined');
    expect(stands({ envelope_status: 'voided' })).toBe('withdrawn');
  });
});

describe('SignPageComponent (K4-T1)', () => {
  afterEach(() => vi.useRealTimers());

  async function open(views: unknown[], ...answers: unknown[]) {
    const get = vi.fn((_path: string): unknown => (views.length > 1 ? views.shift() : views[0]));
    const post = vi.fn((_path: string, _body: Record<string, unknown>): unknown => answers.shift() ?? of({ result: 'code_sent', envelope_status: 'sent' }));
    TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(SignPageComponent);
    fixture.componentRef.setInput('token', 'tok.sig');
    await fixture.whenStable();
    const at = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return {
      get, post, at,
      press: async (id: string) => {
        at(id)?.click();
        await fixture.whenStable();
        await fixture.whenStable();
      },
      write: async (id: string, value: string) => {
        const field = at(id) as HTMLInputElement;
        field.value = value;
        field.dispatchEvent(new Event('input'));
        await fixture.whenStable();
      },
    };
  }

  // regression: a signer saw a document's name and fingerprint, but could not read it.
  it('opens the documents, sends a code, then signs with it and the typed name', async () => {
    const page = await open([of(view()), of(view({ signer_status: 'signed', envelope_status: 'completed', may_sign: false }))]);
    expect(page.get).toHaveBeenCalledWith('/api/v1/esign/sign/tok.sig');
    expect(page.at('es-document')?.getAttribute('href')).toBe('https://files.example/nda');
    expect(page.at('es-name')).toBeNull();

    await page.press('es-code');
    expect(page.post).toHaveBeenLastCalledWith('/api/v1/esign/sign/tok.sig', { action: 'code' });
    await page.write('es-name', ' Huda Saleh ');
    await page.write('es-code-input', '١٢٣ ٤٥٦');
    await page.press('es-sign');
    expect(page.post).toHaveBeenLastCalledWith('/api/v1/esign/sign/tok.sig', { action: 'sign', code: '123456', typed_name: 'Huda Saleh' });
    expect(page.at('es-status')?.textContent).toContain('esignSign.allSigned');
    expect(page.at('es-sign')).toBeNull();
    expect(page.at('es-document')).not.toBeNull();
  });

  it('refuses with a reason', async () => {
    const page = await open([of(view()), of(view({ signer_status: 'declined', envelope_status: 'declined', may_sign: false }))]);
    await page.press('es-code');
    await page.press('es-refuse');
    expect(page.at('es-name')).toBeNull();
    await page.write('es-reason', 'The price is wrong');
    await page.write('es-code-input', '123456');
    await page.press('es-decline');
    expect(page.post).toHaveBeenLastCalledWith('/api/v1/esign/sign/tok.sig', { action: 'decline', code: '123456', reason: 'The price is wrong' });
    expect(page.at('es-status')?.textContent).toContain('esignSign.declinedByYou');
  });

  it('says what a refused code means', async () => {
    const page = await open([of(view())], refused(409, 'conflict'), refused(422, 'validation'));
    // One was sent less than a minute ago: it can still be used.
    await page.press('es-code');
    expect(page.at('es-error')?.textContent).toContain('esignSign.wait');
    await page.write('es-name', 'Huda');
    await page.write('es-code-input', '000000');
    await page.press('es-sign');
    expect(page.at('es-error')?.textContent).toContain('esignSign.wrongCode');
    expect((page.at('es-name') as HTMLInputElement).value).toBe('Huda');
  });

  it('gets new links to the documents once the old ones are over', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-01T08:00:00Z') });
    const page = await open([of(view())]);
    vi.setSystemTime(Date.parse('2026-11-01T08:20:00Z'));
    await page.press('es-document');
    expect(page.get).toHaveBeenCalledTimes(2);
    expect(page.at('es-error')?.textContent).toContain('esignSign.openAgain');
  });

  it('waits its turn, and says when the link is over', async () => {
    const early = await open([of(view({ may_sign: false, signer_status: 'waiting' }))]);
    expect(early.at('es-status')?.textContent).toContain('esignSign.notYourTurn');
    expect(early.at('es-code')).toBeNull();
    TestBed.resetTestingModule();
    expect((await open([refused(404, 'not_found')])).at('es-invalid')).not.toBeNull();
  });
});
