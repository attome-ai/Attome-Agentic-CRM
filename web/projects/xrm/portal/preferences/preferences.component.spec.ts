import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { Preferences, PreferencesComponent, toggledPreferences } from './preferences.component';

const held = (email: boolean | null, sms: boolean | null = null): Preferences => ({
  purposes: [{ key: 'newsletter', description: 'Monthly newsletter', channels: [{ channel: 'email', granted: email }, { channel: 'sms', granted: sms }] }],
});
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));

describe('PreferencesComponent (E26-T2)', () => {
  async function open(token: string | undefined, answers: { get?: () => unknown; post?: () => unknown } = {}) {
    const get = vi.fn((_path: string, _query?: unknown): unknown => answers.get?.() ?? of(held(true)));
    const post = vi.fn((_path: string, _body: unknown): unknown => answers.post?.() ?? of(held(false)));
    TestBed.configureTestingModule({ providers: pageProviders({ get, post }) });
    const fixture = TestBed.createComponent(PreferencesComponent);
    fixture.componentRef.setInput('token', token);
    await fixture.whenStable();
    const at = <T extends HTMLElement = HTMLElement>(id: string) => (fixture.nativeElement as HTMLElement).querySelector<T>(`[data-testid="${id}"]`);
    return { fixture, get, post, at, press: async (id: string) => {
      at(id)?.click();
      await fixture.whenStable();
    } };
  }

  it('sends only what changed', () => {
    expect(toggledPreferences(held(true), { 'newsletter|email': true, 'newsletter|sms': false })).toEqual([]);
    expect(toggledPreferences(held(true), { 'newsletter|email': false, 'newsletter|sms': true })).toEqual([
      { purpose_key: 'newsletter', channel: 'email', grant: false },
      { purpose_key: 'newsletter', channel: 'sms', grant: true },
    ]);
  });

  it('shows what the link\'s person receives, and saves a change', async () => {
    const page = await open('tok-1');
    expect(page.get).toHaveBeenCalledWith('/api/v1/consents/preferences', { token: 'tok-1' });
    expect(page.at('pref-purpose')?.textContent).toContain('Monthly newsletter');
    expect(page.at<HTMLInputElement>('pref-newsletter-email')?.checked).toBe(true);
    expect(page.at<HTMLButtonElement>('pref-save')?.disabled).toBe(true);

    await page.press('pref-newsletter-email');
    await page.press('pref-save');
    expect(page.post).toHaveBeenCalledWith('/api/v1/consents/preferences', {
      token: 'tok-1', changes: [{ purpose_key: 'newsletter', channel: 'email', grant: false }],
    });
    expect(page.at('pref-saved')).not.toBeNull();
    expect(page.at<HTMLInputElement>('pref-newsletter-email')?.checked).toBe(false);
  });

  it('stops everything at once', async () => {
    const page = await open('tok-1', { get: () => of(held(true, true)) });
    await page.press('pref-none');
    expect(page.post).toHaveBeenCalledWith('/api/v1/consents/preferences', { token: 'tok-1', changes: [
      { purpose_key: 'newsletter', channel: 'email', grant: false }, { purpose_key: 'newsletter', channel: 'sms', grant: false },
    ] });
    expect(page.at('pref-none')).toBeNull();
  });

  // regression: a failed save took the choices away, and a refused link was not told from a failure.
  it('keeps the choice when saving fails, and says so', async () => {
    const page = await open('tok-1', { post: () => refused(500, 'internal') });
    await page.press('pref-newsletter-email');
    await page.press('pref-save');
    expect(page.at('pref-failed')).not.toBeNull();
    expect(page.at<HTMLInputElement>('pref-newsletter-email')?.checked).toBe(false);
    expect(page.at<HTMLButtonElement>('pref-save')?.disabled).toBe(false);
  });

  it('shows a message, not data, for a missing or refused link', async () => {
    expect((await open(undefined)).at('pref-invalid')).not.toBeNull();
    TestBed.resetTestingModule();
    const page = await open('expired', { get: () => refused(404, 'not_found') });
    expect(page.at('pref-invalid')).not.toBeNull();
    expect(page.at('pref-purpose')).toBeNull();
  });
});
