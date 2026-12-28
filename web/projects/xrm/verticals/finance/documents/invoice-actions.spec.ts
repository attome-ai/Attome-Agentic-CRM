import { describe, expect, it } from 'vitest';
import { tryActions } from '../../../testing/record-actions';
import { invoiceActions } from './invoice-actions';

const INVOICE = '/api/v1/billing/invoices/r1';
/** An invoice of the billing app that is with the customer and not paid. */
const OWED = { kind: 'invoice', status: 'issued', payment_status: 'unpaid', open_total: 1150, currency: 'SAR' };

describe('the buttons of an invoice', () => {
  it('fit its state and its kind', () => {
    const { fitting } = tryActions(invoiceActions);
    expect(fitting({ kind: 'invoice', status: 'draft' })).toEqual(['issue']);
    expect(fitting({ kind: null, status: null })).toEqual(['issue']);
    expect(fitting(OWED)).toEqual(['payment-link', 'credit', 'debit', 'write-off', 'cancel']);
    expect(fitting({ ...OWED, status: 'paid', payment_status: 'paid', open_total: 0 })).toEqual(['credit', 'debit', 'cancel']);
    expect(fitting({ ...OWED, status: 'void' })).toEqual([]);
    expect(fitting({ kind: 'pro_forma', status: 'draft' })).toEqual(['convert']);
    expect(fitting({ kind: 'credit_note', status: 'draft' })).toEqual(['issue']);
    expect(fitting({ kind: 'credit_note', status: 'issued' })).toEqual([]);
  });

  it('are not there without the billing app, nor for an invoice another system keeps', () => {
    const { fitting } = tryActions(invoiceActions);
    expect(fitting({ status: 'draft' })).toEqual([]);
    expect(fitting({ ...OWED, source: 'external_mirror' })).toEqual([]);
  });

  it('issue it, also straight from typing, and say its number', async () => {
    const { run, sent, actions } = tryActions(invoiceActions, { [`${INVOICE}/issue`]: { status: 'issued', invoice_number: 'INV-7' } });
    expect(actions.find(action => action.key === 'issue')?.savesFirst).toBe(true);
    expect(await run('issue')).toEqual({ text: 'invoiceActions.issued INV-7' });
    expect(sent.map(thing => thing.to)).toEqual([`${INVOICE}/issue`]);
  });

  it('say so when somebody has to approve it first', async () => {
    const { run } = tryActions(invoiceActions, { [`${INVOICE}/issue`]: { status: 'pending_approval' }, [`${INVOICE}/cancel`]: { status: 'draft' } });
    expect(await run('issue')).toEqual({ tone: 'info', text: 'invoiceActions.issueWaits' });
    expect(await run('cancel', OWED)).toEqual({ tone: 'info', text: 'invoiceActions.cancelWaits' });
  });

  it('make a real invoice of a pro forma', async () => {
    const { run } = tryActions(invoiceActions, { [`${INVOICE}/convert-pro-forma`]: { invoice_id: 'i8' } });
    expect(await run('convert')).toEqual({ open: { entity: 'invoice', id: 'i8' } });
  });

  it('hand over a payment link only where a payment can be taken', async () => {
    const link = { url: 'https://shop.example/pay/abc', expires_at: '2027-01-21T12:00:00Z' };
    const path = '/api/v1/billing/payment-links';
    const ready = tryActions(invoiceActions, { [path]: { ...link, payable: true } });
    expect(await ready.run('payment-link', OWED)).toEqual({ text: expect.stringMatching(/^invoiceActions\.payHere .*2027/), link: link.url });
    expect(ready.sent).toEqual([{ to: path, body: { invoice_id: 'r1' }, version: undefined }]);
  });

  it('say that no payment provider is set up, instead of a link that leads nowhere', async () => {
    const { run } = tryActions(invoiceActions, { '/api/v1/billing/payment-links': { url: 'https://shop.example/pay/abc', expires_at: null, payable: false } });
    expect(await run('payment-link', OWED)).toEqual({ tone: 'info', text: 'invoiceActions.notPayable' });
  });

  it.each([['credit', 'credit-notes'], ['debit', 'debit-notes']])('open the new %s note, with its reason', async (key, path) => {
    const { run, sent, prompt } = tryActions(invoiceActions, { [`${INVOICE}/${path}`]: { note_id: 'n3' } }, { words: ' Wrong price ' });
    expect(await run(key, OWED)).toEqual({ open: { entity: 'invoice', id: 'n3' } });
    expect(sent).toEqual([{ to: `${INVOICE}/${path}`, body: { reason: 'Wrong price' }, version: undefined }]);
    const { validator } = prompt.mock.calls[0][0];
    expect([validator?.(' '), validator?.('Wrong price')]).toEqual(['invoiceActions.reasonNeeded', null]);
  });

  it('write off what is still open, or ask for approval', async () => {
    const at = `${INVOICE}/write-off`;
    const done = tryActions(invoiceActions, { [at]: { approval_id: null } }, { words: 'Bankrupt' });
    expect((await done.run('write-off', OWED))?.text).toMatch(/^invoiceActions\.writtenOff .*1,150\.00/);
    expect(done.sent).toEqual([{ to: at, body: { amount: 1150, reason: 'Bankrupt' }, version: undefined }]);
  });

  it('say that a large write-off waits for approval', async () => {
    const { run } = tryActions(invoiceActions, { [`${INVOICE}/write-off`]: { approval_id: 'a1' } }, { words: 'Bankrupt' });
    expect(await run('write-off', OWED)).toEqual({ tone: 'info', text: 'invoiceActions.writeOffWaits' });
  });

  it.each(['issue', 'credit', 'debit', 'write-off', 'cancel'])('change nothing when the person thinks better of it: %s', async key => {
    const { run, sent } = tryActions(invoiceActions, {}, { sure: false, words: null });
    expect(await run(key, OWED)).toBeNull();
    expect(sent).toEqual([]);
  });
});
