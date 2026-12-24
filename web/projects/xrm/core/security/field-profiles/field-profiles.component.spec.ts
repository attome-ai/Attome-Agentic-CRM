import { FieldPickerComponent, RecordPickerComponent, TypePickerComponent } from '@attome/xrm/core/entity/pickers';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../../testing/page';
import { securityPage } from '../../../testing/security';
import { FieldSecurityProfilesComponent } from './field-profiles.component';
import { shownAs } from './field-right.component';

const PROFILE = { id: 'fp1', name: 'Payroll', description: 'Who pays', owner_layer: 'project' };
const field = (name: string, over: object = {}) => ({ id: `f-${name}`, entity_logicalname: 'account', field_logicalname: name, can_read: true, can_update: false, mask_format: null, read_condition: null, owner_layer: 'project', ...over });
const ANSWERS = {
  'field-profiles': [PROFILE],
  'field-profiles/fp1/fields': [field('salary', { can_update: true }), field('iban', { mask_format: 'last4' }), field('note', { can_read: false }), field('bonus', { read_condition: 'region == "gcc"' })],
};

describe('field profiles', () => {
  it('open one after the other, and a new one opens to be filled', async () => {
    const { sent } = securityPage({ ...ANSWERS, 'post field-profiles': { ...PROFILE, id: 'fp2' } });
    const page = await openInTest(FieldSecurityProfilesComponent);
    expect(page.rows('field-profiles')[0]).toContain('Who pays');
    await page.press('[data-new-profile]');
    page.find<HTMLInputElement>('[data-name]').value = 'Doctors';
    await page.submit('#new-profile');
    expect(sent).toEqual([['post', 'field-profiles', { name: 'Doctors', description: undefined }]]);
    expect(page.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { id: 'fp2' } }));
  });

  it('list the fields they open with how much of each is shown', async () => {
    securityPage(ANSWERS);
    const page = await openInTest(FieldSecurityProfilesComponent, { id: 'fp1' });
    const rows = page.rows('profile-fields');
    // A right that was taken away is stored as "neither", and is no line here.
    expect(rows).toHaveLength(3);
    expect(rows.join(' ')).toMatch(/fieldProfiles\.as\.full.*fieldProfiles\.as\.last4.*fieldProfiles\.as\.some/);
  });

  it('call a value that is covered completely what it is', () => {
    expect(shownAs({ mask_format: 'full', read_condition: null })).toBe('hidden');
    expect(shownAs({ mask_format: null, read_condition: null })).toBe('full');
    expect(shownAs({ mask_format: null, read_condition: 'region == "gcc"' })).toBe('some');
  });

  it('let a field be changed only when it is shown in full', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(FieldSecurityProfilesComponent, { id: 'fp1' });
    await page.press('[data-add-field]');
    page.part(TypePickerComponent, 'xrm-field-right').value.set('account');
    await page.settle();
    page.part(FieldPickerComponent, 'xrm-field-right').value.set('salary');
    await page.settle();
    await page.press('input[data-change]');
    await page.submit('#field-right');
    await page.press('[data-change="iban"]');
    await page.type('[data-shown]', 'hidden', 'change');
    expect(page.find<HTMLInputElement>('input[data-change]').disabled).toBe(true);
    await page.submit('#field-right');
    const about = { entity_logicalname: 'account', can_read: true };
    expect(sent).toEqual([
      ['post', 'field-profiles/fp1/fields', { ...about, field_logicalname: 'salary', can_update: true, mask_format: null, read_condition: null }],
      ['post', 'field-profiles/fp1/fields', { ...about, field_logicalname: 'iban', can_update: false, mask_format: 'full', read_condition: null }],
    ]);
  });

  it('show a field only on some records when a rule says which', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(FieldSecurityProfilesComponent, { id: 'fp1' });
    await page.press('[data-change="salary"]');
    await page.type('[data-shown]', 'some', 'change');
    await page.submit('#field-right');
    expect(sent).toEqual([]);
    await page.type('[data-rule]', ' region == "gcc" ');
    await page.submit('#field-right');
    expect(sent[0][2]).toMatchObject({ can_update: false, mask_format: null, read_condition: 'region == "gcc"' });
  });

  it('hide a field again by allowing neither', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(FieldSecurityProfilesComponent, { id: 'fp1' });
    await page.press('[data-close="salary"]');
    expect(sent).toEqual([['post', 'field-profiles/fp1/fields', { entity_logicalname: 'account', field_logicalname: 'salary', can_read: false, can_update: false }]]);
  });

  it('are given to a role and taken away from one', async () => {
    const { sent } = securityPage(ANSWERS);
    const page = await openInTest(FieldSecurityProfilesComponent, { id: 'fp1', tab: 'roles' });
    expect(page.find<HTMLButtonElement>('[data-give]').disabled).toBe(true);
    page.part(RecordPickerComponent, 'xrm-profile-roles').chosen.emit({ value: 'r1', label: 'Sales' });
    await page.settle();
    await page.press('[data-give]');
    await page.press('[data-take]');
    expect(sent).toEqual([['post', 'field-profiles/fp1/assignments', { role_id: 'r1' }], ['delete', 'field-profiles/fp1/assignments/r1']]);
  });
});
