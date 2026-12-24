import { TestBed } from '@angular/core/testing';
import { apiErrorOf } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { EntityService } from '@attome/xrm/core/entity/data';
import { LinkedListComponent } from '@attome/xrm/core/entity/pickers';
import { JoinedRecordsComponent } from '@attome/xrm/core/entity/tabs';
import { of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { adminPage } from '../../../../../../testing/admin';
import { openInTest } from '../../../../../../testing/page';
import { AccountAccessComponent } from './account-access.component';
import { AccountStatusComponent } from './account-status.component';

const ACCESS = {
  user_id: 'u1', user_email: 'ada@example.com', is_active: true,
  configured: { direct_roles: [{ id: 'r1', name: 'Sales' }], teams: [], position: null, organizations: [] },
  effective: { is_admin: false, privileges: ['lead.read', 'lead.update'], team_ids: [], accessible_org_ids: [], position_hierarchy_enabled: false, subordinate_user_ids: [] },
};
/** The teams and the permissions of their own are records; there are none here. */
const records = { provide: EntityService, useValue: { getSchema: () => of({ allowed_actions: ['create'], fields: [] }), list: () => of({ data: [] }) } };
const stand = (answers: Record<string, unknown> = {}) => adminPage('/api/v1/admin/security/users/', { 'u1/effective-access': ACCESS, ...answers }, { providers: [records] });

describe('what an account may do', () => {
  const open = (lastLogin: string | null = null) => openInTest(AccountAccessComponent, { userId: 'u1', lastLogin });

  it('names its roles, and says what everything adds up to', async () => {
    stand();
    const page = await open('2026-09-01T08:00:00Z');
    expect(page.text('[data-roles]')).toContain('Sales');
    expect(page.rows('may-do')[0]).toContain('rights.may.read and rights.may.update');
    expect(page.text('[data-last-sign-in]')).toContain('1 Sept 2026');
  });

  it('reads again what it adds up to when a team was added', async () => {
    const { all } = stand();
    const page = await open();
    all['u1/effective-access'] = { ...ACCESS, effective: { ...ACCESS.effective, privileges: ['ops.read'] } };
    page.part(JoinedRecordsComponent, '[aria-labelledby="account-teams"]').changed.emit();
    await page.settle();
    expect(page.rows('may-do')[0]).toContain('privileges.own.ops_read');
  });

  it('gives roles after a fresh sign-in check, and says when somebody else must agree', async () => {
    const { all, sent, stepUp } = stand({ 'post u1/roles': { approval_pending: false } });
    const page = await open();
    page.part(LinkedListComponent, '[data-roles]').add.emit(['r2', 'r3']);
    await page.settle();
    expect(sent).toEqual([['post', 'u1/roles', { role_id: 'r2' }], ['post', 'u1/roles', { role_id: 'r3' }]]);
    expect(stepUp).toHaveBeenCalledWith('role_change', expect.anything());
    expect(page.text('[data-done]')).toContain('userForm.access.given 2');
    all['post u1/roles'] = { approval_pending: true };
    page.part(LinkedListComponent, '[data-roles]').add.emit(['r4']);
    await page.settle();
    expect(page.text('[data-done]')).toContain('giveRole.waits');
  });

  it('takes a role away only when asked for', async () => {
    const { confirm, sent } = stand();
    const page = await open();
    confirm.mockResolvedValueOnce(false);
    await page.press('[data-roles] [data-linked="r1"] button');
    expect(sent).toEqual([]);
    await page.press('[data-roles] [data-linked="r1"] button');
    expect(sent).toEqual([['delete', 'u1/roles/r1']]);
    expect(page.text('[data-done]')).toContain('rolePeople.taken name of u1');
  });

  it('resets two-step sign-in, or says that there was none', async () => {
    const { all, stepUp } = stand({ 'post u1/mfa/reset': {} });
    const page = await open();
    await page.press('[data-reset]');
    expect(stepUp).toHaveBeenCalledWith('admin_mfa_reset', expect.anything());
    expect(page.text('[data-done]')).toContain('userForm.access.wasReset');
    all['post u1/mfa/reset'] = throwError(() => apiErrorOf(404, { error: 'not_found', message: 'none' }, null));
    await page.press('[data-reset]');
    expect(page.text('[data-done]')).toContain('userForm.access.nothingToReset');
    expect(page.has('[data-failed]')).toBe(false);
  });
});

describe('whether an account can be used', () => {
  const open = (active: boolean, userId = 'u1') => openInTest(AccountStatusComponent, { userId, active });

  it('is switched off for good reasons only: signed out everywhere, after a question', async () => {
    const { confirm, sent } = stand();
    const page = await open(true);
    confirm.mockResolvedValueOnce(false);
    await page.press('[data-toggle]');
    expect(sent).toEqual([]);
    await page.press('[data-toggle]');
    expect(sent).toEqual([['post', 'u1/disable', {}]]);
    expect(page.fixture.componentInstance.active()).toBe(false);
    expect(page.text('[data-status]')).toContain('usersList.off');
    await page.press('[data-toggle]');
    expect(sent.at(-1)).toEqual(['post', 'u1/enable', {}]);
    expect(TestBed.inject(DialogService).confirm).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'userForm.status.onAsk' }));
  });

  it('stays off when the server refuses, and never goes off for oneself', async () => {
    adminPage('/api/v1/admin/security/users/', {}, { refuse: 'u1/enable' });
    const page = await open(false);
    await page.press('[data-toggle]');
    expect(page.has('[data-failed]')).toBe(true);
    expect(page.fixture.componentInstance.active()).toBe(false);
    // The person signed in here is u-9.
    await page.give({ userId: 'u-9', active: true });
    expect(page.find<HTMLButtonElement>('[data-toggle]').disabled).toBe(true);
    expect(page.has('[data-mine]')).toBe(true);
  });
});
