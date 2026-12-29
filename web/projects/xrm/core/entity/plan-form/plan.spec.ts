import { describe, expect, it } from 'vitest';

import { FormPlanShape, defaultPlan, gridClass, isLabelKey, labelIn, layOut, rejectionText, sectionShown } from './plan';

const plan = (tabs?: FormPlanShape['tabs']): FormPlanShape => ({
  id: 'f1',
  name: 'deal',
  entity: 'deal',
  sections: [
    { label: 'xrmForm.tabs.details', columns: 2, fields: [{ attribute: 'name' }, { attribute: 'amount' }] },
    { label: 'Notes', fields: [{ attribute: 'notes' }] },
    { label: 'Enrichment', visible_when: 'any_filled', fields: [{ attribute: 'industry' }] },
  ],
  tabs,
});

describe('the default form', () => {
  const field = (name: string, sort_order: number, field_type = 'text', is_required = false) =>
    ({ name, sort_order, field_type, is_required });

  it('puts the name first, then required fields, then the rest in the entity order', () => {
    const { sections } = defaultPlan('job', [
      field('city', 2), field('code', 9, 'text', true), field('active', 1, 'bool'), field('name', 5),
    ]);
    expect(sections).toHaveLength(1);
    expect(sections[0].fields.map(f => f.attribute)).toEqual(['name', 'code', 'active', 'city']);
    expect(sections[0].columns).toBe(2);
  });

  it('gives fields that need the full width their own section', () => {
    const { sections } = defaultPlan('job', [field('body', 1, 'rich_text'), field('name', 2), field('scan', 3, 'file')]);
    expect(sections.map(s => s.fields.map(f => f.attribute))).toEqual([['name'], ['body', 'scan']]);
    expect(sections[1]).toMatchObject({ label: 'xrmForm.moreDetails', columns: 1 });
  });

  it('has no section for an entity with no field to show', () => {
    expect(defaultPlan('job', []).sections).toEqual([]);
  });
});

describe('plan layout (A12-T5)', () => {
  it('puts every section on one Overview tab when the plan has no tabs', () => {
    const tabs = layOut(plan(), named => `t:${named.label}`);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ id: 'plan-0', label: 't:xrmForm.tabs.overview' });
    expect(tabs[0].sections).toHaveLength(3);
  });

  it('gives each tab the next run of sections', () => {
    const tabs = layOut(plan([{ label: 'Main', sections: 2 }, { label: 'More', sections: 1 }]), named => named.label);
    expect(tabs.map(t => [t.id, t.label, t.sections.map(s => s.label)])).toEqual([
      ['plan-0', 'Main', ['xrmForm.tabs.details', 'Notes']],
      ['plan-1', 'More', ['Enrichment']],
    ]);
  });

  it('reads catalog keys and leaves plain labels', () => {
    expect(isLabelKey('xrmForm.tabs.details')).toBe(true);
    expect(isLabelKey('Notes')).toBe(false);
    expect(isLabelKey('Deal amount.')).toBe(false);
  });

  it('calls a part by its Arabic name in Arabic, when it has one', () => {
    const translate = (key: string) => `t:${key}`;
    const lines = { label: 'Lines', label_ar: 'البنود' };
    expect(labelIn(lines, 'ar', translate)).toBe('البنود');
    expect(labelIn(lines, 'en', translate)).toBe('Lines');
    expect(labelIn({ label: 'Lines', label_ar: ' ' }, 'ar', translate)).toBe('Lines');
    expect(labelIn({ label: 'xrmForm.tabs.details' }, 'ar', translate)).toBe('t:xrmForm.tabs.details');
    expect(labelIn({}, 'en', translate)).toBe('');
  });

  it('maps columns to the form grids', () => {
    expect(gridClass(undefined)).toBe('');
    expect(gridClass(1)).toBe('');
    expect(gridClass(2)).toBe('xf-grid-2');
    expect(gridClass(3)).toBe('xf-grid-3');
    expect(gridClass(4)).toBe('xf-grid-3');
  });

  it('shows an any_filled section only while one of its fields has a value', () => {
    const section = plan().sections[2];
    expect(sectionShown(section, {})).toBe(false);
    expect(sectionShown(section, { industry: '  ' })).toBe(false);
    expect(sectionShown(section, { industry: 'Retail' })).toBe(true);
    expect(sectionShown(plan().sections[0], {})).toBe(true);
    // A section of lists alone has no field to wait for.
    const lists = { label: 'Lines', visible_when: 'any_filled' as const, fields: [], related: [{ entity: 'quote_line', via: 'quote_ref' }] };
    expect(sectionShown(lists, {})).toBe(true);
  });

  it('shows a refusal in the person language when the extension wrote one', () => {
    const answer = { changes: {}, rejection: 'No', rejection_translations: { ar: 'لا' }, events: [] };
    expect(rejectionText(answer, 'ar')).toBe('لا');
    expect(rejectionText(answer, 'fr')).toBe('No');
    expect(rejectionText({ ...answer, rejection: null }, 'ar')).toBeNull();
  });
});
