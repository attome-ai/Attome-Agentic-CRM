import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { pageProviders } from '../../../testing/page-providers';
import { DefinitionNames } from './definition-names';

describe('DefinitionNames', () => {
  let names: DefinitionNames;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    names = TestBed.inject(DefinitionNames);
  });

  it('opens a widget with its dashboard, and a record type in the catalogue', () => {
    expect(names.address({ kind: 'dashboard', id: 'w-1', part_of: { kind: 'dashboard', ref: 'd-1', name: 'Sales' } })).toBe('/xrm/dashboard/view?id=d-1');
    expect(names.address({ kind: 'view', id: 'v-1', part_of: { kind: 'entity', ref: 'contact', name: 'Contact' } })).toBe('/xrm/admin/views/v-1');
    expect(names.address({ kind: 'entity', id: 'contact', part_of: null })).toBe('/xrm/admin/data/catalog?entity=contact');
    expect(names.address({ kind: 'system', id: 's-1', part_of: null })).toBeNull();
  });
});
