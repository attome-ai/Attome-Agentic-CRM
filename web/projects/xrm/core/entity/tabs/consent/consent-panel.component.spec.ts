import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../../testing/page';
import { pageProviders } from '../../../../testing/page-providers';
import { type ChannelConsent, type ConsentChange, type ConsentStatus, groupsOf } from './consent-data';
import { ConsentPanelComponent } from './consent-panel.component';

const FORM = '[data-testid="write-consent"] form';
const said = (channel: string, allowed: boolean | null = null, since: string | null = null, by_company = false): ChannelConsent =>
  ({ channel, allowed, since, source: since && 'staff', by_company });
const every = (allowed: boolean | null = null, since: string | null = null, by_company = false) =>
  ['email', 'sms', 'whatsapp', 'phone', 'ads'].map(channel => said(channel, allowed, since, by_company));
const purpose = (key: string, channels = every(), description: string | null = null) => ({ id: `p-${key}`, key, description, channels });
const change = (id: string, given: Partial<ConsentChange> = {}): ConsentChange =>
  ({ id, purpose_key: 'order_updates', channel: 'any', granted: true, source: 'staff', occurred_at: '2026-10-12T09:00:00Z', recorded_by: null, consent_id: null, ...given });
const status = (given: Partial<ConsentStatus> = {}): ConsentStatus => ({ restricted: false, purposes: [purpose('order_updates')], history: [], history_total: 0, ...given });

describe('ConsentPanelComponent (E27)', () => {
  /** The tab of a contact, for somebody with these rights. */
  async function open(answer: (query: { entity: string; id: string }) => unknown, { rights = ['audit_consent.create'], post = vi.fn((_path: string, _body: unknown): unknown => of({ id: 'c-9' })) } = {}) {
    const get = vi.fn((path: string, options?: unknown): unknown => (path === '/api/v1/consents/status' ? answer(options as { entity: string; id: string }) : NEVER));
    TestBed.configureTestingModule({ providers: [
      ...pageProviders({ get, post }), { provide: AccessService, useValue: { ready: () => of(undefined), hasPrivilege: (right: string) => rights.includes(right) } },
    ] });
    const page = await openInTest(ConsentPanelComponent, { entityName: 'contact', recordId: 'c-1' });
    const asked = () => get.mock.calls.filter(([path]) => path === '/api/v1/consents/status').map(([, query]) => query);
    return { ...page, post, asked, chips: (key: string) => [...page.page.querySelectorAll(`[data-purpose="${key}"] .chip`)].map(chip => [chip.textContent!.trim(), chip.getAttribute('data-tone')]) };
  }

  it('puts the ways with the same answer together, what is allowed first', () => {
    const day = (moment: string) => moment.slice(0, 10);
    expect(groupsOf(every(), day)).toEqual([{ state: 'open', day: '', ways: ['email', 'sms', 'whatsapp', 'phone', 'ads'] }]);
    expect(groupsOf([
      said('sms', false, '2026-12-03T08:00:00Z'), said('email', true, '2026-10-12T09:00:00Z'), said('whatsapp'), said('phone', true, '2026-10-12T15:00:00Z'), said('ads', false, '2026-11-01T00:00:00Z', true),
    ], day)).toEqual([
      { state: 'allowed', day: '2026-10-12', ways: ['email', 'phone'] },
      { state: 'withdrawn', day: '2026-12-03', ways: ['sms'] },
      { state: 'company', day: '2026-11-01', ways: ['ads'] },
      { state: 'open', day: '', ways: ['whatsapp'] },
    ]);
  });

  it('says for each purpose what is allowed, and offers what can still be said', async () => {
    const page = await open(() => of(status({ purposes: [
      purpose('order_updates', every(true, '2026-10-12T09:00:00Z'), 'Where their order is'),
      purpose('new_openings'),
      purpose('marketing', [said('email', true, '2026-10-12T09:00:00Z'), said('sms', false, '2026-12-03T08:00:00Z')]),
    ] })));
    expect(page.asked()).toEqual([{ entity: 'contact', id: 'c-1' }]);
    expect(page.text('[data-purpose="order_updates"] .row-text')).toMatch(/^consents\.purpose\.order_updates.*Where their order is/);
    expect(page.text('[data-purpose="new_openings"] .row-text'), 'a purpose of their own is named by its key').toContain('New openings');
    expect(page.chips('order_updates')).toEqual([['consents.every.allowed 12 Oct 2026', 'good']]);
    expect(page.chips('new_openings').map(([, tone]) => tone)).toEqual(['neutral']);
    expect(page.chips('marketing')).toEqual([
      ['consents.some.allowed Consents.way.email 12 Oct 2026', 'good'], ['consents.some.withdrawn Consents.way.sms 3 Dec 2026', 'danger'],
    ]);
    const offered = (key: string) => ['record', 'withdraw'].filter(what => page.has(`[data-purpose="${key}"] [data-${what}]`));
    expect(offered('order_updates')).toEqual(['withdraw']);
    expect(offered('new_openings')).toEqual(['record']);
    expect(offered('marketing')).toEqual(['record', 'withdraw']);
  });

  it('writes down a consent of an earlier day, and reads the tab again', async () => {
    const page = await open(() => of(status()));
    await page.press('[data-record]');
    expect(page.text('[data-testid="write-consent"] h2')).toBe('consents.recordFor consents.purpose.order_updates');
    await page.type('[data-way]', 'email', 'change');
    await page.type('[data-day]', '2026-10-12');
    await page.type('[data-evidence]', '  Signed at the stand ');
    await page.submit(FORM);
    expect(page.post).toHaveBeenCalledExactlyOnceWith('/api/v1/consents/grant', {
      purpose_key: 'order_updates', regarding_entity: 'contact', regarding_id: 'c-1', channel: 'email', occurred_at: '2026-10-12T00:00:00.000Z', evidence: 'Signed at the stand',
    });
    expect(page.has(FORM)).toBe(false);
    expect(page.text('[data-said]')).toBe('consents.recorded');
    expect(page.asked()).toHaveLength(2);
  });

  it('withdraws from now on, or from the end of an earlier day', async () => {
    const page = await open(() => of(status({ purposes: [purpose('order_updates', every(true, '2026-10-12T09:00:00Z'))] })));
    await page.press('[data-withdraw]');
    await page.submit(FORM);
    await page.press('[data-withdraw]');
    await page.type('[data-day]', '2026-10-13');
    await page.submit(FORM);
    expect(page.post.mock.calls).toEqual([
      ['/api/v1/consents/withdraw', { purpose_key: 'order_updates', regarding_entity: 'contact', regarding_id: 'c-1', channel: 'any', occurred_at: undefined, evidence: undefined }],
      ['/api/v1/consents/withdraw', { purpose_key: 'order_updates', regarding_entity: 'contact', regarding_id: 'c-1', channel: 'any', occurred_at: '2026-10-13T23:59:00.000Z', evidence: undefined }],
    ]);
    expect(page.text('[data-said]')).toBe('consents.withdrawn');
  });

  it('keeps what was typed when it is refused, and says why', async () => {
    const page = await open(() => of(status()), { post: vi.fn((_path: string, _body: unknown): unknown => throwError(() => apiErrorOf(422, { error: 'validation_error' }, null))) });
    await page.press('[data-record]');
    await page.type('[data-evidence]', 'A call');
    await page.submit(FORM);
    expect(page.text('[data-failed]')).toBe('words for the error');
    expect(page.find<HTMLTextAreaElement>('[data-evidence]').value).toBe('A call');
    expect(page.has('[data-said]')).toBe(false);
  });

  it('says that the company has withdrawn, also before a consent of one person is written down', async () => {
    const page = await open(() => of(status({ purposes: [purpose('order_updates', every(false, '2026-11-01T00:00:00Z', true))] })));
    expect(page.chips('order_updates')).toEqual([['consents.every.company 1 Nov 2026', 'danger']]);
    await page.press('[data-record]');
    expect(page.has('[data-company-out]')).toBe(true);
  });

  // regression: the card said "Allowed" of somebody who had asked that their data not be used.
  it('says that nothing goes out while their data may not be used', async () => {
    const purposes = [purpose('order_updates', every(true, '2026-10-12T09:00:00Z'))];
    const limited = await open(() => of(status({ restricted: true, purposes })));
    expect(limited.text('[data-restricted]')).toBe('consents.restricted');
    expect(limited.chips('order_updates'), 'what they said stays readable').toEqual([['consents.every.allowed 12 Oct 2026', 'good']]);
    TestBed.resetTestingModule();
    expect((await open(() => of(status({ purposes })))).has('[data-restricted]')).toBe(false);
  });

  it('lists what was said, who wrote it down and where it is kept', async () => {
    const page = await open(() => of(status({ history_total: 120, history: [
      change('e-3', { granted: false, channel: 'sms', source: 'sms_stop', occurred_at: '2026-12-03T08:00:00Z' }),
      change('e-2', { source: 'crm_sync', occurred_at: '2026-11-02T08:00:00Z' }),
      change('e-1', { recorded_by: 'u-2', consent_id: 'c-7' }),
    ] })));
    expect(page.rows('consent-history')).toEqual([
      expect.stringMatching(/3 Dec 2026.*consents\.taken.*consents\.purpose\.order_updates.*Consents\.way\.sms.*consents\.source\.sms_stop/),
      expect.stringMatching(/2 Nov 2026.*consents\.given.*Consents\.way\.any.*Crm sync/),
      expect.stringMatching(/12 Oct 2026.*consents\.given.*consents\.source\.staff.*name of u-2/),
    ]);
    expect([...page.page.querySelectorAll('tbody a')].map(link => link.getAttribute('href'))).toEqual(['/xrm/entity/audit_consent/form?id=c-7']);
    expect(page.page.textContent).toContain('consents.newest 3 120');
  });

  it('only shows it to somebody without the right to write it down', async () => {
    const page = await open(() => of(status({ purposes: [purpose('order_updates', every(true, '2026-10-12T09:00:00Z')), purpose('surveys')] })), { rights: [] });
    expect(page.has('[data-purpose="surveys"]')).toBe(true);
    expect(page.has('[data-record]') || page.has('[data-withdraw]')).toBe(false);
  });

  it('says so when there is no purpose yet, and leads there whoever may make one', async () => {
    const empty = () => of(status({ purposes: [] }));
    const page = await open(empty, { rights: ['audit_consent_purpose.create'] });
    expect(page.find<HTMLAnchorElement>('.card a').getAttribute('href')).toBe('/xrm/entity/audit_consent_purpose/list');
    TestBed.resetTestingModule();
    expect((await open(empty)).has('.card a')).toBe(false);
  });

  it('never shows one person what another one allows', async () => {
    const page = await open(({ id }) => (id === 'c-1' ? of(status({ purposes: [purpose('order_updates', every(true, '2026-10-12T09:00:00Z'))] })) : NEVER));
    await page.press('[data-withdraw]');
    await page.give({ recordId: 'c-2' });
    expect(page.has('[data-purpose]')).toBe(false);
    expect(page.has(FORM)).toBe(false);
    expect(page.has('[data-testid="message-loading"]')).toBe(true);
  });

  it.each([[403, 'message-denied'], [500, 'message-error']])('tells a refusal from a fault (%i)', async (code, shown) => {
    const page = await open(() => throwError(() => apiErrorOf(code, { error: 'x' }, null)));
    expect(page.has(`[data-testid="${shown}"]`)).toBe(true);
  });
});
