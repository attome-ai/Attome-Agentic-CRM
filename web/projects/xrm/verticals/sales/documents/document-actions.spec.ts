import { throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { tryActions } from '../../../testing/record-actions';
import { orderActions } from './order-actions';
import { quoteActions } from './quote-actions';

const QUOTE = '/api/v1/sales/quotes/r1';
const PAGE = { url: 'https://shop.example/quote/abc', expires_at: '2027-01-21T12:00:00Z' };

describe('the buttons of a quote', () => {
  it('fit its state', () => {
    const { fitting } = tryActions(quoteActions);
    expect(fitting({ status: 'draft' })).toEqual(['send', 'reprice']);
    expect(fitting({})).toEqual(['send', 'reprice']);
    expect(fitting({ status: 'sent' })).toEqual(['order', 'link', 'accepted', 'declined', 'version']);
    expect(fitting({ status: 'accepted' })).toEqual(['order', 'version']);
    expect(fitting({ status: 'expired' })).toEqual(['version']);
  });

  it('make it the main quote of its deal, unless it is that or can no longer be', () => {
    const { fitting } = tryActions(quoteActions);
    expect(fitting({ opportunity_ref: 'd1' })).toContain('primary');
    expect(fitting({ opportunity_ref: 'd1', is_primary: true })).not.toContain('primary');
    expect(fitting({ opportunity_ref: 'd1', status: 'rejected' })).not.toContain('primary');
    expect(fitting({ status: 'draft' })).not.toContain('primary');
  });

  it('send the version on the screen, and hand over the customer\'s page', async () => {
    const { run, sent } = tryActions(quoteActions, { [`${QUOTE}/submit`]: { status: 'sent' }, [`${QUOTE}/guest-link`]: PAGE });
    const done = await run('send');
    expect(sent).toEqual([{ to: `${QUOTE}/submit`, body: {}, version: 4 }, { to: `${QUOTE}/guest-link`, body: {}, version: undefined }]);
    expect(done).toEqual({ text: expect.stringMatching(/^quoteActions\.sent quoteActions\.link .*2027/), link: PAGE.url });
  });

  it('say so when somebody has to approve it first, and make no page yet', async () => {
    const { run, sent } = tryActions(quoteActions, { [`${QUOTE}/submit`]: { status: 'pending_approval' } });
    expect(await run('send')).toEqual({ tone: 'info', text: 'quoteActions.needsApproval' });
    expect(sent).toHaveLength(1);
  });

  it('do not call a sent quote unsent because its page could not be made', async () => {
    const { run } = tryActions(quoteActions, { [`${QUOTE}/submit`]: { status: 'sent' }, [`${QUOTE}/guest-link`]: throwError(() => new Error('down')) });
    expect(await run('send')).toEqual({ text: 'quoteActions.sent', link: undefined });
  });

  // regression: the server refused both at once, because a decided quote is locked.
  it('ask who agreed before a sent quote becomes an order, and note that before it is accepted', async () => {
    const { run, sent, prompt } = tryActions(quoteActions, { [`${QUOTE}/order`]: { order_id: 'o7' } }, { words: ' Sara ' });
    expect(await run('order', { status: 'sent' })).toEqual({ open: { entity: 'order', id: 'o7' } });
    expect(sent).toEqual([
      { to: 'quote/r1', body: { accepted_by_name: 'Sara', decided_at: expect.any(String) }, version: 4 },
      { to: 'quote/r1', body: { status: 'accepted' }, version: 5 },
      { to: `${QUOTE}/order`, body: undefined, version: undefined },
    ]);
    const { validator } = prompt.mock.calls[0][0];
    expect([validator?.('  '), validator?.('Sara')]).toEqual(['quoteActions.acceptedByNeeded', null]);
  });

  it('turn an accepted quote into an order without another question', async () => {
    const { run, sent, prompt } = tryActions(quoteActions, { [`${QUOTE}/order`]: { order_id: 'o7' } });
    expect(await run('order', { status: 'accepted' })).toEqual({ open: { entity: 'order', id: 'o7' } });
    expect(prompt).not.toHaveBeenCalled();
    expect(sent.map(thing => thing.to)).toEqual([`${QUOTE}/order`]);
  });

  it('give the customer\'s page again, but not of a quote that is over', async () => {
    const { run, sent } = tryActions(quoteActions, { [`${QUOTE}/guest-link`]: PAGE });
    expect(await run('link', { status: 'sent', expires_on: '2020-01-01T00:00:00Z' })).toEqual({ tone: 'info', text: 'quoteActions.expired' });
    expect(sent).toEqual([]);
    expect((await run('link', { status: 'sent', expires_on: '2999-01-01T00:00:00Z' }))?.link).toBe(PAGE.url);
  });

  it('note a refusal, with its reason or without one', async () => {
    const said = tryActions(quoteActions, {}, { words: ' Too dear ' });
    expect(await said.run('declined', { status: 'sent' })).toEqual({ text: 'quoteActions.declined' });
    expect(said.sent).toEqual([
      { to: 'quote/r1', body: { decision_note: 'Too dear', decided_at: expect.any(String) }, version: 4 },
      { to: 'quote/r1', body: { status: 'rejected' }, version: 5 },
    ]);
  });

  it('open the next version, and price or choose only the version on the screen', async () => {
    const { run, sent } = tryActions(quoteActions, { [`${QUOTE}/versions`]: { quote_id: 'q8' } });
    expect(await run('version', { status: 'sent' })).toEqual({ open: { entity: 'quote', id: 'q8' } });
    expect(await run('reprice')).toEqual({ text: 'quoteActions.repriced' });
    expect(await run('primary')).toEqual({ text: 'quoteActions.isPrimary' });
    expect(sent.map(thing => [thing.to, thing.version])).toEqual([[`${QUOTE}/versions`, undefined], [`${QUOTE}/reprice`, 4], [`${QUOTE}/primary`, 4]]);
  });

  it.each(['send', 'order', 'accepted', 'declined'])('change nothing when the person thinks better of it: %s', async key => {
    const { run, sent } = tryActions(quoteActions, {}, { sure: false, words: null });
    expect(await run(key, { status: 'sent' })).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe('the buttons of an order', () => {
  const CONFIRM = '/api/v1/sales/orders/r1/confirm';

  it('fit its state', () => {
    const { fitting } = tryActions(orderActions);
    expect(fitting({ status: 'draft' })).toEqual(['confirm', 'cancel']);
    expect(fitting({ status: 'confirmed' })).toEqual(['cancel']);
    expect(fitting({ status: 'fulfilled' })).toEqual([]);
    expect(fitting({ status: 'cancelled' })).toEqual([]);
  });

  it('confirm it, and say whether its invoice was asked for', async () => {
    const { run, sent } = tryActions(orderActions, { [CONFIRM]: { invoice_request_id: 'i1' } });
    expect(await run('confirm')).toEqual({ text: 'orderActions.confirmedWithInvoice' });
    expect(sent.map(thing => thing.to)).toEqual([CONFIRM]);
  });

  it('confirm it without the billing app', async () => {
    const { run } = tryActions(orderActions, { [CONFIRM]: { invoice_request_id: null } });
    expect(await run('confirm')).toEqual({ text: 'orderActions.confirmed' });
  });

  it('cancel the version on the screen', async () => {
    const { run, sent } = tryActions(orderActions);
    expect(await run('cancel')).toEqual({ text: 'orderActions.cancelled' });
    expect(sent).toEqual([{ to: 'order/r1', body: { status: 'cancelled' }, version: 4 }]);
  });

  it.each(['confirm', 'cancel'])('change nothing when the person thinks better of it: %s', async key => {
    const { run, sent } = tryActions(orderActions, {}, { sure: false });
    expect(await run(key)).toBeNull();
    expect(sent).toEqual([]);
  });
});
