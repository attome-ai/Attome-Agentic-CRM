import { RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../../testing/page';
import { securityPage } from '../../../testing/security';
import { RecordSharesComponent } from './record-shares.component';

const SHARE = { id: 'sh1', entity: 'account', record_id: 'rec1', principal_type: 'user', principal_id: 'u1', capability: 'view', granted_by: 'u-9', granted_at: '2026-12-20T08:00:00Z' };
const ANSWERS = { 'record-shares': [SHARE, { ...SHARE, id: 'sh2', principal_type: 'team', principal_id: 't1', capability: 'deny' }], 'entity-default-shares': [] };

describe('record shares', () => {
  it('asks for a record type and a record first', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(RecordSharesComponent);
    expect(page.text('base-message')).toContain('recordShares.chooseRecord');
    page.part(TypePickerComponent).value.set('account');
    await page.settle();
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { entity: 'account', record: null } }));
  });

  it('shows who may do what with a record, and takes it away again', async () => {
    const { sent, confirm } = securityPage(ANSWERS);
    const page = await openInTest(RecordSharesComponent, { entity: 'account', record: 'rec1' });
    const rows = page.rows('shares');
    expect(rows[0]).toMatch(/name of u1.*recordShares\.person.*recordShares\.capability\.view/);
    expect(rows[1]).toMatch(/name of t1.*recordShares\.team.*recordShares\.capability\.deny/);
    await page.press('[data-take="sh2"]');
    expect(confirm.mock.calls[0][0].message).toBe('recordShares.takeDenyAsk name of t1');
    expect(sent[0][0]).toBe('delete');
    expect(sent[0][1]).toContain('sh2');
  });

  it('shares with a person by their email, and keeps a team away', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(RecordSharesComponent, { entity: 'account', record: 'rec1' });
    await page.press('[data-open-share]');
    expect(page.find<HTMLButtonElement>('[data-share]').disabled).toBe(true);
    page.part(RecordPickerComponent, 'xrm-share-dialog').chosen.emit({ value: 'u2', label: 'Omar', note: 'omar@example.com' });
    await page.settle();
    await page.submit('#share');
    expect(sent[0][2]).toEqual({ entity: 'account', capability: 'view', user_email: 'omar@example.com', record_id: 'rec1' });
    await page.press('[data-open-share]');
    await page.press('[data-kind="team"]');
    page.part(RecordPickerComponent, 'xrm-share-dialog').chosen.emit({ value: 't1', label: 'Key accounts', note: null as unknown as string });
    await page.type('input[name="share-may"][value="deny"]', 'deny', 'change');
    await page.submit('#share');
    expect(sent[1][2]).toEqual({ entity: 'account', capability: 'deny', team_name: 'Key accounts', record_id: 'rec1' });
  });

  it('warns that a share on a whole type is about every record', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(RecordSharesComponent, { tab: 'type', entity: 'account' });
    expect(page.has('[data-open-hand-over]')).toBe(false);
    await page.press('[data-open-share]');
    expect(page.text('#share')).toContain('recordShares.everyRecord');
    page.part(RecordPickerComponent, 'xrm-share-dialog').chosen.emit({ value: 'u2', label: 'omar@example.com', note: null as unknown as string });
    await page.settle();
    await page.submit('#share');
    expect(sent).toEqual([['post', 'entity-default-shares', { entity: 'account', capability: 'view', user_email: 'omar@example.com' }]]);
  });

  it('gives a record another owner', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(RecordSharesComponent, { entity: 'account', record: 'rec1' });
    await page.press('[data-open-hand-over]');
    page.part(RecordPickerComponent, 'xrm-hand-over').chosen.emit({ value: 'u2', label: 'Omar', note: 'omar@example.com' });
    await page.settle();
    await page.submit('#hand-over');
    expect(sent[0][2]).toEqual({ entity: 'account', record_id: 'rec1', user_email: 'omar@example.com' });
    expect(page.text('[data-done]')).toContain('recordShares.handed');
  });
});
