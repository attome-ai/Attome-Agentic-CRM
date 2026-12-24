import { TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { WebhookComponent } from './webhook.component';
import { WebhookDeliveriesComponent } from './webhook-deliveries.component';
import { WebhookFormComponent } from './webhook-form.component';
import { WebhooksComponent } from './webhooks.component';
import type { WebhookDelivery, WebhookDetail } from './webhooks.service';

const ROOT = '/api/v1/admin/events/';
const ONE = 'subscriptions/w1';
const hook = (over: Partial<WebhookDetail> = {}): WebhookDetail => ({
  id: 'w1', name: 'ERP', is_active: true, target_url: 'https://erp.example/hook', owner_ref: 'u1', created_at: '2026-12-01T08:00:00Z',
  filter_entity_logicalnames: ['account'], filter_operations: ['update', 'create'], filter_event_names: null, retry_class: 'standard', max_attempts: 8, payload_shape: 'changes',
  target_auth_header: 'Authorization', ordered: false, external_system: null, paused_at: null, paused_reason: null, row_version: 3, ...over,
});
const call = (over: Partial<WebhookDelivery> = {}): WebhookDelivery => ({
  id: 'd1', event_entity_logicalname: 'account', event_record_id: 'a1', event_operation: 'update', status: 'delivered', attempts: 1, last_error: null, response_status: 200,
  last_attempted_at: '2026-12-02T09:00:00Z', created_at: '2026-12-02T09:00:00Z', ...over,
});
const calls = (...items: WebhookDelivery[]) => ({ items, total: items.length, page: 1, page_size: 50 });
const SECRET = { id: 'w2', webhook_secret: 'ab12', webhook_secret_standard: 'whsec_q' };
const stand = (over: Record<string, unknown> = {}, options = {}) => adminPage(ROOT, { subscriptions: [hook()], [ONE]: hook(), [`${ONE}/deliveries`]: calls(call()), ...over }, options);

afterEach(() => { vi.useRealTimers(); });

describe('webhooks', () => {
  it('are listed with their address and whether they are on', async () => {
    const { asked } = stand({ subscriptions: [hook(), hook({ id: 'w2', name: 'Shop', is_active: false })] });
    const page = await openInTest(WebhooksComponent);
    expect(asked).toContainEqual(['subscriptions', { kind: 'webhook' }]);
    const [first, second] = page.rows('webhooks');
    expect(first).toContain('ERP');
    expect(first).toContain('https://erp.example/hook');
    expect(first).toContain('webhooksPage.on');
    expect(second).toContain('webhooksPage.off');
  });

  it('offer the first one where there is none yet, in my name and for every change', async () => {
    const { sent } = stand({ subscriptions: [], 'post subscriptions': SECRET });
    const page = await openInTest(WebhooksComponent);
    expect(page.has('base-page-header [data-new]')).toBe(false);
    await page.press('[data-new]');
    await page.type('[data-name]', 'Shop');
    await page.type('[data-address]', 'https://shop.example/hook');
    await page.submit('#webhook-form');
    expect(sent).toEqual([['post', 'subscriptions', {
      name: 'Shop', kind: 'webhook', target_url: 'https://shop.example/hook', payload_shape: 'full', ordered: false, retry_class: 'standard', max_attempts: 8,
      filter_entity_logicalnames: [], filter_operations: [], owner_ref: 'u-9',
    }]]);
  });

  it('show a new secret once, in both forms, and then open the webhook', async () => {
    stand({ 'post subscriptions': SECRET });
    const page = await openInTest(WebhooksComponent);
    await page.press('[data-new]');
    await page.type('[data-name]', 'Shop');
    await page.type('[data-address]', 'https://shop.example/hook');
    await page.submit('#webhook-form');
    expect(page.text('[data-secret="0"]')).toBe('ab12');
    expect(page.text('[data-secret="1"]')).toBe('whsec_q');
    await page.press('[data-stored]');
    expect(page.has('[data-secret]')).toBe(false);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'w2' } }));
  });
});

describe('the webhook form', () => {
  it('wants an address, one kind of change, and the value of a sign-in header', async () => {
    stand();
    const page = await openInTest(WebhookFormComponent);
    const closed = () => page.find<HTMLButtonElement>('[data-save]').disabled;
    await page.type('[data-name]', 'Shop');
    await page.type('[data-address]', 'shop');
    expect(closed()).toBe(true);
    await page.type('[data-address]', 'https://shop.example');
    expect(closed()).toBe(false);
    for (const one of ['create', 'update', 'delete', 'restore', 'purge']) await page.press(`[data-change="${one}"]`);
    expect(closed()).toBe(true);
    await page.press('[data-change="purge"]');
    expect(closed()).toBe(false);
    await page.type('[data-header]', 'X-Key');
    expect(closed()).toBe(true);
    await page.type('[data-header-value]', 'abc');
    expect(closed()).toBe(false);
  });

  // regression: a webhook that was narrowed once could never be told about everything again.
  it('widens a webhook to everything, and keeps the header’s stored value', async () => {
    const { sent } = stand();
    const page = await openInTest(WebhookFormComponent, { webhook: hook() });
    page.part(TypesPickerComponent).names.set([]);
    for (const one of ['delete', 'restore', 'purge']) await page.press(`[data-change="${one}"]`);
    await page.submit('form');
    expect(sent).toEqual([['patch', ONE, { name: 'ERP', target_url: 'https://erp.example/hook', payload_shape: 'changes', ordered: false, filter_entity_logicalnames: [], filter_operations: [], row_version: 3 }]]);
  });

  it('takes the sign-in header away, and tries for longer', async () => {
    const { sent } = stand();
    const page = await openInTest(WebhookFormComponent, { webhook: hook() });
    await page.type('[data-header]', '');
    await page.press('[data-patient]');
    await page.submit('form');
    expect(sent[0][2]).toMatchObject({ target_auth_header: '', retry_class: 'extended', max_attempts: 20, filter_operations: ['update', 'create'] });
    expect(sent[0][2]).not.toHaveProperty('target_auth_value');
  });
});

describe('one webhook', () => {
  it('says when it is called, about what and in whose name', async () => {
    stand();
    const page = await openInTest(WebhookComponent, { id: 'w1' });
    expect(page.text('[data-when]')).toBe('webhooksPage.changes.create or webhooksPage.changes.update');
    expect(page.text('[data-types]')).toBe('account');
    expect(page.text('.facts')).toContain('name of u1');
    expect(page.rows('webhook-calls')[0]).toContain('webhooksPage.answered 200');
  });

  it('says that it was turned off by itself, and turns it on again', async () => {
    const { sent } = stand({ [ONE]: hook({ is_active: false, paused_at: '2026-12-20T08:00:00Z', paused_reason: '2 of the last 20 deliveries succeeded' }) });
    const page = await openInTest(WebhookComponent, { id: 'w1' });
    expect(page.text('[data-stopped]')).toContain('webhooksPage.stoppedAfter 20 Dec 2026, 08:00 2 20');
    await page.press('[data-stopped] button');
    expect(sent).toEqual([['patch', ONE, { is_active: true, row_version: 3 }]]);
  });

  it('asks before it is turned off, gets a new secret or goes', async () => {
    const { sent, confirm } = stand({ [`post ${ONE}/secret/rotate`]: SECRET });
    const page = await openInTest(WebhookComponent, { id: 'w1' });
    confirm.mockResolvedValueOnce(false);
    await page.press('[data-turn]');
    expect(sent).toEqual([]);
    await page.press('[data-renew]');
    expect(page.text('[data-secret="0"]')).toBe('ab12');
    await page.press('[data-delete]');
    expect(sent.map(([verb, path]) => [verb, path])).toEqual([['post', `${ONE}/secret/rotate`], ['delete', ONE]]);
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(page.goTo).toHaveBeenCalledWith('/xrm/admin/webhooks');
  });

  it('sends everything since a moment again', async () => {
    const { sent } = stand({ [`post ${ONE}/replay`]: { queued: 4 } });
    const page = await openInTest(WebhookComponent, { id: 'w1' });
    await page.press('[data-again]');
    page.find<HTMLInputElement>('[data-since]').value = '2026-12-01T08:30';
    await page.submit('#send-again');
    expect(sent).toEqual([['post', `${ONE}/replay`, { from: '2026-12-01T08:30:00.000Z' }]]);
    expect(page.text('[data-done]')).toBe('webhooksPage.again.done 4 4');
  });
});

describe('the calls of a webhook', () => {
  it('say why there was no answer, and name a test as one', async () => {
    stand({ [`${ONE}/deliveries`]: calls(
      call({ id: 'd2', status: 'failed', response_status: null, last_error: 'webhook delivery could not connect' }),
      call({ id: 'd3', status: 'dead_letter', response_status: 500, last_error: 'attempts exhausted' }),
      call({ id: 'd4', event_entity_logicalname: 'attome_test', event_operation: 'test' }),
      call({ id: 'd5', response_status: null, last_error: 'something new' }),
    ) });
    const page = await openInTest(WebhookDeliveriesComponent, { webhook: 'w1' });
    const [away, givenUp, test, other] = page.rows('webhook-calls');
    expect(away).toContain('webhooksPage.reasons.unreachable');
    expect(givenUp).toContain('webhooksPage.answered 500');
    expect(test).toContain('webhooksPage.testCall');
    expect(test).not.toContain('name of');
    expect(other).toContain('something new');
  });

  it('are narrowed by how they stand, in the address', async () => {
    const { asked } = stand();
    const page = await openInTest(WebhookDeliveriesComponent, { webhook: 'w1' });
    await page.type('[data-state]', 'failed', 'change');
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { state: 'failed' }, queryParamsHandling: 'merge' }));
    await page.give({ state: 'failed' });
    expect(asked.at(-1)).toEqual([`${ONE}/deliveries`, { status: 'failed', page: '1', page_size: '50' }]);
  });

  it('are followed for a while after something was sent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { asked } = stand({ [`${ONE}/deliveries`]: calls(call({ status: 'pending' })) });
    const page = await openInTest(WebhookDeliveriesComponent, { webhook: 'w1' });
    const before = asked.length;
    vi.advanceTimersByTime(3000);
    await page.settle();
    expect(asked).toHaveLength(before);
    await page.give({ turn: 1 });
    vi.advanceTimersByTime(3000);
    await page.settle();
    expect(asked.length).toBeGreaterThan(before + 1);
  });
});
