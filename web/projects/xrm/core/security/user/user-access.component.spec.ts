import { TestBed } from '@angular/core/testing';
import { ImpersonationService } from '@attome/base';
import { LinkedListComponent, RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { securityPage } from '../../../testing/security';
import { UserAccessComponent } from './user-access.component';

const access = (over: object = {}, effective: object = {}) => ({
  user_id: 'u1', user_email: 'maha@example.com', is_active: true,
  configured: { direct_roles: [{ id: 'r1', name: 'Sales' }], organizations: [{ id: 'o1', name: 'Riyadh' }], teams: [{ id: 't1', name: 'Key accounts', roles: [{ id: 'r2', name: 'Support' }] }], position: { id: 'p1', name: 'Manager' } },
  effective: { is_admin: false, privileges: ['account.read', 'account.update', 'invoice.issue'], team_ids: ['t1'], accessible_org_ids: ['o1'], subordinate_user_ids: [], position_hierarchy_enabled: false, ...effective },
  ...over,
});
const at = (preview: object) => ({ 'users/u1/effective-access': preview });

describe('what one person may do', () => {
  it('asks for a person first', async () => {
    securityPage(at(access()));
    const page = await openInTest(UserAccessComponent);
    expect(page.text('base-message')).toContain('userAccess.nobody');
    page.part(RecordPickerComponent, '.filter-bar').value.set('u1');
    await page.settle();
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'u1' } }));
  });

  it('shows the roles with where they come from, and what they add up to', async () => {
    securityPage(at(access()));
    const page = await openInTest(UserAccessComponent, { id: 'u1' });
    const roles = page.rows('person-roles');
    expect(roles).toHaveLength(2);
    expect(roles.find(text => text.includes('Sales'))).toContain('userAccess.directly');
    expect(roles.find(text => text.includes('Support'))).toContain('userAccess.through Key accounts');
    // Only a role of their own can be taken away here.
    expect(page.page.querySelectorAll('[data-testid="person-roles"] [data-take]')).toHaveLength(1);
    const rights = page.rows('may-do');
    expect(rights).toHaveLength(2);
    expect(rights.join(' ')).toMatch(/rights\.may\.read.*rights\.may\.update/);
  });

  it('says that an administrator may do everything instead of listing it', async () => {
    securityPage(at(access({}, { is_admin: true })));
    const page = await openInTest(UserAccessComponent, { id: 'u1' });
    expect(page.has('[data-everything]')).toBe(true);
    expect(page.has('[data-testid="person-rights"]')).toBe(false);
  });

  it('gives and takes a role after a fresh sign-in check', async () => {
    const { sent, stepUp } = securityPage({ ...at(access()), 'post users/u1/roles': { id: 'x', user_id: 'u1', role_id: 'r2', role_name: 'Support', approval_pending: false } });
    const page = await openInTest(UserAccessComponent, { id: 'u1' });
    await page.press('[data-give-role]');
    page.part(RecordPickerComponent, 'xrm-give-role').value.set('r2');
    await page.settle();
    await page.submit('#give-role');
    await page.press('[data-take="r1"]');
    expect(sent).toEqual([['post', 'users/u1/roles', { role_id: 'r2', reason: null, valid_until: null }], ['delete', 'users/u1/roles/r1']]);
    expect(stepUp).toHaveBeenCalledTimes(2);
  });

  it('puts the person into an organization, and takes them out', async () => {
    const { sent } = securityPage(at(access()));
    const page = await openInTest(UserAccessComponent, { id: 'u1' });
    const list = page.part(LinkedListComponent);
    list.add.emit(['o2']);
    await page.settle();
    list.remove.emit({ id: 'o1', name: 'Riyadh' });
    await page.settle();
    expect(sent).toEqual([['post', 'organizations/o2/members', { user_email: 'maha@example.com' }], ['delete', 'organizations/o1/members/u1']]);
  });

  it('works in their name only with a reason, and never for an account that is off', async () => {
    const { stepUp } = securityPage(at(access()));
    const start = vi.fn(() => of(undefined));
    TestBed.overrideProvider(ImpersonationService, { useValue: { start } });
    const page = await openInTest(UserAccessComponent, { id: 'u1' });
    await page.press('[data-view-as]');
    await page.submit('#work-as');
    expect(start).not.toHaveBeenCalled();
    await page.type('[data-reason]', ' Ticket 12 ');
    await page.submit('#work-as');
    expect(start).toHaveBeenCalledWith('u1', 'view', 'Ticket 12', 'name of u1');
    expect(stepUp).toHaveBeenCalledWith('impersonation', expect.anything());
    expect(page.goTo).toHaveBeenCalledWith('/xrm');
  });

  it('offers nothing of that for an account that is switched off', async () => {
    securityPage(at(access({ is_active: false })));
    const page = await openInTest(UserAccessComponent, { id: 'u1' });
    expect(page.has('[data-view-as]')).toBe(false);
  });
});
