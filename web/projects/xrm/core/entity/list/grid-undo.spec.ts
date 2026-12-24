import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { gridRow, openGrid } from '../../../testing/grid';
import { testListColumn } from '../../../testing/list';
import { EMPTY_STATE, isNewRow, newRow, record, undoLast, withValue } from './grid-undo';

describe('grid undo (B6-T4)', () => {
  it('takes back the last batch', () => {
    const same = (a: unknown, b: unknown) => a === b;
    const first = withValue(EMPTY_STATE, 'a', 'name', 'X', 'A', same);
    expect(first.pending).toEqual({ a: { name: 'X' } });
    expect(withValue(first, 'a', 'name', 'A', 'A', same).pending).toEqual({});
    const back = undoLast(record(record({ past: [] }, EMPTY_STATE), first));
    expect(back?.state).toEqual(first);
    expect(back?.history.past.length).toBe(1);
    expect(undoLast({ past: [] })).toBeNull();
    expect(isNewRow(newRow(1, { status: 'open' }).id)).toBe(true);
  });

  function setUp() {
    const create = vi.fn(() => of({}));
    const update = vi.fn(() => of({}));
    const newDefaults = vi.fn(() => of({ status: 'open', employees: 5 }));
    const opened = openGrid(
      [testListColumn('name'), testListColumn('employees', 'number')], [gridRow('a', 4, { name: 'A', employees: 1 })], { create, update, newDefaults },
    );
    return { ...opened, create, update };
  }

  it('adds a row with what a new record starts with, and makes it on save', () => {
    const { grid, fixture, el, edit, create, update } = setUp();
    grid.addRow();
    fixture.detectChanges();
    expect(el.querySelectorAll('tr.fresh').length).toBe(1);
    expect(grid.active().row).toBe(1);
    edit(1, 0, 'Fresh');
    edit(0, 1, '2');
    expect(grid.changedRows()).toBe(2);
    grid.saveAll();
    expect(create).toHaveBeenCalledWith('account', { status: 'open', employees: 5, name: 'Fresh' });
    expect(update).toHaveBeenCalledWith('account', 'a', { employees: 2 }, 4, { mergeAttributes: true });
    expect(grid.rows().length).toBe(1);
    expect(grid.canUndo()).toBe(false);
  });

  it('undoes one step at a time, with the button or Ctrl+Z', () => {
    const { grid, edit, press } = setUp();
    edit(0, 0, 'B');
    edit(0, 1, '9');
    grid.addRow();
    grid.undo();
    expect(grid.rows().length).toBe(1);
    expect(grid.pending()).toEqual({ a: { name: 'B', employees: 9 } });
    press('z', { ctrlKey: true });
    expect(grid.pending()).toEqual({ a: { name: 'B' } });
    grid.discardAll();
    expect(grid.pending()).toEqual({});
    expect(grid.canUndo()).toBe(false);
  });

  // regression: a row changed on one page was forgotten on the next.
  it('keeps changes of another page, and saves them against the version they were made on', () => {
    const { grid, fixture, edit, update } = setUp();
    edit(0, 0, 'B');
    fixture.componentRef.setInput('records', [gridRow('z', 1, { name: 'Z', employees: 3 })]);
    fixture.detectChanges();
    grid.saveAll();
    expect(update).toHaveBeenCalledWith('account', 'a', { name: 'B' }, 4, { mergeAttributes: true });
  });
});
