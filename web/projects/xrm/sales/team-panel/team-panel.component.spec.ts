import { EntityService } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { type AdminPageOptions, adminPage } from '../../testing/admin';
import { testChoice } from '../../testing/list';
import { openInTest } from '../../testing/page';
import { TeamPanelComponent } from './team-panel.component';

const MEMBERS = [
  { id: 'm1', user_ref: 'u1', team_role_ref: 'r1', access_level: 'edit' },
  { id: 'm2', user_ref: null, partner_contact_ref: 'c7', team_role_ref: 'r2', access_level: 'read' },
];
const ROLES = [{ id: 'r1', name: 'Owner' }, { id: 'r2', name: 'Sales engineer' }];

async function open(answers: Record<string, unknown> = {}, options: AdminPageOptions = {}, on = true) {
  const kit = adminPage('/api/v1/', {
    features: { flags: { 'sales.deal_teams': on } }, opportunity_team_member: { items: MEMBERS }, sales_team_role: { items: ROLES }, ...answers,
  }, { ...options, providers: [{ provide: EntityService, useValue: { getSchema: () => of({ fields: [testChoice('team_role', ['account_manager', 'support'])] }) } }] });
  return { ...kit, ...await openInTest(TeamPanelComponent, { recordId: 'o1' }) };
}

describe('the team of a deal (D7-T7)', () => {
  it('names the people, their roles and what they may do', async () => {
    const page = await open();
    expect(page.rows('team')).toHaveLength(2);
    expect(page.rows('team')[0]).toContain('name of c7Sales engineerxrm.sales.team.accessPortal');
    expect(page.rows('team')[1]).toContain('Ownerxrm.sales.team.accessEdit');
  });

  it('adds somebody found by name', async () => {
    const page = await open();
    await page.press('[data-testid="team-add"]');
    expect(page.find<HTMLButtonElement>('[data-testid="team-save"]').disabled).toBe(true);
    page.part(RecordPickerComponent, 'base-modal').value.set('u2');
    await page.type('[data-testid="team-role"]', 'r2', 'change');
    await page.press('[data-access="edit"]');
    await page.press('[data-testid="team-save"]');
    expect(page.sent.at(-1)).toEqual(['post', 'sales/opportunities/o1/team', { user_ref: 'u2', team_role_ref: 'r2', access_level: 'edit' }]);
    expect(page.text('[data-done]')).toContain('name of u2');
    expect(page.has('[data-testid="team-dialog"]')).toBe(false);
  });

  it('says in words when somebody’s roles do not allow the access', async () => {
    const page = await open({ 'patch sales/opportunities/o1/team/m1': throwError(() => apiErrorOf(422, { error: 'validation_error', message: 'access_above_role: the member’s roles do not hold opportunity.update' }, null)) });
    await page.press('tbody tr:last-child base-menu button');
    await page.press('tbody tr:last-child [data-change]');
    await page.press('[data-testid="team-save"]');
    expect(page.sent.at(-1)).toEqual(['patch', 'sales/opportunities/o1/team/m1', { team_role_ref: 'r1', access_level: 'edit' }]);
    expect(page.has('[data-testid="team-dialog"] [data-failed]')).toBe(true);
  });

  it('asks before taking somebody off, and copies the account’s people by role', async () => {
    const page = await open({ 'post sales/opportunities/o1/team/copy-account-team': { added: 2, skipped: 1 } });
    await page.press('tbody tr:last-child base-menu button');
    page.confirm.mockResolvedValueOnce(false);
    await page.press('[data-remove]');
    expect(page.sent).toEqual([]);
    await page.press('[data-testid="team-copy"]');
    await page.press('[data-role="support"]');
    await page.press('[data-testid="team-copy-go"]');
    expect(page.sent.at(-1)).toEqual(['post', 'sales/opportunities/o1/team/copy-account-team', { roles: ['support'] }]);
    expect(page.text('[data-done]')).toBe('xrm.sales.team.copied 2 xrm.sales.team.leftOut 1');
  });

  it('only shows the team to whoever may not change the deal', async () => {
    const reader = await open({}, { holds: () => false });
    expect(reader.has('[data-testid="team-add"]') || reader.has('base-menu')).toBe(false);
  });

  it('says when teams are switched off', async () => {
    expect((await open({}, {}, false)).has('[data-testid="team-panel-off"]')).toBe(true);
  });
});
