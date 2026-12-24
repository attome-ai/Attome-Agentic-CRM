import { FieldPickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { ConnectNumberComponent } from './connect-number.component';
import { WhatsAppComponent } from './whatsapp.component';
import { WhatsAppNumberComponent, languageName } from './whatsapp-number.component';
import { WhatsAppTemplateComponent } from './whatsapp-template.component';
import type { WhatsAppNumber, WhatsAppTemplate } from './whatsapp.service';

const ROOT = '/api/v1/';
const NUMBERS = 'admin/integrations/whatsapp/numbers';
const NUMBER: WhatsAppNumber = { id: 'n1', name: 'Riyadh support', phone_number_id: '111', waba_id: '222', templates: 2, synced_at: '2026-12-20T08:00:00Z' };
const template = (over: Partial<WhatsAppTemplate> = {}): WhatsAppTemplate => ({
  id: 't1', name: 'order_ready', language: 'en_US', category: 'UTILITY', variables: ['body.1', 'body.2'], variable_map: { 'body.1': 'first_name' }, row_version: 2,
  components: [{ type: 'HEADER', text: 'Ready' }, { type: 'BODY', text: 'Hello {{1}},\norder {{ 2 }} is ready.' }, { type: 'BUTTONS', buttons: [{ text: 'Track it' }] }], ...over,
});
const page = <T>(...items: T[]) => ({ items, total: items.length });
const stand = (over: Record<string, unknown> = {}, options = {}) => adminPage(ROOT, {
  [NUMBERS]: page(NUMBER), 'admin/integrations/whatsapp/n1/templates': page(template(), template({ id: 't2', name: 'welcome', language: 'ar', variables: [], variable_map: {} })),
  'integration_system/n1': { config: JSON.stringify({ social: 'whatsapp', inbound_key: 'k'.repeat(32), verify_token: 'v'.repeat(32) }) }, ...over,
}, options);

describe('WhatsApp numbers', () => {
  it('are listed, and open their own page', async () => {
    stand();
    const shown = await openInTest(WhatsAppComponent);
    expect(shown.rows('whatsapp-numbers')[0]).toContain('Riyadh support');
    expect(shown.find<HTMLAnchorElement>('[data-testid="whatsapp-numbers"] a').getAttribute('href')).toBe('/xrm/admin/whatsapp?id=n1');
  });

  it('are connected in my name, with both secrets in the store only', async () => {
    const { sent } = stand({ [NUMBERS]: page(), 'post admin/integrations/systems': { id: 'n2' } });
    const shown = await openInTest(WhatsAppComponent);
    await shown.press('[data-connect]');
    for (const [field, value] of [['name', ' Support '], ['phone', '111'], ['account', '222'], ['token', 'EAAB'], ['app-secret', 'S3CRET']]) await shown.type(`[data-${field}]`, value);
    await shown.press('input[value="contact"]');
    await shown.submit('#connect-number');
    const [, path, body] = sent[0] as [string, string, Record<string, string>];
    expect(path).toBe('admin/integrations/systems');
    expect(body).toMatchObject({ name: 'Support', kind: 'channel', service_principal_ref: 'u-9' });
    expect(JSON.parse(body['credential_value'])).toEqual({ access_token: 'EAAB', app_secret: 'S3CRET' });
    const config = JSON.parse(body['config']);
    expect(config).toMatchObject({ social: 'whatsapp', phone_number_id: '111', waba_id: '222', unknown_sender: 'contact' });
    // The server only takes a key and a word of 16 characters or more.
    expect([config.inbound_key, config.verify_token].every(word => /^[0-9a-f]{32}$/.test(word))).toBe(true);
    expect(config.inbound_key).not.toBe(config.verify_token);
    expect(body['config']).not.toMatch(/EAAB|S3CRET/);
    expect(shown.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'n2' } }));
  });

  it('cannot be connected with a phone number instead of its ID', async () => {
    stand();
    const shown = await openInTest(ConnectNumberComponent);
    for (const [field, value] of [['name', 'S'], ['phone', '+966 11'], ['account', '222'], ['token', 't'], ['app-secret', 's']]) await shown.type(`[data-${field}]`, value);
    expect(shown.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await shown.type('[data-phone]', '111');
    expect(shown.find<HTMLButtonElement>('[data-save]').disabled).toBe(false);
  });
});

describe('one WhatsApp number', () => {
  // regression: nothing showed the address Meta has to be given, so no message could ever arrive.
  it('shows what Meta has to be given', async () => {
    stand();
    const shown = await openInTest(WhatsAppNumberComponent, { id: 'n1' });
    expect(shown.text('[data-address]')).toBe(`${location.origin}/api/v1/whatsapp/${'k'.repeat(32)}`);
    expect(shown.text('[data-verify]')).toBe('v'.repeat(32));
  });

  it('leaves that out for somebody who may not read the connection', async () => {
    stand({ 'integration_system/n1': { config: null } });
    const shown = await openInTest(WhatsAppNumberComponent, { id: 'n1' });
    expect(shown.has('[data-meta]')).toBe(false);
    expect(shown.has('xrm-whatsapp-template')).toBe(true);
  });

  it('fetches the approved messages, and says what changed', async () => {
    const { sent } = stand({ 'admin/integrations/whatsapp/n1/templates': page(), 'post admin/integrations/whatsapp/n1/templates/sync': { added: 2, updated: 1, removed: 0 } });
    const shown = await openInTest(WhatsAppNumberComponent, { id: 'n1' });
    await shown.press('[data-fetch-first]');
    expect(sent[0][1]).toBe('admin/integrations/whatsapp/n1/templates/sync');
    expect(shown.text('[data-done]')).toBe('whatsapp.fetchedNow 2 1 0');
  });

  it('opens the message named in the address, and names its language', async () => {
    stand();
    const shown = await openInTest(WhatsAppNumberComponent, { id: 'n1', template: 't2' });
    expect(shown.text('xrm-whatsapp-template h2')).toBe('welcome');
    expect(shown.text('[data-object="t2"]')).toContain('Arabic');
    await shown.press('[data-object="t1"]');
    expect(shown.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { template: 't1' }, queryParamsHandling: 'merge' }));
    expect(languageName('en_US', 'en-GB')).toContain('English');
    expect(languageName('?', 'en-GB')).toBe('?');
  });
});

describe('an approved message', () => {
  it('reads as it will arrive, with the chosen fields in its gaps', async () => {
    stand();
    const shown = await openInTest(WhatsAppTemplateComponent, { template: template() });
    expect(shown.text('[data-part="header"]')).toBe('Ready');
    expect(shown.text('[data-part="body"]')).toBe('Hello First name, order whatsapp.gap 2 is ready.');
    expect(shown.text('.buttons')).toBe('Track it');
    expect(shown.text('.chip')).toBe('whatsapp.category.utility');
  });

  it('keeps the fields under the version that was read', async () => {
    const { sent } = stand({ 'put admin/integrations/whatsapp/templates/t1/variables': template({ row_version: 3 }) });
    const shown = await openInTest(WhatsAppTemplateComponent, { template: template() });
    const save = () => shown.find<HTMLButtonElement>('[data-save]');
    expect(save().disabled).toBe(true);
    const pickers = shown.fixture.debugElement.queryAll(({ componentInstance }) => componentInstance instanceof FieldPickerComponent);
    (pickers[pickers.length - 1].componentInstance as FieldPickerComponent).value.set('city');
    await shown.settle();
    await shown.submit('form');
    expect(sent).toEqual([['put', 'admin/integrations/whatsapp/templates/t1/variables', { variable_map: { 'body.1': 'first_name', 'body.2': 'city' } }, { ifMatch: 2 }]]);
    expect(save().disabled).toBe(true);
    expect(shown.text('[data-done]')).toBe('whatsapp.saved');
  });

  it('has nothing to fill in when it has no gaps', async () => {
    stand();
    const shown = await openInTest(WhatsAppTemplateComponent, { template: template({ variables: [], variable_map: {} }) });
    expect(shown.has('form')).toBe(false);
  });
});
