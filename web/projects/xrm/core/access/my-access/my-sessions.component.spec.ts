import { describe, expect, it } from 'vitest';

import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import { type MySession, MySessionsComponent } from './my-sessions.component';

const session = (id: string, over: Partial<MySession> = {}): MySession => ({
  id, device_label: 'chrome/windows', user_agent: 'Mozilla/5.0', sign_in_method: 'password+totp', client_kind: 'web', created_at: '2026-10-29T08:00:00Z', last_activity_at: null, is_current: false, ...over,
});

describe('where I am signed in', () => {
  it('starts with this device, which cannot be signed out here', async () => {
    adminPage('/api/v1/auth/sessions', { '': [session('b'), session('a', { is_current: true })] });
    const page = await openInTest(MySessionsComponent);
    const [here, there] = page.rows('my-sessions');
    expect(here).toContain('Chrome, Windows');
    expect(here).toContain('mySessions.thisDevice');
    expect(there).toContain('mySessions.both');
    expect(page.has('[data-end="a"]')).toBe(false);
  });

  it('signs out in one place, or everywhere else', async () => {
    const { all, sent } = adminPage('/api/v1/auth/sessions', { '': [session('a', { is_current: true }), session('b'), session('c')] });
    const page = await openInTest(MySessionsComponent);
    await page.press('[data-end="b"]');
    expect(page.text('[data-done]')).toContain('mySessions.ended Chrome, Windows');
    all[''] = [session('a', { is_current: true })];
    await page.press('[data-everywhere]');
    expect(sent).toEqual([['delete', '/b'], ['post', '/end-others', {}]]);
    expect(page.has('[data-everywhere]')).toBe(false);
  });
});
