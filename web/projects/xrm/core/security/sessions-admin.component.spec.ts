import { describe, expect, it } from 'vitest';

import { openInTest } from '../../testing/page';
import { securityPage } from '../../testing/security';
import { SessionsAdminComponent } from './sessions-admin.component';

const session = (id: string, over: object = {}) => ({
  id, user_id: 'u1', user_email: 'maha@example.com', device_label: 'Chrome on Windows', user_agent: null, sign_in_method: 'password', client_kind: 'web',
  created_at: '2026-12-20T08:00:00Z', last_activity_at: '2026-12-20T09:00:00Z', ...over,
});
const LIST = { items: [session('s1'), session('s2', { user_id: 'u2', client_kind: 'mobile' })], total: 2, page: 1, page_size: 50 };
const ANSWERS = { sessions: LIST, 'users/u1/sessions': { ...LIST, items: [session('s1')], total: 1 } };

describe('sessions', () => {
  it('shows who is signed in where, and ends one session after asking', async () => {
    const { sent, confirm } = securityPage(ANSWERS);
    const page = await openInTest(SessionsAdminComponent);
    expect(page.rows('sessions')).toHaveLength(2);
    expect(page.rows('sessions')[0]).toContain('name of u1');
    expect(page.rows('sessions')[1]).toContain('sessionsAdmin.client.mobile');
    await page.press('[data-end="s1"]');
    expect(confirm.mock.calls[0][0].message).toContain('name of u1');
    expect(sent).toEqual([['delete', 'sessions/s1']]);
    expect(page.text('[data-done]')).toContain('sessionsAdmin.ended');
  });

  it('ends nothing when the question is answered with no', async () => {
    const { sent, confirm } = securityPage(ANSWERS);
    confirm.mockResolvedValue(false);
    const page = await openInTest(SessionsAdminComponent);
    await page.press('[data-end="s1"]');
    expect(sent).toEqual([]);
  });

  it('narrows to one person, and signs that person out everywhere', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(SessionsAdminComponent, { person: 'u1' });
    expect(page.rows('sessions')).toHaveLength(1);
    await page.press('[data-end-person]');
    expect(sent[0][1]).toContain('users/u1/');
    expect(page.text('[data-done]')).toContain('sessionsAdmin.endedPerson');
  });

  it('narrows to a role, and says that signing many people out takes a while', async () => {
    const { asked } = securityPage({ ...ANSWERS, 'post roles/r1/sessions/revoke-all': { ended_users: 0, queued: true } });
    const page = await openInTest(SessionsAdminComponent, { role: 'r1' });
    expect(asked.some(([path, query]) => path === 'sessions' && (query as Record<string, unknown>)?.['role_id'] === 'r1')).toBe(true);
    await page.press('[data-end-role]');
    expect(page.text('[data-done]')).toContain('sessionsAdmin.endingRole');
    await page.type('select[data-role]', '', 'change');
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { role: null, person: null } }));
  });
});
