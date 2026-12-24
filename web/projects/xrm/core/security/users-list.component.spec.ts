import { describe, expect, it } from 'vitest';

import { openInTest } from '../../testing/page';
import { securityPage } from '../../testing/security';
import { UsersListComponent } from './users-list.component';

const USERS = [
  { id: 'u1', user_name: 'Maha', email: 'maha@example.com', is_active: true },
  { id: 'u2', user_name: null, email: 'omar@example.com', is_active: false },
  { id: 'u3', user_name: 'agent', email: 'agent@internal.attome', is_active: true },
];

describe('users', () => {
  it('lists people, and keeps the accounts of the product apart', async () => {
    securityPage({ users: USERS });
    const page = await openInTest(UsersListComponent);
    expect(page.rows('users')).toHaveLength(2);
    expect(page.rows('users')[0]).toContain('maha@example.com');
    await page.press('[data-kind="system"]');
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { kind: 'system' } }));
    await page.give({ kind: 'system' });
    expect(page.rows('users')).toHaveLength(1);
    expect(page.rows('users')[0]).toContain('agent');
  });

  it('opens the account and what it may do', async () => {
    securityPage({ users: USERS });
    const page = await openInTest(UsersListComponent);
    expect(page.find<HTMLAnchorElement>('[data-access="u1"]').getAttribute('href')).toBe('/xrm/admin/security/users?id=u1');
    expect(page.has('a[href="/xrm/entity/user_account/form?id=u2"]')).toBe(true);
  });

  it('offers a new account only to whoever may make one', async () => {
    securityPage({ users: USERS }, { holds: () => false });
    const page = await openInTest(UsersListComponent);
    expect(page.has('[data-new]')).toBe(false);
  });
});
