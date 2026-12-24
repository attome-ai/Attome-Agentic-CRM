import { TestBed } from '@angular/core/testing';
import { xrmAr } from '@attome/xrm/core/i18n-ar';
import { xrmEnRest } from '@attome/xrm/core/i18n-en/rest';
import { describe, expect, it } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { EntityNames } from './shipped-names';
import { MayDoComponent } from './may-do.component';
import { OWN_PRIVILEGES, PrivilegeNames, privilegeKey, recordRight } from './privilege-names';

describe('PrivilegeNames', () => {
  const names = () => {
    TestBed.configureTestingModule({ providers: [...pageProviders({}), { provide: EntityNames, useValue: { label: (name: string) => `the ${name}` } }] });
    return TestBed.inject(PrivilegeNames);
  };

  it('writes what may be done with a record type with its name', () => {
    expect(names().of('invoice.hard_delete')).toBe('privileges.on.hard_delete the invoice');
  });

  it('knows the permissions of the product before the usual endings', () => {
    const all = names();
    expect(all.of('ops.read')).toBe('privileges.own.ops_read');
    expect(all.of('ops.drill.run', 'ops.drill.run')).toBe('privileges.own.ops_drill_run');
  });

  it('keeps the name one came with, and else writes its code in words', () => {
    const all = names();
    expect(all.of('acme.crane.lift', 'Lift the crane')).toBe('Lift the crane');
    expect(all.of('acme.crane.lift', 'acme.crane.lift')).toBe('Acme crane lift');
  });

  it('has words for every one of them', () => {
    const keys = OWN_PRIVILEGES.map(privilegeKey).sort();
    for (const words of [xrmEnRest, xrmAr]) expect(Object.keys(words.privileges.own).sort()).toEqual(keys);
  });
});

describe('a permission on records', () => {
  it('is told apart from a permission of another kind', () => {
    expect(recordRight('lead.read')).toEqual({ type: 'lead', verb: 'read' });
    expect(recordRight('lead.hard_delete')).toEqual({ type: 'lead', verb: 'hard_delete' });
    expect(recordRight('system.admin')).toBeNull();
    expect(recordRight('invoice.issue')).toBeNull();
    expect(recordRight('metadata.read')).toBeNull();
  });
});

describe('what somebody may do', () => {
  const show = (inputs: Record<string, unknown>) => {
    TestBed.configureTestingModule({ providers: [...pageProviders({}), { provide: EntityNames, useValue: { label: (name: string) => `the ${name}` } }] });
    return openInTest(MayDoComponent, { none: 'Nothing yet', ...inputs });
  };

  it('is one line for each record type, in the usual order, and one for every other permission', async () => {
    const page = await show({ codes: ['lead.delete', 'ops.read', 'lead.read'] });
    expect(page.rows('may-do')).toEqual(['privileges.own.ops_read rights.like.yes', 'the lead rights.may.read and rights.may.delete'].map(line => line.replace(' rights', 'rights')));
  });

  it('is one sentence for whoever may do everything', async () => {
    const page = await show({ codes: ['lead.read'], everything: 'Everything' });
    expect(page.text('[data-everything]')).toBe('Everything');
    expect(page.has('base-data-table')).toBe(false);
  });
});
