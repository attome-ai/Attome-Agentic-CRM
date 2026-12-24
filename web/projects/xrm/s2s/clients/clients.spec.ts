import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AdminPageOptions, adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { ClientKeysComponent } from './client-keys.component';
import { ClientProvidersComponent } from './client-providers.component';
import { ClientRequestsComponent } from './client-requests.component';
import { ClientRightsComponent } from './client-rights.component';
import { ClientSettingsComponent } from './client-settings.component';
import { ClientTokensComponent } from './client-tokens.component';
import { IntegrationClientComponent } from './client.component';
import { IntegrationClientsComponent } from './clients.component';
import type { ClientKey, ClientLimit, ClientSummary, IntegrationClient } from './integration-clients.service';
import { NewClientComponent, clientIdFrom } from './new-client.component';

const ROOT = '/api/v1/admin/';
const LIST = 's2s/clients';
const ONE = `${LIST}/c1`;
const ACCESS = 'security/users/a1/effective-access';
const KEY: ClientKey = { slot: 'primary', public_id: 'pk_1', status: 'active', secret_last4: 'x9z8', created_at: '2026-12-01T08:00:00Z', last_used_at: null };
const limit = (entity_name: string, over: Partial<ClientLimit> = {}): ClientLimit =>
  ({ id: `l-${entity_name}`, entity_name, can_read: true, can_create: false, can_update: false, can_delete: false, can_export: false, can_bulk: false, ...over });
const client = (over: Partial<IntegrationClient> = {}): IntegrationClient => ({
  id: 'c1', client_id: 'sap-erp', name: 'SAP ERP', status: 'active', owner_user_ref: 'u1', purpose: 'Orders and stock', environment: 'production', expires_at: null, last_used_at: null, description: null,
  service_user_ref: 'a1', rate_limit_rpm: 1000, max_concurrent: 10, max_payload_bytes: 10_000_000, auto_disable_days: 90, allowed_cidrs: null, can_act_as_user: false, oauth_public_key_set: false, oauth_scopes: [],
  row_version: 4, keys: [KEY], permissions: [], ...over,
});
const row = (over: Partial<ClientSummary> = {}): ClientSummary => {
  const { id, client_id, name, status, owner_user_ref, purpose, environment, expires_at, last_used_at } = client();
  return { id, client_id, name, status, owner_user_ref, purpose, environment, expires_at, last_used_at, methods: ['key', 'public_key'], ...over };
};
const access = (...roles: string[]) => ({ configured: { direct_roles: roles.map(name => ({ id: `r-${name}`, name })), teams: [] } });
const stand = (over: Record<string, unknown> = {}, options: AdminPageOptions = {}) =>
  adminPage(ROOT, { [LIST]: [row()], [ONE]: client(), [`${ONE}/trusts`]: { items: [] }, [`${ONE}/logs`]: { items: [], total: 0 }, [ACCESS]: access('Sales'), ...over }, options);
const at = (now: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });

afterEach(() => { vi.useRealTimers(); });

describe('integration clients', () => {
  it('are listed with who answers for them, and marked before they end', async () => {
    at('2026-12-24T10:00:00Z');
    // The last day is the one before the moment it is over.
    stand({ [LIST]: [row({ expires_at: '2027-01-02T00:00:00Z' }), row({ id: 'c2', name: 'Web shop', client_id: 'shop', purpose: null, status: 'suspended', methods: [], expires_at: '2027-06-01T00:00:00Z' })] });
    const page = await openInTest(IntegrationClientsComponent);
    const [erp, shop] = page.rows('integration-clients');
    expect(erp).toContain('name of u1');
    expect(erp).toContain('integrationClients.methods.key and integrationClients.methods.public_key');
    expect(erp).toContain('1 Jan 2027');
    expect(shop).toContain('integrationClients.methods.none');
    expect(shop).toContain('31 May 2027');
    expect(page.text('[data-tone="warning"]')).toContain('1 Jan 2027');
  });

  it('are made with a key that is shown once, and open then', async () => {
    const { sent } = stand({ [LIST]: [], [`post ${LIST}`]: client({ id: 'c9', client_id: 'web-shop' }), [`post ${LIST}/c9/keys`]: { public_id: 'pk_9', secret: 's3cret' } });
    const page = await openInTest(IntegrationClientsComponent);
    await page.press('[data-new]');
    await page.type('[data-name]', ' Web Shop! ');
    await page.type('[data-end]', '2030-04-01');
    await page.submit('#new-client');
    expect(sent).toEqual([['post', LIST, { client_id: 'web-shop', name: 'Web Shop!', expires_at: '2030-04-02T00:00:00.000Z', owner_user_ref: 'u-9' }], ['post', `${LIST}/c9/keys`, { slot: 'primary' }]]);
    expect([0, 1, 2].map(n => page.text(`[data-secret="${n}"]`))).toEqual(['web-shop', 'pk_9', 's3cret']);
    await page.press('[data-stored]');
    expect(page.navigate).toHaveBeenCalledWith(['/xrm/admin/s2s/clients', 'c9']);
  });

  it('are there even when no key could be made for them', async () => {
    stand({ [`post ${LIST}`]: client({ id: 'c9' }) }, { refuse: `${LIST}/c9/keys` });
    const page = await openInTest(NewClientComponent);
    const made = vi.fn();
    page.fixture.componentInstance.made.subscribe(made);
    await page.type('[data-name]', 'Shop');
    await page.submit('form');
    expect(made).toHaveBeenCalledWith('c9');
  });

  it('get an ID from their name, and keep a typed one', async () => {
    expect([clientIdFrom('  SAP  ERP (Riyadh) '), clientIdFrom('متجر')]).toEqual(['sap-erp-riyadh', '']);
    stand();
    const page = await openInTest(NewClientComponent);
    await page.type('[data-client-id]', 'My Shop');
    await page.type('[data-name]', 'Shop');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-client-id]', 'my_shop-2');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(false);
  });
});

describe('one integration client', () => {
  it.each([
    ['its last day is over', { expires_at: '2026-12-20T00:00:00Z' }, {}, 'integrationClients.ended 19 Dec 2026'],
    ['nobody used it for too long', { last_used_at: '2026-09-01T00:00:00Z' }, {}, 'integrationClients.idle 1 Sept 2026'],
    ['it has no way to sign in', { keys: [{ ...KEY, status: 'revoked' }] }, {}, 'integrationClients.noKey'],
    ['its account has no role', {}, { [ACCESS]: access() }, 'integrationClients.noRole'],
  ])('says that %s', async (_, over, answers, said) => {
    at('2026-12-24T10:00:00Z');
    stand({ [ONE]: client(over), ...answers });
    const page = await openInTest(IntegrationClientComponent, { id: 'c1' });
    expect(page.text('[data-missing]')).toContain(said);
  });

  it('says nothing of the kind when all is well, or when a provider lets it in', async () => {
    stand({ [ONE]: client({ keys: [] }), [`${ONE}/trusts`]: { items: [{ id: 'p1', issuer: 'https://cloud.example', audience: 'attome', subject: 'job', jwks_uri: 'https://cloud.example/keys' }] } });
    const page = await openInTest(IntegrationClientComponent, { id: 'c1' });
    expect(page.has('[data-missing]')).toBe(false);
    expect(page.text('h1')).toContain('SAP ERP');
  });

  it('is suspended only when asked for, and activated at once', async () => {
    const { sent, confirm, all } = stand();
    const page = await openInTest(IntegrationClientComponent, { id: 'c1' });
    confirm.mockResolvedValueOnce(false);
    await page.press('[data-suspend]');
    expect(sent).toEqual([]);
    all[ONE] = client({ status: 'suspended', row_version: 5 });
    await page.press('[data-suspend]');
    await page.press('[data-activate]');
    expect(sent).toEqual([['patch', ONE, { status: 'suspended', row_version: 4 }], ['patch', ONE, { status: 'active', row_version: 5 }]]);
  });

  it('is deleted after a question, and the list opens', async () => {
    const { sent } = stand();
    const page = await openInTest(IntegrationClientComponent, { id: 'c1' });
    await page.press('[data-delete]');
    expect(sent).toEqual([['delete', ONE]]);
    expect(page.goTo).toHaveBeenCalledWith('/xrm/admin/s2s/clients');
  });
});

describe('the settings of a client', () => {
  it('send only what was changed', async () => {
    const { sent } = stand();
    const page = await openInTest(ClientSettingsComponent, { client: client({ expires_at: '2030-02-01T00:00:00Z' }) });
    expect(page.find<HTMLInputElement>('[data-end]').value).toBe('2030-01-31');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-name]', 'SAP');
    await page.type('[data-end]', '2030-03-31');
    await page.type('[data-networks]', '203.0.113.0/24\n198.51.100.7');
    await page.type('[data-limit="megabytes"]', '20');
    await page.submit('form');
    expect(sent).toEqual([['patch', ONE, { name: 'SAP', expires_at: '2030-04-01T00:00:00.000Z', max_payload_bytes: 20 * 1024 * 1024, allowed_cidrs: ['203.0.113.0/24', '198.51.100.7'], row_version: 4 }]]);
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
  });

  it('cannot take away what the server would keep', async () => {
    stand();
    const page = await openInTest(ClientSettingsComponent, { client: client({ expires_at: '2030-02-01T00:00:00Z' }) });
    await page.type('[data-end]', '');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-end]', '2030-02-15');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(false);
    await page.type('[data-purpose]', ' ');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    expect([...page.page.querySelectorAll('[data-environment] option')].map(one => (one as HTMLOptionElement).value)).toEqual(['production', 'staging', 'development', 'test']);
  });
});

describe('how a client signs in', () => {
  it('has room for a second key, whose secret is shown once', async () => {
    const { sent } = stand({ [`post ${ONE}/keys`]: { public_id: 'pk_2', secret: 'n3w' } });
    const page = await openInTest(ClientKeysComponent, { client: client(), providers: [] });
    expect(page.rows('client-keys')[0]).toContain('…x9z8');
    expect(page.text('[data-token-address]')).toBe(`${location.origin}/api/v1/oauth/token`);
    await page.press('[data-new-key]');
    expect(sent).toEqual([['post', `${ONE}/keys`, { slot: 'secondary' }]]);
    expect(page.text('[data-secret="2"]')).toBe('n3w');
    await page.press('[data-stored]');
    await page.give({ client: client({ keys: [KEY, { ...KEY, slot: 'secondary', public_id: 'pk_2' }] }) });
    expect(page.has('[data-new-key]')).toBe(false);
    expect(page.page.textContent).toContain('integrationClients.keys.both');
  });

  it('warns before its only key goes', async () => {
    const { sent, confirm } = stand();
    const page = await openInTest(ClientKeysComponent, { client: client(), providers: [] });
    await page.press('[data-revoke]');
    expect(confirm.mock.calls[0][0].message).toBe('integrationClients.keys.revokeLast');
    expect(sent).toEqual([['delete', `${ONE}/keys/primary`]]);
  });

  it('keeps the stored public key unless it is replaced or taken away', async () => {
    const { sent } = stand();
    const page = await openInTest(ClientTokensComponent, { client: client({ oauth_public_key_set: true, oauth_scopes: ['orders.read'] }) });
    await page.press('[data-change-tokens]');
    await page.type('[data-scopes]', 'orders.read  stock.read');
    await page.submit('form');
    await page.press('[data-change-tokens]');
    await page.press('[data-remove-key]');
    await page.submit('form');
    expect(sent.map(([, , body]) => body)).toEqual([{ oauth_scopes: ['orders.read', 'stock.read'], row_version: 4 }, { oauth_public_key_pem: '', oauth_scopes: ['orders.read'], row_version: 4 }]);
  });

  it('trusts a provider only with all it needs to know', async () => {
    const { sent } = stand();
    const page = await openInTest(ClientProvidersComponent, { client: 'c1', providers: [] });
    await page.press('[data-add-provider]');
    for (const part of ['issuer', 'audience', 'subject']) await page.type(`[data-part="${part}"]`, ` ${part} `);
    expect(page.find<HTMLButtonElement>('[data-save-provider]').disabled).toBe(true);
    await page.type('[data-part="jwks_uri"]', 'https://cloud.example/keys');
    await page.submit('form');
    expect(sent).toEqual([['post', `${ONE}/trusts`, { issuer: 'issuer', audience: 'audience', subject: 'subject', jwks_uri: 'https://cloud.example/keys' }]]);
  });
});

describe('what a client may do', () => {
  it('comes from its account’s roles, and leads to where they are changed', async () => {
    stand();
    const page = await openInTest(ClientRightsComponent, { client: client(), roles: [{ id: 'r1', name: 'Sales' }] });
    expect(page.text('[data-held]')).toBe('Sales');
    expect(page.find<HTMLAnchorElement>('[data-roles]').getAttribute('href')).toBe('/xrm/admin/security/users?id=a1');
    expect(page.page.textContent).toContain('integrationClients.rights.open');
  });

  it('is narrowed to record types one by one', async () => {
    const { sent } = stand();
    const page = await openInTest(ClientRightsComponent, { client: client({ permissions: [limit('account', { can_update: true })] }), roles: null });
    expect(page.has('[data-held]')).toBe(false);
    await page.press('[data-edit="account"]');
    await page.press('[data-right="update"]');
    await page.press('[data-right="export"]');
    await page.submit('form');
    const { id: _, ...body } = limit('account', { can_export: true });
    expect(sent).toEqual([['post', `${ONE}/permissions`, body]]);
  });

  it('warns that nothing is narrowed once the last record type goes', async () => {
    const { sent, confirm } = stand();
    const page = await openInTest(ClientRightsComponent, { client: client({ permissions: [limit('account')] }), roles: [] });
    await page.press('[data-remove="account"]');
    expect(confirm.mock.calls[0][0].message).toBe('integrationClients.rights.removeLast');
    expect(sent).toEqual([['delete', `${ONE}/permissions/account`]]);
  });
});

describe('the requests of a client', () => {
  it('are read a page at a time, and say in words how each went', async () => {
    const one = (status_code: number | null, n: number) => ({ id: `q${n}`, method: 'GET', path: '/api/v1/account', status_code, response_time_ms: 12, ip_address: '203.0.113.7', created_at: '2026-12-24T09:00:00Z' });
    const { asked } = stand({ [`${ONE}/logs`]: { items: [200, 401, 404, 409, 429, 500, null].map(one), total: 120 } });
    const page = await openInTest(ClientRequestsComponent, { client: 'c1' });
    const said = page.rows('client-requests');
    expect(said.map(text => /answers\.(\w+)|noAnswer/.exec(text)?.[0])).toEqual(['answers.ok', 'answers.refused', 'answers.missing', 'answers.wrong', 'answers.tooMany', 'answers.failed', 'noAnswer']);
    expect(said[0]).toContain('GET /api/v1/account');
    expect(asked[0]).toEqual([`${ONE}/logs`, { limit: '50', offset: '0' }]);
  });
});
