import type { EntitySchema, FieldSchema } from '@attome/xrm';
import type { BusinessRuleClient } from '@attome/xrm/core/admin/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { gridRow, openGrid } from '../../../testing/grid';
import { testField, testListColumn } from '../../../testing/list';
import { fieldIssue, rowIssues } from './grid-checks';

const FIELDS: FieldSchema[] = [
  testField('name', 'text', { is_required: true }),
  testField('email', 'text', { options: { format: 'email' } as unknown as FieldSchema['options'] }),
  testField('employees', 'number', { options: { min: 0, max: 1000 } as unknown as FieldSchema['options'] }),
];
const NO_TOP_SECRET: BusinessRuleClient = {
  name: 'no_secret', display_name: 'No secret accounts',
  condition: { field: 'name', op: 'eq', value: 'Secret' },
  policies: [{ type: 'error', field: 'name', message: 'Pick another name', severity: 'error' }],
};
const SCHEMA = { id: 'e1', name: 'account', plural_name: 'accounts', fields: FIELDS, relationships: [], business_rules: [NO_TOP_SECRET] } as EntitySchema;

describe('editable grid checks (B6-T2)', () => {
  it('checks what changed as the form does, and every field of an added row', () => {
    expect(fieldIssue(FIELDS[1], 'not-an-email', true)?.key).toBe('xrmForm.check.format.email');
    expect(fieldIssue(FIELDS[2], 5000, true)?.key).toBe('xrmForm.check.max');
    expect(fieldIssue(FIELDS[0], '', true)?.key).toBe('xrmForm.fieldError.required');
    expect(fieldIssue(FIELDS[0], '', false)).toBeNull();
    expect(rowIssues(FIELDS, [], { name: 'A', email: 'bad' }, { employees: 3 }, false)).toEqual({});
    expect(Object.keys(rowIssues(FIELDS, [], { name: 'A' }, { email: 'bad' }, false))).toEqual(['email']);
    expect(Object.keys(rowIssues(FIELDS, [], {}, { email: 'a@b.co' }, true))).toEqual(['name']);
    // A rule's error says what the rule's author wrote.
    expect(rowIssues(FIELDS, [NO_TOP_SECRET], { name: 'A' }, { name: 'Secret' }, false)['name']?.text).toBe('Pick another name');
  });
});

describe('EditableGridComponent errors (B6-T2)', () => {
  const setUp = (update: unknown) => openGrid(
    [testListColumn('name'), testListColumn('email'), testListColumn('employees', 'number')],
    [
      gridRow('a', 1, { name: 'A', email: 'a@x.co', employees: 1 }),
      gridRow('b', 2, { name: 'B', email: 'b@x.co', employees: 2 }),
      gridRow('c', 3, { name: 'C', email: 'c@x.co', employees: 3 }),
    ],
    { update }, SCHEMA,
  );

  it('holds a row with a mistake back and saves the others', () => {
    const update = vi.fn(() => of({}));
    const { grid, fixture, el, edit } = setUp(update);
    edit(0, 1, 'not-an-email');
    edit(1, 2, '20');
    edit(2, 0, 'Secret');
    fixture.detectChanges();
    expect(el.querySelectorAll('td.issue').length).toBe(2);
    expect(grid.heldRows()).toBe(2);
    grid.saveAll();
    expect(update.mock.calls).toEqual([['account', 'b', { employees: 20 }, 2, { mergeAttributes: true }]]);
    expect(Object.keys(grid.pending()).sort()).toEqual(['a', 'c']);
  });

  it('marks the cells the server refused, and still saves the other rows', () => {
    const update = vi.fn((_entity: string, id: string) => (id === 'a'
      ? throwError(() => ({
        kind: 'validation', status: 422, message: '', code: 'validation_error',
        details: [{ field: 'employees', code: 'too_many', message: 'Too many' }],
      }))
      : of({})));
    const { grid, fixture, el, edit } = setUp(update);
    edit(0, 2, '7');
    edit(1, 2, '8');
    grid.saveAll();
    fixture.detectChanges();
    expect(Object.keys(grid.pending())).toEqual(['a']);
    expect(el.querySelector('td[data-cell="0:2"]')?.getAttribute('title')).toBe('Too many');
  });

  it('settles a clash with somebody else\'s change for one row, and saves it against the newer version', () => {
    const clash = {
      kind: 'version_conflict', status: 409, message: '',
      versionConflict: {
        currentVersion: 9, lastChangedBy: 'Sara', lastChangedAt: null, hiddenChanges: 0,
        changedAttributes: [{ name: 'employees', their_value: '50', changed_by: 'Sara', changed_at: null }],
      },
    };
    const update = vi.fn((..._args: unknown[]) => of({}) as unknown).mockReturnValueOnce(throwError(() => clash));
    const { grid, fixture, el, edit } = setUp(update);
    edit(0, 2, '7');
    edit(0, 0, 'A2');
    grid.saveAll();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('[data-testid="grid-resolve"]')!.click();
    fixture.detectChanges();
    expect(grid.openConflict()?.id).toBe('a');
    grid.resolveConflict({ employees: 'theirs' });
    expect(update).toHaveBeenLastCalledWith('account', 'a', { name: 'A2' }, 9, { mergeAttributes: true });
    expect(grid.pending()).toEqual({});
    expect(grid.openConflict()).toBeNull();
  });

  // negative: a field nobody may change here takes no text.
  it('leaves fields alone that the person may not change', () => {
    const locked = { ...SCHEMA, fields: [{ ...FIELDS[0], is_read_only: true }, FIELDS[1], FIELDS[2]] } as EntitySchema;
    const { grid, press } = openGrid([testListColumn('name')], [gridRow('a', 1, { name: 'A' })], {}, locked);
    press('x');
    press('Delete');
    grid.startEdit();
    expect(grid.editing()).toBe(false);
    expect(grid.changedRows()).toBe(0);
  });
});
