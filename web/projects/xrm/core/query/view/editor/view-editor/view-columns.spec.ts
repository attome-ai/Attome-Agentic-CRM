import { describe, expect, it } from 'vitest';
import { testColumn } from '../../../../../testing/list';
import { columnFor, matchColumns, moved, plainSelect } from './view-columns';

describe('columns of a view', () => {
  it('leaves the heading of a field to its own label, and gives a linked one its words', () => {
    expect(columnFor({ name: 'due_date', label: 'Due on', shape: { name: 'due_date', type: 'date' } }))
      .toMatchObject({ name: 'due_date', display_name: 'due date', data_type: 'date', is_visible: true, is_sortable: true });
    expect(columnFor({ name: 'account_ref.city', label: 'Account \u203a City', shape: { name: 'city', type: 'text' } }))
      .toMatchObject({ display_name: 'Account \u203a City', is_sortable: false, is_searchable: false });
  });

  it('keeps the columns the SQL still returns, adds the new ones and drops the rest', () => {
    const columns = [testColumn('name', 'text', { display_name: 'Deal' }), testColumn('gone'), testColumn('account_ref.city')];
    const next = matchColumns(columns, [{ name: 'id', data_type: 'uuid' }, { name: 'name', data_type: 'string' }, { name: 'net_total', data_type: 'number' }]);
    expect(next.map(({ name, display_name }) => [name, display_name])).toEqual([['name', 'Deal'], ['account_ref.city', 'account_ref.city'], ['net_total', 'net total']]);
  });

  it('moves one and leaves the order of the others', () => {
    expect(moved(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
  });

  it('reads a record type without a list by its name', () => {
    expect(plainSelect('deal', 'name')).toBe('SELECT id, created_at, "name" FROM "deal" WHERE is_active IS NOT FALSE');
    expect(plainSelect('deal')).toBe('SELECT id, created_at FROM "deal" WHERE is_active IS NOT FALSE');
  });
});
