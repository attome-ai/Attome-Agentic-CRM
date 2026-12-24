import { TestBed } from '@angular/core/testing';
import { UnsavedWork } from '@attome/base';
import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../../testing/page';
import { ROLES, securityPage } from '../../../testing/security';
import { openLevels } from '../rights/levels';
import { RoleFormComponent } from './role-form.component';

const grant = (id: string, key: string, conditions = 0) => ({ id, role_id: 'r1', role_name: 'Sales', privilege_key: key, privilege_name: null, condition_count: conditions, owner_layer: 'project' });
const POLICY = {
  role_id: 'r1', is_admin_role: true, mfa_mode: 'required', mfa_factors: ['passkey', 'totp', 'sms'], mfa_grace_days: 7, remember_device_days: 0,
  phishing_resistant_only: false, passkey_sign_in: true, sso_only: false, row_version: 4,
};
const ANSWERS = {
  'role-grants': [grant('g1', 'account.read'), grant('g2', 'invoice.issue')], 'role-entity-access': [{ id: 'l1', role_id: 'r1', entity: 'account', ...openLevels(), read_access_level: 2 }],
  'roles/r1/users': [{ id: 'ru1', user_id: 'u1', user_name: 'Maha', email: 'maha@example.com', granted_on: '2026-12-01T00:00:00Z' }], 'roles/r1/auth-policy': POLICY,
};

describe('a role', () => {
  it('opens with what it may do with records', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(RoleFormComponent, { id: 'r1' });
    expect(page.text('h1')).toContain('Sales');
    expect(page.rows('record-rights')).toHaveLength(1);
    expect(page.rows('record-rights')[0]).toContain('rights.level.2');
  });

  it('is made with a name, and then opened to be given its rights', async () => {
    const { sent } = securityPage({ ...ANSWERS, 'post roles': { ...ROLES[0], id: 'r3', name: 'Buyers' } });
    const page = await openInTest(RoleFormComponent);
    expect(page.has('[role="tab"]')).toBe(false);
    await page.type('[data-name]', ' Buyers ');
    await page.submit('form');
    expect(sent).toEqual([['post', 'roles', { name: 'Buyers', description: null }]]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'r3' } }));
  });

  it('gives and takes a permission that is about no record, once the server agreed', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(RoleFormComponent, { id: 'r1', tab: 'other' });
    const names = page.rows('other-rights');
    expect(names).toHaveLength(2);
    expect(page.find<HTMLInputElement>('[data-right="invoice.issue"]').checked).toBe(true);
    await page.press('[data-right="system.admin"]');
    await page.press('[data-right="invoice.issue"]');
    expect(sent).toEqual([['post', 'role-grants', { role_id: 'r1', privilege_key: 'system.admin' }], ['delete', 'role-grants/g2']]);
    // Nothing was read again that says otherwise.
    expect(page.find<HTMLInputElement>('[data-right="system.admin"]').checked).toBe(false);
  });

  it('lists the people who have it, gives it to more, and takes it away, each after a fresh sign-in check', async () => {
    const { sent, stepUp, confirm } = securityPage({ ...ANSWERS, 'post users/u2/roles': { id: 'x', user_id: 'u2', role_id: 'r1', role_name: 'Sales', approval_pending: false } });
    const page = await openInTest(RoleFormComponent, { id: 'r1', tab: 'people' });
    expect(page.rows('role-people')[0]).toContain('Maha');
    await page.press('[data-give-role]');
    page.part(PeoplePickerComponent, 'xrm-give-role').ids.set(['u2']);
    await page.settle();
    await page.submit('#give-role');
    expect(sent[0]).toEqual(['post', 'users/u2/roles', { role_id: 'r1', reason: null, valid_until: null }]);
    expect(page.text('[data-done]')).toContain('giveRole.done');
    await page.press('[data-take="u1"]');
    expect(confirm.mock.calls[0][0].message).toBe('rolePeople.takeAsk Maha Sales');
    expect(sent[1]).toEqual(['delete', 'users/u1/roles/r1']);
    expect(stepUp.mock.calls.map(([what]) => what)).toEqual(['role_change', 'role_change']);
  });

  it('says that a second administrator has to agree when one has to', async () => {
    securityPage({ ...ANSWERS, 'post users/u2/roles': { id: null, user_id: 'u2', role_id: 'r1', role_name: null, approval_pending: true } });
    const page = await openInTest(RoleFormComponent, { id: 'r1', tab: 'people' });
    await page.press('[data-give-role]');
    page.part(PeoplePickerComponent, 'xrm-give-role').ids.set(['u2']);
    await page.settle();
    await page.submit('#give-role');
    expect(page.text('[data-done]')).toContain('giveRole.waits');
  });

  it('never offers an administrator a code that is sent to them, and keeps at least one second step', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(RoleFormComponent, { id: 'r1', tab: 'sign-in' });
    expect(page.find<HTMLInputElement>('[data-factor="sms"] input').disabled).toBe(true);
    expect(page.find<HTMLInputElement>('[data-factor="sms"] input').checked).toBe(false);
    expect(page.find<HTMLButtonElement>('[data-testid="mfa-save"]').disabled).toBe(true);
    await page.press('[data-factor="passkey"] input');
    await page.press('[data-factor="totp"] input');
    await page.submit('xrm-role-sign-in form');
    expect(sent).toEqual([]);
    expect(page.text('[data-failed]')).toContain('roleForm.mfa.noFactor');
    await page.press('[data-factor="passkey"] input');
    await page.submit('xrm-role-sign-in form');
    expect(sent[0]).toEqual(['put', 'roles/r1/auth-policy', {
      sso_only: false, mfa_mode: 'required', mfa_factors: ['passkey'], mfa_grace_days: 7, remember_device_days: 0, phishing_resistant_only: false, passkey_sign_in: true,
    }]);
  });

  it('has nothing to lose once a new name is saved', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(RoleFormComponent, { id: 'r1', tab: 'about' });
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.any()).toBe(false);
    await page.type('[data-name]', 'Sales team');
    expect(unsaved.any()).toBe(true);
    await page.submit('form');
    expect(sent).toEqual([['patch', 'roles/r1', { name: 'Sales team', description: 'Sells' }]]);
    expect(page.find<HTMLButtonElement>('form [data-save]').disabled).toBe(true);
  });
});
