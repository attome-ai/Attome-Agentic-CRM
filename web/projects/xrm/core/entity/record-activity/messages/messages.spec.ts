import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { Messages, addressesIn, answerSubject, isAddress, readable } from './messages';

const ABOUT = { entity: 'account', id: 'a1' };
const row = (id: string, data: Record<string, unknown>) =>
  ({ id, data: { entity_name: 'account', record_id: 'a1', channel: 'email', direction: 'outbound', status: 'queued', sent_at: '2026-10-01T08:00:00Z', to_addresses: 'sara@x.sa', ...data } });
const event = (communication_id: string, event_type: string, detail = 'sara@x.sa') => ({ communication_id, event_type, detail, occurred_at: '2026-10-01T09:00:00Z' });

function messages(rows: unknown[], events: unknown = []) {
  const get = vi.fn((_path: string, _query?: unknown) => (Array.isArray(events) ? of({ items: events }) : throwError(() => events)));
  const [post, remove] = [vi.fn().mockReturnValue(of({})), vi.fn().mockReturnValue(of(null))];
  TestBed.configureTestingModule({ providers: [
    ...pageProviders({ get, post, delete: remove }), { provide: EntityService, useValue: { list: () => of({ data: rows, meta: { total: 40 } }) } },
  ] });
  return { service: TestBed.inject(Messages), get, post, remove };
}

describe('what is read in an address line and in a text', () => {
  it('finds the addresses in what somebody typed or pasted', () => {
    expect(addressesIn('Sara Ali <sara@x.sa>; omar@x.sa,\n lina@x.sa  nora@x.sa')).toEqual(['sara@x.sa', 'omar@x.sa', 'lina@x.sa', 'nora@x.sa']);
    expect(['sara@x.sa', 'sara', '@x', 'a@b@c'].map(isAddress)).toEqual([true, false, false, false]);
  });

  it('says "Re:" once', () => {
    expect(['Prices', 'RE: Prices', ''].map(answerSubject)).toEqual(['Re: Prices', 'RE: Prices', 'Re:']);
  });

  it('gives an HTML message as its words, line by line, and leaves plain text alone', () => {
    expect(readable('<html><head><style>p { color: red }</style></head><body><p>Dear  Sara,</p><div>five &amp; more<br>units</div><script>steal()</script></body></html>'))
      .toBe('Dear Sara,\nfive & more\nunits');
    expect(readable('  a < b\n\n  and c > d ')).toBe('a < b\n\n  and c > d');
  });
});

describe('the messages of a record', () => {
  it('gives drafts first, says what became of the sent ones, trouble before all, and who wrote', async () => {
    const { service, get } = messages([
      row('m1', { subject: 'Prices' }), row('m2', { to_addresses: 'a@x.sa, b@x.sa' }), row('m3', { sent_at: '2999-01-01T08:00:00Z' }),
      row('m4', { direction: 'inbound', from_address: 'omar@x.sa', status: null }), row('m5', { direction: 'inbound', channel: 'sms', to_addresses: '+966500000000' }),
      row('m6', { status: 'draft', sent_at: null }), row('m7', { channel: 'internal', to_addresses: null, recipient_user_ids: '["u-1","u-2"]' }),
    ], [event('m1', 'opened'), event('m1', 'delivered'), event('m1', 'queued'), event('m2', 'delivered', 'a@x.sa'), event('m2', 'bounced', 'b@x.sa'), event('m3', 'queued')]);
    const { rows, total } = await firstValueFrom(service.of(ABOUT));
    expect(total).toBe(40);
    expect(rows.map(one => [one.id, one.state, one.from])).toEqual([
      ['m6', 'draft', ''], ['m1', 'opened', ''], ['m2', 'bounced', ''], ['m3', 'scheduled', ''], ['m4', '', 'omar@x.sa'], ['m5', '', '+966500000000'], ['m7', '', ''],
    ]);
    expect(rows.find(one => one.id === 'm1')?.events.map(one => one.what)).toEqual(['opened', 'delivered']);
    expect(rows.at(-1)?.colleagues).toEqual(['u-1', 'u-2']);
    expect(get).toHaveBeenLastCalledWith('/api/v1/communication_event', expect.objectContaining({ 'filter[communication_id][in]': 'm1,m2,m3,m7' }));
  });

  it('shows the messages also when what became of them may not be read', async () => {
    const { service } = messages([row('m1', {})], new Error('forbidden'));
    expect((await firstValueFrom(service.of(ABOUT))).rows.map(one => [one.id, one.state])).toEqual([['m1', '']]);
  });

  it('sends a new email, an answer and a draft each to its own place, and throws a draft away', async () => {
    const { service, post, remove } = messages([]);
    const mail = { to: ['sara@x.sa'], subject: 'Prices', text: 'Hello', at: null, files: [], answers: null, draft: null, key: 'k1' };
    await firstValueFrom(service.send(ABOUT, mail));
    await firstValueFrom(service.send(ABOUT, { ...mail, answers: 'm1', at: '2026-11-01T08:00:00Z', files: ['f1'] }));
    await firstValueFrom(service.send(ABOUT, { ...mail, draft: 'm6' }));
    expect(post.mock.calls.every(call => call[2].idempotencyKey === 'k1')).toBe(true);
    expect(post.mock.calls.map(([path, body]) => [path, body])).toEqual([
      ['/api/v1/account/a1/communications', { channel: 'email', to: ['sara@x.sa'], subject: 'Prices', body: 'Hello' }],
      ['/api/v1/account/a1/communications/m1/reply', { to: ['sara@x.sa'], subject: 'Prices', body: 'Hello', send_at: '2026-11-01T08:00:00Z', attachments: ['f1'] }],
      ['/api/v1/account/a1/communications', { channel: 'email', to: ['sara@x.sa'], subject: 'Prices', body: 'Hello', draft: 'm6' }],
    ]);
    await firstValueFrom(service.discard({ id: 'm6', about: ABOUT }));
    expect(remove.mock.calls[0][0]).toBe('/api/v1/account/a1/communications/m6');
  });
});
