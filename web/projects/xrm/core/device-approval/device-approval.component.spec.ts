import { describe, expect, it } from 'vitest';

import { adminPage } from '../../testing/admin';
import { openInTest } from '../../testing/page';
import { DeviceApprovalComponent, normaliseUserCode } from './device-approval.component';

const WAITING = { client_id: 'attome-cli', client_name: 'Attome CLI', user_code: 'BCDF-GHJK', created_at: '2026-10-30T10:00:00Z', expires_at: '2026-10-30T10:10:00Z' };
const ROOT = '/api/v1/oauth/device';

describe('signing in a device', () => {
  it('reads a code however it is typed', () => {
    expect(normaliseUserCode(' bcdf-ghjk ')).toBe('BCDFGHJK');
  });

  it('looks up the code of the link, says who asks, and lets it in', async () => {
    const { asked, sent } = adminPage(ROOT, { '': WAITING });
    const page = await openInTest(DeviceApprovalComponent, { user_code: 'bcdf-ghjk' });
    expect(asked[0]).toEqual(['', { user_code: 'BCDFGHJK' }]);
    expect(page.text('[data-client]')).toContain('Attome CLI');
    await page.press('[data-approve]');
    expect(sent).toEqual([['post', '/approve', { user_code: 'BCDFGHJK', approve: true }]]);
    expect(page.text('[data-done]')).toContain('deviceApproval.approved');
    expect(page.has('[data-client]')).toBe(false);
    expect(page.has('form')).toBe(false);
  });

  it('turns a device away', async () => {
    const { sent } = adminPage(ROOT, { '': WAITING });
    const page = await openInTest(DeviceApprovalComponent, { user_code: 'BCDFGHJK' });
    await page.press('[data-deny]');
    expect(sent).toEqual([['post', '/approve', { user_code: 'BCDFGHJK', approve: false }]]);
    expect(page.text('[data-done]')).toContain('deviceApproval.denied');
  });

  it('says that a typed code is unknown, and takes another', async () => {
    const { all } = adminPage(ROOT, {});
    const page = await openInTest(DeviceApprovalComponent);
    expect(page.has('[role="alert"]')).toBe(false);
    await page.type('[data-code]', 'zzzz-zzzz');
    await page.submit('form');
    expect(page.text('.field-error')).toBe('deviceApproval.notFound');
    all[''] = WAITING;
    await page.type('[data-code]', 'bcdf-ghjk');
    await page.submit('form');
    expect(page.text('[data-client]')).toContain('Attome CLI');
  });
});
