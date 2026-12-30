import { PeoplePickerComponent } from '@attome/xrm/core/entity/pickers';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../../testing/page';
import { securityPage } from '../../../testing/security';
import { PermissionSetsComponent } from './permission-sets.component';
import { RoleConflictsComponent } from './role-conflicts.component';
import { RoleTemplatesComponent } from './role-templates.component';

const SETS = ['security.permission_sets'];
const SET = { id: 'ps1', name: 'Exporter', name_ar: 'مصدّر', description: 'May export', owner_layer: 'project', row_version: 3, privileges: ['account.read', 'invoice.issue'], entity_access: [{ entity: 'account', read_access_level: 2, write_access_level: 3, delete_access_level: 3, create_access_level: null, assign_access_level: null, share_access_level: null, export_access_level: 2, bulk_access_level: 0 }] };
const HOLDER = { id: 'a1', user_id: 'u1', team_id: null, ends_at: null, reason: null, created_at: '2026-12-01T00:00:00Z' };
const ANSWERS = { 'permission-sets': [SET], 'permission-sets/ps1': SET, 'permission-set-assignments/ps1': [HOLDER] };

describe('permission sets', () => {
  it('say what they are good for while they are switched off, and turn on for everybody', async () => {
    const { flags } = securityPage(ANSWERS);
    flags.listAdmin = () => of({ items: [{ key: SETS[0], policy: { deployment: false, percentage: 10, user_overrides: {} } }] });
    const page = await openInTest(PermissionSetsComponent);
    expect(page.text('xrm-switched-off')).toContain('permissionSets.offTitle');
    await page.press('[data-turn-on]');
    expect(flags.putAdmin).toHaveBeenCalledWith(SETS[0], { deployment: true, percentage: null, user_overrides: {} });
    expect(flags.refresh).toHaveBeenCalled();
  });

  it('do not claim to be switched off while nobody knows', async () => {
    const { flags } = securityPage(ANSWERS);
    flags.known.set(false);
    const page = await openInTest(PermissionSetsComponent);
    expect(page.has('[data-testid="message-loading"]')).toBe(true);
    flags.problem.set({ kind: 'internal' });
    await page.settle();
    expect(page.has('[data-testid="message-error"]')).toBe(true);
    expect(page.has('[data-turn-on]')).toBe(false);
    flags.ensureLoaded.mockClear();
    await page.press('[data-testid="try-again"]');
    expect(flags.ensureLoaded).toHaveBeenCalledOnce();
  });

  it('leave turning it on to whoever may', async () => {
    securityPage(ANSWERS, { holds: () => false });
    const page = await openInTest(PermissionSetsComponent);
    expect(page.has('[data-turn-on]')).toBe(false);
    expect(page.text('xrm-switched-off')).toContain('switchedOff.ask');
  });

  it('are listed, and a new one opens to be filled', async () => {
    const { sent } = securityPage({ ...ANSWERS, 'post permission-sets': { ...SET, id: 'ps2' } }, { features: SETS });
    const page = await openInTest(PermissionSetsComponent);
    expect(page.rows('permission-sets')[0]).toContain('Exporter');
    await page.press('[data-new-set]');
    page.find<HTMLInputElement>('[data-name]').value = 'Night shift';
    await page.submit('#new-set');
    expect(sent).toEqual([['post', 'permission-sets', { name: 'Night shift', name_ar: null, description: null }]]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'ps2' } }));
  });

  it('keep levels without a word about a person’s own records, and never offer full administration', async () => {
    const { sent } = securityPage(ANSWERS, { features: SETS });
    const page = await openInTest(PermissionSetsComponent, { id: 'ps1' });
    await page.press('[data-change="account"]');
    expect(page.has('[data-own]')).toBe(false);
    await page.type('[data-operation="see"] [data-level]', '3', 'change');
    await page.press('[data-save]');
    expect(sent).toHaveLength(1);
    expect(sent[0].slice(0, 2)).toEqual(['post', 'permission-sets/ps1/entity-access']);
    expect(sent[0][2]).toMatchObject({ entity: 'account', read_access_level: 3, export_access_level: 2 });
    expect(Object.keys(sent[0][2] as object).filter(key => key.includes('owner'))).toEqual([]);
    await page.give({ tab: 'other' });
    expect(page.has('[data-right="system.admin"]')).toBe(false);
    await page.press('[data-right="invoice.issue"]');
    expect(sent[1]).toEqual(['delete', 'permission-sets/ps1/privileges/invoice.issue']);
  });

  it('are given to teams as well as people, and taken away again', async () => {
    const { sent } = securityPage(ANSWERS, { features: [...SETS, 'security.grant_end_dates'] });
    const page = await openInTest(PermissionSetsComponent, { id: 'ps1', tab: 'people' });
    expect(page.rows('set-holders')[0]).toContain('name of u1');
    await page.press('[data-give-set]');
    await page.press('[data-to="teams"]');
    page.part(PeoplePickerComponent, 'xrm-give-set').ids.set(['t1', 't2']);
    await page.type('[data-until]', '2027-01-31', 'change');
    await page.submit('#give-set');
    await page.press('[data-take="a1"]');
    const about = { ends_at: '2027-02-01T00:00:00.000Z', reason: null };
    expect(sent).toEqual([
      ['post', 'permission-set-assignments/ps1', { ...about, team_id: 't1' }], ['post', 'permission-set-assignments/ps1', { ...about, team_id: 't2' }],
      ['delete', 'permission-set-assignments/ps1/a1'],
    ]);
  });

  it('are gone from the list once deleted', async () => {
    const { sent } = securityPage(ANSWERS, { features: SETS });
    const page = await openInTest(PermissionSetsComponent, { id: 'ps1' });
    await page.press('base-menu button');
    await page.press('[data-delete]');
    expect(sent).toEqual([['delete', 'permission-sets/ps1']]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: {} }));
  });
});

const RULE = { id: 'cr1', left_kind: 'role', left_ref: 'r1', right_kind: 'role', right_ref: 'r2', mode: 'refuse', reason: 'Four eyes', owner_layer: 'project', row_version: 1 };
const CONFLICTS = { 'role-conflicts/rules': [RULE], 'role-conflicts/current': [{ rule_id: 'cr1', user_id: 'u1' }], 'permission-sets': [SET] };

describe('role conflicts', () => {
  it('name both sides, and who has both today', async () => {
    const { sent, confirm } = securityPage(CONFLICTS, { features: ['security.role_conflicts'] });
    const page = await openInTest(RoleConflictsComponent);
    expect(page.rows('conflict-rules')[0]).toMatch(/Sales.*Support.*Four eyes/);
    expect(page.rows('conflicts-today')[0]).toContain('name of u1');
    await page.press('[data-delete="cr1"]');
    expect(confirm.mock.calls[0][0].message).toBe('roleConflicts.deleteAsk Sales Support');
    expect(sent).toEqual([['delete', 'role-conflicts/rules/cr1']]);
  });

  it('are made of two different things, with a reason', async () => {
    const { sent } = securityPage(CONFLICTS, { features: ['security.role_conflicts'] });
    const page = await openInTest(RoleConflictsComponent);
    await page.press('[data-new-rule]');
    await page.choose('conflict-left', 'r1');
    await page.choose('conflict-right', 'r1');
    expect(page.text('[role="alert"]')).toContain('roleConflicts.sameTwice');
    expect(page.find<HTMLButtonElement>('[data-create]').disabled).toBe(true);
    await page.choose('conflict-right', 'r2');
    page.find<HTMLTextAreaElement>('[data-reason]').value = 'Four eyes';
    await page.submit('#new-conflict');
    expect(sent).toEqual([['post', 'role-conflicts/rules', { left_kind: 'role', left_ref: 'r1', right_kind: 'role', right_ref: 'r2', mode: 'refuse', reason: 'Four eyes' }]]);
    expect(page.text('[data-done]')).toContain('roleConflicts.created');
  });
});

const TEMPLATE = { key: 'sales_rep', module: 'crm', name: 'Sales rep', name_ar: 'مندوب مبيعات', description: 'Works with customers', privileges: ['account.read', 'invoice.issue'], entity_access: [] };

describe('role templates', () => {
  it('show what a role would get, and make one of it', async () => {
    const { sent } = securityPage({ 'role-templates': [TEMPLATE], 'post role-templates/sales_rep/install': { role_id: 'r9', name: 'Reps', skipped: ['privilege invoice.issue', 'entity lead'] } });
    const page = await openInTest(RoleTemplatesComponent);
    expect(page.rows('role-templates')[0]).toContain('Works with customers');
    await page.press('[data-install="sales_rep"]');
    expect(page.has('xrm-template-rights')).toBe(true);
    page.find<HTMLInputElement>('[data-name]').value = 'Reps';
    await page.submit('#install-template');
    expect(sent).toEqual([['post', 'role-templates/sales_rep/install', { name: 'Reps' }]]);
    expect(page.text('[data-made]')).toContain('roleTemplates.skipped');
    expect(page.find<HTMLAnchorElement>('[data-made] a').getAttribute('href')).toBe('/xrm/entity/role/form?id=r9');
  });
});
