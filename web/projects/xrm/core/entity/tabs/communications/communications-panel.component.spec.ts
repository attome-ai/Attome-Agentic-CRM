import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { ConfirmService, DialogService } from '@attome/base/dialog';
import { EntityService, RECORD_PAGE } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../../testing/page';
import { pageProviders } from '../../../../testing/page-providers';
import { CommunicationsPanelComponent } from './communications-panel.component';

const row = (id: string, data: Record<string, unknown>) =>
  ({ id, row_version: 0, data: { entity_name: 'contact', record_id: 'c1', channel: 'email', direction: 'outbound', status: 'queued', sent_at: '2026-10-01T08:00:00Z', ...data } });

const ROWS = [
  row('sent', { subject: 'Prices', body: 'Five units', to_addresses: 'sara@x.sa', author_id: 'u-1' }),
  row('got', { subject: 'Question', body: 'When?\nSoon?', direction: 'inbound', from_address: 'omar@x.sa', to_addresses: 'sales@us.sa', entity_name: 'account', record_id: 'a7' }),
  row('text', { channel: 'sms', direction: 'inbound', to_addresses: '+966500000000', body: 'On my way' }),
  row('draft', { status: 'draft', subject: 'Follow up', body: 'Hello Sara', to_addresses: 'sara@x.sa', sent_at: null }),
];

/** What makes a second try of the same email the same email. */
const KEY = { idempotencyKey: expect.any(String) };

async function open(part: { rows?: unknown[]; total?: number; viewOnly?: boolean; refused?: unknown; templates?: unknown[]; files?: unknown[]; agrees?: boolean } = {}) {
  const { rows = ROWS, viewOnly = false, agrees = true } = part;
  const answer = (data: unknown[]) => of({ data, meta: { total: part.total ?? data.length } });
  const list = vi.fn((entity: string) => {
    if (part.refused) return throwError(() => part.refused);
    if (entity === 'communication') return answer(rows);
    return answer(part.files ?? []);
  });
  const values = signal({ name: 'Sara', email: 'sara@x.sa' });
  const events = [{ communication_id: 'sent', event_type: 'delivered', detail: 'sara@x.sa', occurred_at: '2026-10-01T09:00:00Z' }];
  const get = vi.fn((_: string, id: string) => of(rows.find(one => (one as { id: string }).id === id)));
  const [post, remove, confirm] = [vi.fn().mockReturnValue(of({})), vi.fn().mockReturnValue(of(null)), vi.fn().mockResolvedValue(agrees)];
  TestBed.configureTestingModule({ providers: [
    ...pageProviders({ post, delete: remove, get: (path: string) => of({ items: path.endsWith('_event') ? events : part.templates ?? [] }) }),
    { provide: EntityService, useValue: { list, get, getSchema: () => of({ fields: [] }) } },
    { provide: ConfirmService, useValue: { confirm } },
    { provide: DialogService, useValue: { confirm } },
    { provide: RECORD_PAGE, useValue: () => ({
      viewOnly: () => viewOnly, savedValues: values,
      schema: () => ({ fields: [{ name: 'name', field_type: 'text' }, { name: 'email', field_type: 'text' }] }),
    }) },
  ] });
  const tab = await openInTest(CommunicationsPanelComponent, { entityName: 'contact', recordId: 'c1' });
  const line = (id: string) => `[data-id="${id}"]`;
  const typed = (name: string) => tab.find<HTMLInputElement>(`[data-${name}]`).value;
  return { ...tab, list, post, remove, confirm, line, typed, values };
}

describe('the Communications tab', () => {
  it('says of each message whom it is from or to, how it came and what became of it, drafts first', async () => {
    const { page, text, line, has, find } = await open();
    expect([...page.querySelectorAll('[data-testid="communication-row"]')].map(one => one.getAttribute('data-id'))).toEqual(['draft', 'sent', 'got', 'text']);
    expect(text(`${line('sent')} .row-note`)).toMatch(/^Email · communications\.to sara@x\.sa · name of u-1 · /);
    expect(text(`${line('got')} .row-note`)).toMatch(/^Email · communications\.from omar@x\.sa · /);
    expect(text(`${line('text')} .row-text`)).toMatch(/^On my way ?SMS · communications\.from \+966500000000 · /);
    expect(text(`${line('sent')} base-status`)).toBe('Delivered');
    expect([has(`${line('text')} [data-answer]`), has(`${line('got')} [data-answer]`)]).toEqual([false, true]);
    expect(find<HTMLAnchorElement>(`${line('got')} a`).getAttribute('href')).toBe('/xrm/entity/communication/form?id=got');
    expect(find(`${line('got')} .said`).textContent).toBe('When?\nSoon?');
  });

  it('writes a new email to the address of the record, and names what is no address', async () => {
    const { press, type, submit, typed, text, has, post, list } = await open();
    await press('[data-testid="communications-new-email"]');
    expect(typed('to')).toBe('sara@x.sa');
    expect(has('[data-send]:disabled')).toBe(true);
    await type('[data-subject]', ' Prices ');
    await type('[data-text]', 'Hello');
    await type('[data-to]', 'sara@x.sa, omar');
    await type('[data-to]', 'sara@x.sa, omar', 'change');
    expect(text('.field-error')).toBe('communications.mail.wrong 1 omar');
    expect(has('[data-send]:disabled')).toBe(true);
    await type('[data-to]', 'Sara <sara@x.sa>');
    await submit('form');
    expect(post).toHaveBeenCalledWith('/api/v1/contact/c1/communications', { channel: 'email', to: ['sara@x.sa'], subject: 'Prices', body: 'Hello' }, KEY);
    expect([text('[data-done]'), has('form')]).toEqual(['communications.mail.sent', false]);
    expect(list.mock.calls.filter(([entity]) => entity === 'communication')).toHaveLength(2);
  });

  it('answers whoever wrote, on the record the message is kept on, later when that is wanted', async () => {
    const { press, type, submit, typed, text, line, post } = await open();
    await press(`${line('got')} [data-answer]`);
    expect([typed('to'), typed('subject')]).toEqual(['omar@x.sa', 'Re: Question']);
    expect(text('[data-answered] .said')).toBe('When? Soon?');
    await type('[data-text]', 'Tomorrow');
    await type('[data-at]', '2026-11-02T09:00');
    await submit('form');
    expect(post).toHaveBeenCalledWith('/api/v1/account/a7/communications/got/reply',
      { to: ['omar@x.sa'], subject: 'Re: Question', body: 'Tomorrow', send_at: '2026-11-02T09:00:00.000Z' }, KEY);
    expect(text('[data-done]')).toMatch(/^communications\.mail\.planned /);
  });

  it('sends a draft after it was read over, or throws it away once that is confirmed', async () => {
    const { press, type, submit, typed, line, post, remove, confirm, text } = await open();
    await press(`${line('draft')} [data-finish]`);
    expect([typed('to'), typed('subject'), typed('text')]).toEqual(['sara@x.sa', 'Follow up', 'Hello Sara']);
    await type('[data-text]', 'Hello Sara, five units');
    await submit('form');
    expect(post).toHaveBeenCalledWith('/api/v1/contact/c1/communications', { channel: 'email', to: ['sara@x.sa'], subject: 'Follow up', body: 'Hello Sara, five units', draft: 'draft' }, KEY);
    await press(`${line('draft')} [data-discard]`);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0]).toBe('/api/v1/contact/c1/communications/draft');
    expect(text('[data-done]')).toBe('communications.discarded');
  });

  it('tries a failed email again as the same one, until something in it is changed', async () => {
    const { press, type, submit, post, has, text } = await open();
    const key = (call: number) => post.mock.calls[call][2].idempotencyKey;
    post.mockReturnValueOnce(throwError(() => apiErrorOf(503, {}, null)));
    await press('[data-testid="communications-new-email"]');
    await type('[data-subject]', 'Prices');
    await type('[data-text]', 'Hello');
    await submit('form');
    expect([text('[data-failed]'), has('form')]).toEqual(['words for the error', true]);
    post.mockReturnValueOnce(throwError(() => apiErrorOf(503, {}, null)));
    await submit('form');
    await type('[data-text]', 'Hello Sara');
    await submit('form');
    expect([key(1) === key(0), key(2) === key(0), has('form')]).toEqual([true, false, false]);
  });

  // regression: what was typed was gone when another form was opened, and when the record got another address.
  it('keeps what is half-written until its writer agrees to lose it', async () => {
    const { press, type, typed, line, has, confirm, values, settle } = await open({ agrees: false });
    await press('[data-testid="communications-new-email"]');
    await type('[data-text]', 'Hello Sara');
    values.set({ name: 'Sara', email: 'sara@new.sa' });
    await settle();
    expect([typed('to'), typed('text')]).toEqual(['sara@new.sa', 'Hello Sara']);
    await press(`${line('got')} [data-answer]`);
    expect([confirm.mock.calls.length, typed('text'), has(`${line('got')} form`)]).toEqual([1, 'Hello Sara', false]);
    confirm.mockResolvedValue(true);
    await press('[data-cancel]');
    expect([confirm.mock.calls.length, has('form')]).toEqual([2, false]);
    // Nothing was typed in the next one.
    await press(`${line('got')} [data-answer]`);
    await press(`${line('sent')} [data-answer]`);
    expect([confirm.mock.calls.length, has(`${line('sent')} form`)]).toEqual([2, true]);
  });

  it('keeps a draft when nobody agrees to lose it', async () => {
    const { press, line, remove } = await open({ agrees: false });
    await press(`${line('draft')} [data-discard]`);
    expect(remove).not.toHaveBeenCalled();
  });

  it('begins with a template and sends files of the record along', async () => {
    const { press, type, submit, typed, post, find, fixture } = await open({
      templates: [{ id: 't1', name: 'Thanks', folder: null, reply: 'Thank you' }], files: [{ id: 'f', data: { file: 'key-1', name: 'Offer.pdf' } }],
    });
    await press('[data-testid="communications-new-email"]');
    await type('[data-subject]', 'Offer');
    await type('[data-template]', 't1', 'change');
    expect(typed('text')).toBe('Thank you');
    expect(post).toHaveBeenLastCalledWith('/api/v1/model/reply-templates/t1/used', { entity: 'contact', record_id: 'c1' });
    find<HTMLInputElement>('[data-file="Offer.pdf"]').click();
    await fixture.whenStable();
    await submit('form');
    expect(post.mock.lastCall?.[1]).toMatchObject({ body: 'Thank you', attachments: ['key-1'] });
  });

  it('only lists for somebody who may not change the record, and says when there is nothing or it may not be seen', async () => {
    const only = await open({ viewOnly: true, total: 60 });
    expect(['[data-testid="communications-new-email"]', '[data-answer]', '[data-finish]', '[data-discard]'].some(only.has)).toBe(false);
    expect(only.text('.hint')).toBe('communications.newest 4 60');
    TestBed.resetTestingModule();
    expect((await open({ rows: [] })).has('[data-testid="communications-empty"]')).toBe(true);
    TestBed.resetTestingModule();
    const refused = await open({ refused: apiErrorOf(403, { error: { code: 'forbidden' } }, null) });
    expect(refused.has('base-message [data-testid], base-message')).toBe(true);
    expect(refused.has('[data-testid="communication-row"]')).toBe(false);
  });
});
