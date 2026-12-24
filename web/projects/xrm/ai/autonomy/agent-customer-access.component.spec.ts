import { apiErrorOf } from '@attome/base';
import { TypesPickerComponent } from '@attome/xrm/core/entity/pickers';
import { Subject, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { type AccessPortal, AiAgentCustomerAccessComponent, type CustomerAccess, servesCustomers } from './agent-customer-access.component';

const AT = 'admin/ai/agents/a1/customer-access';
const PORTALS: AccessPortal[] = [
  { id: 'w1', name: 'Customers', keyword: 'customers', portal_type: 'mixed', is_enabled: true }, { id: 'w2', name: 'Partners', keyword: 'partners', portal_type: 'authenticated', is_enabled: true },
  { id: 'w3', name: 'News', keyword: 'news', portal_type: 'anonymous', is_enabled: true }, { id: 'w4', name: 'Old', keyword: 'old', portal_type: 'mixed', is_enabled: false },
];
const setting = (over: Partial<CustomerAccess> = {}) => ({
  agent_id: 'a1', webportal_id: 'w1', visitor_level: 'knowledge', signed_in_level: 'read', blocked_entities: [], blocked_actions: ['customer.record.delete'], channel_sign_in: true, trial_with_customers: false,
  signed_in_idle_minutes: 60, row_version: 3, ...over,
}) as unknown as CustomerAccess;
const SAVED = { webportal_id: 'w1', visitor_level: 'knowledge', signed_in_level: 'read', blocked_entities: [], blocked_actions: ['customer.record.delete'], channel_sign_in: true, trial_with_customers: false, signed_in_idle_minutes: 60, row_version: 3 };

async function open(stored = setting(), more: Record<string, unknown> = {}) {
  const stub = adminPage('/api/v1/', { [AT]: stored, 'admin/webportals': PORTALS, 'admin/webportals/w1/roles': [{ is_visitor: false }], 'admin/webportals/w2/roles': [{ is_visitor: true }], ...more });
  const page = await openInTest(AiAgentCustomerAccessComponent, { agentId: 'a1' });
  return { ...stub, ...page, closed: () => page.find<HTMLButtonElement>('[data-save]').disabled };
}

describe('What an agent may do for customers', () => {
  it('offers only portals that have customers', async () => {
    expect(PORTALS.map(servesCustomers)).toEqual([true, true, false, false]);
    const page = await open();
    expect([...page.find('[data-portal]').querySelectorAll('option')].map(one => one.value)).toEqual(['', 'w1', 'w2']);
    expect(page.has('[data-portal-unusable]')).toBe(false);
  });

  it('says so when the chosen portal serves nobody any more', async () => {
    const page = await open(setting({ webportal_id: 'w4' }), { 'admin/webportals/w4/roles': [] });
    expect(page.has('[data-portal-unusable]')).toBe(true);
    expect(page.find<HTMLSelectElement>('[data-portal]').value).toBe('w4');
  });

  it('saves all of it at once, in the version it was read with', async () => {
    const page = await open(setting(), { [`put ${AT}`]: setting({ row_version: 4 }) });
    expect(page.closed()).toBe(true);
    await page.type('[data-level="signed_in_level"]', 'full', 'change');
    await page.press('[data-action="customer.invoice.pay"]');
    page.part(TypesPickerComponent, 'form').names.set(['lead']);
    await page.settle();
    await page.submit('form');
    expect(page.sent).toEqual([['put', AT, { ...SAVED, signed_in_level: 'full', blocked_actions: ['customer.record.delete', 'customer.invoice.pay'], blocked_entities: ['lead'] }]]);
    expect(page.text('[data-done]')).toContain('aiCustomerAccess.saved');
    // The next change goes on top of the new version.
    await page.press('[data-channel-sign-in]');
    await page.submit('form');
    expect(page.sent[1][2]).toMatchObject({ row_version: 4, channel_sign_in: false });
  });

  it('keeps what was typed when somebody else saved first, and reads it again on request', async () => {
    const page = await open(setting(), { [`put ${AT}`]: throwError(() => apiErrorOf(409, { error: 'conflict', message: 'x' }, null)) });
    await page.type('[data-level="visitor_level"]', 'read', 'change');
    await page.submit('form');
    expect(page.text('[data-failed]')).toContain('aiCustomerAccess.conflict');
    expect(page.find<HTMLSelectElement>('[data-level="visitor_level"]').value).toBe('read');
    page.all[AT] = setting({ row_version: 9, signed_in_idle_minutes: 30 });
    await page.press('[data-reload]');
    expect(page.find<HTMLSelectElement>('[data-level="visitor_level"]').value).toBe('knowledge');
    expect(page.find<HTMLInputElement>('[data-idle]').value).toBe('30');
    expect(page.has('[data-reload]')).toBe(false);
  });

  it('keeps what is changed while a save is on its way', async () => {
    const answer = new Subject<CustomerAccess>();
    const page = await open(setting(), { [`put ${AT}`]: answer });
    await page.press('[data-channel-sign-in]');
    await page.submit('form');
    await page.press('[data-trial-with-customers]');
    answer.next(setting({ channel_sign_in: false, row_version: 4 }));
    answer.complete();
    await page.settle();
    expect(page.find<HTMLInputElement>('[data-trial-with-customers]').checked).toBe(true);
    expect(page.closed()).toBe(false);
  });

  it('takes back a number of minutes the server would refuse', async () => {
    const page = await open();
    await page.type('[data-idle]', '2', 'change');
    expect(page.find<HTMLInputElement>('[data-idle]').value).toBe('60');
    await page.type('[data-idle]', '1440', 'change');
    expect(page.closed()).toBe(false);
  });

  it('warns when visitors are given something but no role of the portal is for them', async () => {
    const page = await open();
    expect(page.has('[data-no-visitor-role]')).toBe(false);
    await page.type('[data-level="visitor_level"]', 'read', 'change');
    expect(page.has('[data-no-visitor-role]')).toBe(true);
    await page.type('[data-portal]', 'w2', 'change');
    expect(page.has('[data-no-visitor-role]')).toBe(false);
  });

  it('saves nothing without a portal', async () => {
    const page = await open(setting({ webportal_id: null, row_version: 0 }));
    await page.press('[data-channel-sign-in]');
    expect(page.closed()).toBe(true);
    await page.submit('form');
    expect(page.sent).toEqual([]);
  });
});
