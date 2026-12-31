import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { securityPage } from '../../../testing/security';
import type { OidcPresetItem, OidcProviderItem } from '../security-admin.service';
import { OidcProviderFormComponent } from './provider.component';
import { applyPreset, bodyOf, draftOf, emptyDraft } from './provider-draft';
import { FAILURE_KINDS } from './provider-health.component';
import { OidcProvidersComponent } from './providers.component';

const provider = (over: Partial<OidcProviderItem> = {}): OidcProviderItem => ({
  id: 'p1', key: 'corp', display_name: 'Corp', display_name_ar: 'الشركة', issuer: 'https://login.corp.example', client_id: 'client', scopes: ['openid', 'email'], claim_map: { email: 'email' },
  link_mode: 'link_only', trusted_for_mfa: false, tenant_allowlist: [], enabled: true, read_only: false, secret_set: true, secret_fingerprint: 'ab12', row_version: 3, preset: null, default_role_ref: null,
  secret_updated_at: null, ...over,
} as unknown as OidcProviderItem);
const PRESET = {
  key: 'entra', display_name: 'Microsoft Entra ID', kind: 'oidc', issuer_template: 'https://login.microsoftonline.com/{tenant}/v2.0', scopes: ['openid', 'email', 'profile'],
  claim_map: { email: 'preferred_username' }, mfa_claim: 'amr', supports_forced_reauth: true,
} as unknown as OidcPresetItem;
const DOMAIN = { id: 'd1', provider_id: 'p1', domain: 'corp.example', sso_only: true, verified_at: null, last_error: 'no TXT record', verification_record_name: '_attome-verify.corp.example', verification_record_value: 'attome-verify=abc' };
const ANSWERS = {
  'oidc-providers': [provider(), provider({ id: null as unknown as string, key: 'file', display_name: 'From the file', read_only: true })], 'oidc-presets': [PRESET],
  'oidc-domains': [DOMAIN, { ...DOMAIN, id: 'd2', provider_id: 'p2', domain: 'other.example' }], 'oidc-providers/p1/group-mappings': [{ id: 'm1', claim_value: 'sales', role_id: 'r1', team_id: null }],
  'oidc-providers/p1/health': { failures: { discovery: 0, clock_skew: 3, something_new: 1 }, last_failure_at: '2026-12-20T08:00:00Z' },
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('what is sent about a sign-in provider', () => {
  it('starts from what is known about the provider and keeps what was typed', () => {
    const draft = applyPreset({ ...emptyDraft(), display_name: 'Our login' }, PRESET);
    expect(draft).toMatchObject({ preset: 'entra', key: 'entra', display_name: 'Our login', issuer: 'https://login.microsoftonline.com/{tenant}/v2.0', scopes: 'openid email profile' });
    expect(JSON.parse(draft.claim_map)).toEqual({ email: 'preferred_username' });
  });

  it('keeps the stored secret when none is typed, and never changes the key', () => {
    const edit = bodyOf(draftOf(provider()), false);
    expect('body' in edit && edit.body).toMatchObject({ scopes: ['openid', 'email'], claim_map: { email: 'email' } });
    expect('body' in edit && ['client_secret', 'key', 'preset'].some(name => name in edit.body)).toBe(false);
  });

  it('takes an Arabic name and a default role away that were emptied', () => {
    const edit = bodyOf({ ...draftOf(provider()), display_name_ar: ' ', default_role_ref: null }, false);
    expect('body' in edit && edit.body).toMatchObject({ display_name_ar: '', default_role_ref: null });
  });

  it('is refused while something is missing or wrong', () => {
    const filled = { ...emptyDraft(), key: 'x', display_name: 'X', issuer: 'https://x', client_id: 'c', client_secret: 's' };
    expect('body' in bodyOf(filled, true)).toBe(true);
    expect(bodyOf({ ...filled, client_secret: '' }, true)).toEqual({ invalid: 'oidcAdmin.required' });
    expect(bodyOf({ ...filled, claim_map: '[1]' }, true)).toEqual({ invalid: 'oidcAdmin.invalidClaimMap' });
    expect(bodyOf({ ...filled, issuer: 'https://login.example/{tenant}' }, true)).toEqual({ invalid: 'oidcAdmin.issuerTemplate' });
  });
});

describe('sign-in providers', () => {
  it('are listed, and one from the server’s own configuration opens nothing', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(OidcProvidersComponent);
    const rows = page.rows('sign-in-providers');
    expect(rows).toHaveLength(2);
    expect(rows.find(text => text.includes('From the file'))).toContain('oidcAdmin.fromFile');
    expect(page.page.querySelectorAll('[data-testid="sign-in-providers"] tbody a')).toHaveLength(1);
  });

  it('are added with the address they send people back to in view', async () => {
    const { sent } = securityPage({ ...ANSWERS, 'post oidc-providers': provider({ id: 'p9', key: 'entra' }) });
    const page = await openInTest(OidcProviderFormComponent, { id: 'new' });
    expect(page.has('[data-back]')).toBe(false);
    await page.type('[data-preset]', 'entra', 'change');
    expect(page.text('[data-back]')).toMatch(/\/api\/v1\/auth\/oidc\/entra\/callback$/);
    await page.type('[data-issuer]', 'https://login.microsoftonline.com/contoso/v2.0');
    await page.type('[data-client-id]', 'client');
    await page.type('[data-secret]', 'typed-here');
    await page.submit('xrm-provider-settings form');
    expect(sent[0].slice(0, 2)).toEqual(['post', 'oidc-providers']);
    expect(sent[0][2]).toMatchObject({ key: 'entra', preset: 'entra', display_name: 'Microsoft Entra ID', client_secret: 'typed-here', link_mode: 'link_only' });
    expect(page.navigate).toHaveBeenCalledWith(['/xrm/admin/security/oidc-providers', 'p9'], { replaceUrl: true });
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('are changed with the version they were read with', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(OidcProviderFormComponent, { id: 'p1' });
    expect(page.find<HTMLButtonElement>('[data-testid="oidc-save"]').disabled).toBe(true);
    await page.press('[data-trusted]');
    await page.submit('xrm-provider-settings form');
    expect(sent[0][1]).toBe('oidc-providers/p1');
    expect(sent[0][2]).toMatchObject({ trusted_for_mfa: true });
    expect(sent[0]).toContain(3);
    expect(page.text('[data-done]')).toContain('oidcAdmin.saved');
  });

  it('are tried out in a tab of their own, and deleted after asking', async () => {
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    const { sent } = securityPage({ ...ANSWERS, 'post oidc-providers/p1/test': { authorize_url: 'https://login.corp.example/authorize' } });
    const page = await openInTest(OidcProviderFormComponent, { id: 'p1' });
    await page.press('[data-testid="oidc-test"]');
    expect(opened).toHaveBeenCalledWith('https://login.corp.example/authorize', '_blank', 'noopener');
    await page.press('base-menu button');
    await page.press('[data-delete]');
    expect(sent.at(-1)).toEqual(['delete', 'oidc-providers/p1']);
    expect(page.goTo).toHaveBeenCalledWith('/xrm/admin/security/oidc-providers');
  });

  it('show what to put into the domain’s settings until it is proved', async () => {
    const { sent } = securityPage({ ...ANSWERS, 'post oidc-domains/d1/verify': { ...DOMAIN, last_error: 'no TXT record' } });
    const page = await openInTest(OidcProviderFormComponent, { id: 'p1', tab: 'domains' });
    const rows = page.rows('provider-domains');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('_attome-verify.corp.example');
    expect(rows[0]).toContain('oidcAdmin.notFoundYet');
    expect(rows[0]).not.toContain('no TXT record');
    await page.press('[data-testid="oidc-verify"]');
    expect(page.text('[data-failed]')).toContain('oidcAdmin.stillMissing corp.example');
    page.find<HTMLInputElement>('[data-domain]').value = 'new.example';
    await page.submit('xrm-provider-domains form');
    expect(sent.at(-1)).toEqual(['post', 'oidc-domains', { provider_id: 'p1', domain: 'new.example', sso_only: false }]);
  });

  it('give a role or a team for a group', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(OidcProviderFormComponent, { id: 'p1', tab: 'groups' });
    expect(page.rows('provider-groups')[0]).toContain('name of r1');
    expect(page.find<HTMLButtonElement>('[data-add-group]').disabled).toBe(true);
    page.find<HTMLInputElement>('[data-group]').value = 'support';
    page.part(RecordPickerComponent, 'xrm-provider-groups .form-row-3 > :last-child').value.set('t1');
    await page.settle();
    await page.submit('xrm-provider-groups form');
    await page.press('[data-remove="sales"]');
    expect(sent).toEqual([['post', 'oidc-providers/p1/group-mappings', { claim_value: 'support', role_id: null, team_id: 't1' }], ['delete', 'oidc-providers/p1/group-mappings/m1']]);
  });

  it('say in words what went wrong between them and the server', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(OidcProviderFormComponent, { id: 'p1', tab: 'health' });
    const rows = page.rows('provider-failures');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('oidcAdmin.failure.clock_skew');
    expect(rows[1]).toContain('oidcAdmin.failure.other');
    expect(FAILURE_KINDS).toHaveLength(5);
  });
});
