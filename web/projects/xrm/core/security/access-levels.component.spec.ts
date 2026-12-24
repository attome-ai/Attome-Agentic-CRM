import { describe, expect, it } from 'vitest';

import { openInTest } from '../../testing/page';
import { securityPage } from '../../testing/security';
import { AccessLevelsComponent } from './access-levels.component';
import { openLevels } from './rights/levels';

const GRANTS = [
  { id: 'g1', role_id: 'r1', role_name: 'Sales', privilege_key: 'account.read', privilege_name: null, condition_count: 0, owner_layer: 'project' },
  { id: 'g2', role_id: 'r1', role_name: 'Sales', privilege_key: 'account.update', privilege_name: null, condition_count: 1, owner_layer: 'project' },
  { id: 'g3', role_id: 'r2', role_name: 'Support', privilege_key: 'lead.read', privilege_name: null, condition_count: 0, owner_layer: 'project' },
];
const LEVELS = [{ id: 'l1', role_id: 'r1', role_name: 'Sales', entity: 'account', owner_layer: 'project', ...openLevels(), read_access_level: 2, write_access_level: 0, write_owner_visible: true }];

describe('access levels', () => {
  it('shows one role, one line for each record type it is allowed something with', async () => {
    securityPage({ 'role-grants': GRANTS, 'role-entity-access': LEVELS });
    const page = await openInTest(AccessLevelsComponent);
    const [account, ...others] = page.rows('record-rights');
    expect(others).toEqual([]);
    expect(account).toContain('Account');
    // See, add, change
    expect(account).toMatch(/rights\.level\.2\s*rights\.no\s*rights\.onlyOwn\.own/);
    await page.press('[data-shown="every"]');
    expect(page.rows('record-rights')).toHaveLength(2);
  });

  it('opens another role in the address', async () => {
    securityPage({ 'role-grants': GRANTS, 'role-entity-access': LEVELS });
    const page = await openInTest(AccessLevelsComponent, { role: 'r2' });
    expect(page.rows('record-rights')).toHaveLength(1);
    expect(page.rows('record-rights')[0]).toContain('Lead');
    await page.type('select[data-role]', 'r1', 'change');
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { role: 'r1' } }));
  });

  it('saves only what was changed about a record type', async () => {
    const { sent } = securityPage({ 'role-grants': GRANTS, 'role-entity-access': LEVELS });
    const page = await openInTest(AccessLevelsComponent);
    await page.press('[data-change="account"]');
    expect(page.find<HTMLButtonElement>('[data-save]').disabled).toBe(true);
    await page.type('[data-operation="see"] [data-level]', '3', 'change');
    await page.type('[data-operation="add"] [data-level]', 'like', 'change');
    await page.type('[data-operation="change"] [data-level]', 'no', 'change');
    await page.press('[data-save]');
    expect(sent).toEqual([
      ['post', 'role-grants', { role_id: 'r1', privilege_key: 'account.create' }],
      ['delete', 'role-grants/g2'],
      ['post', 'role-entity-access', { ...openLevels(), role_id: 'r1', entity: 'account', read_access_level: 3, write_access_level: 0, write_owner_visible: true }],
    ]);
    expect(page.text('[data-done]')).toContain('rights.saved');
  });

  it('keeps the panel open and says why when the server refuses', async () => {
    securityPage({ 'role-grants': GRANTS, 'role-entity-access': LEVELS }, { refuse: 'role-entity-access' });
    const page = await openInTest(AccessLevelsComponent);
    await page.press('[data-change="account"]');
    await page.type('[data-operation="see"] [data-level]', '1', 'change');
    await page.press('[data-save]');
    expect(page.text('[role="alert"]')).toContain('words for the error');
    expect(page.has('[data-operation="see"]')).toBe(true);
  });
});
