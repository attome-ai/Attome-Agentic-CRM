import { describe, expect, it } from 'vitest';

import { type FieldMapping, type TypeMapping, asNew, choicesOf, fits, fitsAsName, into, matched, newName, shared, withField, withPerson, withType } from './model-mapping';

const field = (source: string, more: Partial<FieldMapping> = {}): FieldMapping => ({
  source, source_label: source, source_type: 'string', action: 'map', target: source.toLowerCase(), field_type: 'text', type_mismatch: false, lookup_target: null, choices: [], ...more,
});
const type = (attributes: FieldMapping[], more: Partial<TypeMapping> = {}): TypeMapping => ({ source: 'Account', source_label: 'Account', action: 'map', target: 'account', attributes, ...more });
const here = (name: string, field_type = 'text', options: unknown = null) => ({ name, display_name: name, field_type, options }) as never;

describe('what becomes of the other system\'s fields (A24-T3)', () => {
  it('makes API names out of the names there', () => {
    expect(['PlateNumber__c', 'res.partner', 'Zip/Postal Code', '2ndPhone', 'العنوان'].map(newName)).toEqual(['plate_number', 'res_partner', 'zip_postal_code', 'nd_phone', 'field']);
    const long = newName('A'.repeat(47) + ' name');
    expect(long).toBe('a'.repeat(47));
    expect(['plate_number', 'Plate', '2nd', 'a'.repeat(49), ''].map(fitsAsName)).toEqual([true, false, false, false, false]);
  });

  it('says when the values of one kind may not fit another', () => {
    expect([fits('date', 'text'), fits('number', 'currency'), fits('date', 'date_time'), fits('text', 'rich_text')]).toEqual([true, true, true, true]);
    expect([fits('text', 'date'), fits('date_time', 'date'), fits('choice', 'lookup')]).toEqual([false, false, false]);
  });

  it('matches choices by name when a field goes into one that is here', () => {
    const stage = field('Stage', { choices: [{ source: 'Closed Won', target: null }, { source: 'Prospecting', target: null }] });
    const target = here('stage', 'choice', { choices: ['prospecting', 'closed_won'] });
    const from = { name: 'Stage', label: 'Stage', attome_type: 'choice', lookup_target: null, choices: ['Closed Won', 'Prospecting'] };
    expect(into(stage, target, from)).toEqual({
      action: 'map', target: 'stage', field_type: 'choice', type_mismatch: false, choices: [{ source: 'Closed Won', target: 'closed_won' }, { source: 'Prospecting', target: 'prospecting' }],
    });
    expect(into(stage, here('since', 'date'), from).type_mismatch).toBe(true);
    expect(asNew(stage, from)).toEqual({ action: 'create', target: 'stage', field_type: 'choice', type_mismatch: false, choices: [{ source: 'Closed Won', target: null }, { source: 'Prospecting', target: null }] });
    expect(choicesOf(null)).toEqual([]);
  });

  it('matches every field anew when the records go into another type, and leaves out what was left out', () => {
    const all = type([field('Companies', { source_label: 'Company' }), field('Fax', { action: 'skip' }), field('PlateNumber__c')]);
    const there = { name: 'Account', label: 'Account', fields: [{ name: 'PlateNumber__c', label: 'Plate', attome_type: 'number', lookup_target: null, choices: [] }] };
    expect(matched(all, [here('company')], there).map(one => [one.action, one.target, one.field_type])).toEqual([['map', 'company', 'text'], ['skip', 'fax', 'text'], ['create', 'plate_number', 'number']]);
  });

  it('finds the fields that share one here', () => {
    const all = type([field('Phone'), field('Mobile', { target: 'phone' }), field('Fax', { target: 'phone', action: 'skip' }), field('City', { action: 'create' })]);
    expect([...shared(all)]).toEqual([['phone', ['Phone', 'Mobile']]]);
  });

  it('changes one thing and leaves the rest as the same objects', () => {
    const all = { entities: [type([field('Phone'), field('City')]), type([], { source: 'Lead' })], users: [{ source: 'u1', name: 'Sara', email: null, target: null }], roles: [] };
    const changed = withType(all, 'Account', withField(all.entities[0], 'City', { action: 'skip' }));
    expect(changed.entities[0].attributes.map(one => one.action)).toEqual(['map', 'skip']);
    expect(changed.entities[1]).toBe(all.entities[1]);
    expect(changed.entities[0].attributes[0]).toBe(all.entities[0].attributes[0]);
    expect(withPerson(all, 'u1', 'p-1').users[0].target).toBe('p-1');
  });
});
