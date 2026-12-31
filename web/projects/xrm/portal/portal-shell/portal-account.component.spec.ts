import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { PORTAL_SITE_ROUTES, wayBack } from './public-api';

const refused = (status: number, error: string, message = error) => throwError(() => apiErrorOf(status, { error, message }, null));

async function open(url: string, answers: Partial<Record<string, (body: Record<string, string>) => unknown>> = {}) {
  const post = vi.fn((path: string, body: Record<string, string>): unknown => answers[path.replace('/acme/api/v1/', '')]?.(body) ?? of({}));
  const get = vi.fn((path: string): unknown => of(path.endsWith('/providers') ? { items: [], total: 0, page: 1, page_size: 1 } : null));
  TestBed.configureTestingModule({
    providers: [...pageProviders({ get, post }), provideRouter([{ path: 'p', children: PORTAL_SITE_ROUTES }], withComponentInputBinding())],
  });
  const harness = await RouterTestingHarness.create(url);
  const root = harness.fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  await settle();
  return {
    post, root, settle, router: TestBed.inject(Router),
    write: (id: string, value: string) => {
      const input = root.querySelector<HTMLInputElement>(`#${id}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      harness.detectChanges();
    },
    press: async (mark: string) => {
      root.querySelector<HTMLElement>(`[data-${mark}]`)!.click();
      await settle();
    },
    heading: () => root.querySelector('h1')?.textContent,
    alert: () => root.querySelector('[role="alert"]')?.textContent?.trim(),
  };
}

describe('signing in to a portal (G12-T1)', () => {
  it('says that the name or the password is wrong, and nothing more', async () => {
    const page = await open('/p/acme/login', { 'auth/login': () => refused(401, 'unauthorized') });
    page.write('pl-login', ' sara ');
    page.write('pl-password', 'not it');
    await page.press('sign-in');
    expect(page.post).toHaveBeenCalledWith('/acme/api/v1/auth/login', { login: 'sara', password: 'not it', code: undefined });
    expect(page.alert()).toBe('portalSite.badLogin');
    expect(page.root.querySelector('[data-forgot]')?.getAttribute('href')).toBe('/p/acme/forgot-password');
  });

  it('asks for the code of an account with a second step, takes it in Arabic digits, and leads back to the page it was for', async () => {
    const page = await open('/p/acme/login?returnUrl=%2Fp%2Facme%2Fportal-cases', {
      'auth/login': ({ code }) => (!code ? refused(401, 'mfa_required') : code === '123456' ? of({}) : refused(401, 'unauthorized')),
    });
    const go = vi.spyOn(page.router, 'navigateByUrl').mockResolvedValue(true);
    page.write('pl-login', 'sara');
    page.write('pl-password', 'right');
    await page.press('sign-in');
    expect(page.alert()).toBeUndefined();
    page.write('pl-code', '000000');
    await page.press('sign-in');
    expect(page.alert()).toBe('portalSite.badCode');
    page.write('pl-code', '١٢٣٤٥٦');
    await page.press('sign-in');
    expect(go).toHaveBeenCalledWith('/p/acme/portal-cases');
  });

  it('leads an account without a second step to setting one up, and shows its recovery codes once', async () => {
    const page = await open('/p/acme/two-step', {
      'auth/mfa/enroll': () => of({ secret: 'ABCD', otpauth_uri: 'otpauth://totp/Acme:sara?secret=ABCD' }),
      'auth/mfa/confirm': ({ code }) => (code === '111111' ? of({ recovery_codes: ['one-two', 'three-four'] }) : refused(422, 'validation_failed')),
    });
    expect(page.root.textContent).toContain('ABCD');
    page.write('pt-code', '999999');
    await page.press('confirm');
    expect(page.alert()).toBe('portalSite.badCode');
    page.write('pt-code', '111111');
    await page.press('confirm');
    expect(page.heading()).toBe('portalSite.codesTitle');
    expect(page.root.textContent).toContain('one-two');
    const go = vi.spyOn(page.router, 'navigateByUrl').mockResolvedValue(true);
    await page.press('continue');
    expect(go).toHaveBeenCalledWith('/p/acme');
  });

  // negative: the address to go back to never leads out of the portal.
  it('goes back only to a page of the same portal', () => {
    const back = (returnUrl: string) => wayBack({ snapshot: { queryParamMap: convertToParamMap({ returnUrl }) } } as ActivatedRoute, 'acme');
    expect(['/p/acme/portal-case/t1', '/p/acme?x=1', '/p/acme'].map(back)).toEqual(['/p/acme/portal-case/t1', '/p/acme?x=1', '/p/acme']);
    expect(['/p/acme-2/home', '/xrm/admin', '//evil.example/p/acme/', 'https://evil.example', ''].map(back)).toEqual(Array(5).fill('/p/acme'));
  });
});

// regression: the links in a portal's emails opened pages that did not exist.
describe('a portal account from an emailed link', () => {
  it('sends a link for a new password', async () => {
    const page = await open('/p/acme/forgot-password');
    page.write('pw-email', 'sara@acme.test');
    await page.press('send-link');
    expect(page.post).toHaveBeenCalledWith('/acme/api/v1/auth/reset-request', { email: 'sara@acme.test' });
    expect(page.heading()).toBe('forgotPassword.sentTitle');
  });

  it('sets the new password a reset link allows, written twice and long enough', async () => {
    const page = await open('/p/acme/reset-password?token=t-1');
    page.write('pw-new', 'short');
    page.write('pw-again', 'short');
    await page.press('save-password');
    expect(page.alert()).toContain('resetPassword.minLength');
    page.write('pw-new', 'a longer password');
    page.write('pw-again', 'another password');
    await page.press('save-password');
    expect(page.alert()).toBe('resetPassword.mismatch');
    expect(page.post).not.toHaveBeenCalled();
    page.write('pw-again', 'a longer password');
    await page.press('save-password');
    expect(page.post).toHaveBeenCalledWith('/acme/api/v1/auth/reset-confirm', { token: 't-1', password: 'a longer password' });
    expect(page.heading()).toBe('resetPassword.doneTitle');
    expect(page.root.querySelector('[data-to-sign-in]')?.getAttribute('href')).toBe('/p/acme/login');
  });

  it('opens the account of an invitation, and tells a link that is over from a password that is refused', async () => {
    let words = 'the invitation link is invalid or has expired';
    const page = await open('/p/acme/accept-invitation?token=t-2', {
      'auth/invitation/accept': () => refused(422, 'validation_failed', words),
    });
    expect(page.heading()).toBe('portalSite.invited');
    page.write('pw-new', 'a longer password');
    page.write('pw-again', 'a longer password');
    await page.press('save-password');
    expect(page.alert()).toBe('portalSite.invitationOver');
    words = 'this password appears in lists of breached passwords; choose another';
    await page.press('save-password');
    expect(page.alert()).toBe('words for the error');
  });

  it('confirms the address a link was sent to, once', async () => {
    const page = await open('/p/acme/verify-signup?token=t-3');
    expect(page.post).toHaveBeenCalledWith('/acme/api/v1/auth/signup/verify', { token: 't-3' });
    expect(page.heading()).toBe('portalSite.accountReady');
    TestBed.resetTestingModule();
    const used = await open('/p/acme/verify-email?token=t-3', { 'auth/email/verify': () => refused(422, 'validation_failed') });
    expect(used.heading()).toBe('verifyEmail.failedTitle');
    TestBed.resetTestingModule();
    const empty = await open('/p/acme/verify-email');
    expect(empty.post).not.toHaveBeenCalled();
    expect(empty.heading()).toBe('verifyEmail.failedTitle');
  });
});
