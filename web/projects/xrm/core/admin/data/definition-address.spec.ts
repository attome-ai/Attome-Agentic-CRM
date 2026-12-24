import { describe, expect, it } from 'vitest';

import { definitionAddress } from './definition-address';

describe('definitionAddress', () => {
  it('leads to the page of a definition, whatever its kind is called there', () => {
    expect(definitionAddress('option_set', 's1')).toBe('/xrm/model/option-sets?id=s1');
    expect(definitionAddress('navigation', 'a1')).toBe('/xrm/admin/apps/a1/design');
    expect(['query', 'stored_query', 'saved_query'].map(kind => definitionAddress(kind, 'q1'))).toEqual(Array(3).fill('/xrm/admin/queries/q1'));
    expect(definitionAddress('workflow', 'w1')).toBe(definitionAddress('flow', 'w1'));
  });

  it('knows no page for a record type or an unknown kind', () => {
    expect(definitionAddress('entity', 'account')).toBeNull();
    expect(definitionAddress('something_new', 'x')).toBeNull();
  });
});
