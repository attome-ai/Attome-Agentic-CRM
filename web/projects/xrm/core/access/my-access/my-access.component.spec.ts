import { describe, expect, it } from 'vitest';

import { adminPage } from '../../../testing/admin';
import { openInTest } from '../../../testing/page';
import { MyAccessComponent } from './my-access.component';

describe('My access', () => {
  const open = (me: object) => { adminPage('/api/v1/admin/security/', { whoami: me }); return openInTest(MyAccessComponent); };

  it('says in words what I may do', async () => {
    const page = await open({ is_admin: false, privileges: ['lead.update', 'lead.read', 'ops.read'] });
    expect(page.rows('may-do').find(row => row.startsWith('lead'))).toContain('rights.may.read and rights.may.update');
    expect(page.text('base-data-table')).not.toContain('lead.read');
  });

  it('tells whom to ask when I may do nothing', async () => {
    const page = await open({ is_admin: false, privileges: [] });
    expect(page.text('base-message')).toContain('myAccess.noneHint');
  });

  it('tells an administrator that they may do everything', async () => {
    const page = await open({ is_admin: true, privileges: [] });
    expect(page.text('[data-everything]')).toBe('myAccess.administrator');
  });
});
