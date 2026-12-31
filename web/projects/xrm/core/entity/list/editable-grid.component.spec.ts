import { TestBed } from '@angular/core/testing';
import { LangService, UnsavedWork } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { CLOCK } from '../../../testing/clock';
import { gridRow, openGrid } from '../../../testing/grid';
import { testField, testListColumn } from '../../../testing/list';
import { changed, editable, editorText, keyMove, parseCell } from './editable-grid.model';

describe('editable grid model (B6-T1)', () => {
  const at = { row: 1, col: 1 };

  it('moves with arrows, swapping left and right in a right-to-left layout', () => {
    expect(keyMove('ArrowRight', false, false, at, 3, 3, false)).toEqual({ kind: 'move', to: { row: 1, col: 2 } });
    expect(keyMove('ArrowRight', false, false, at, 3, 3, true)).toEqual({ kind: 'move', to: { row: 1, col: 0 } });
    expect(keyMove('ArrowLeft', false, false, at, 3, 3, true)).toEqual({ kind: 'move', to: { row: 1, col: 2 } });
    expect(keyMove('ArrowDown', false, false, { row: 2, col: 0 }, 3, 3, false)).toEqual({ kind: 'move', to: { row: 2, col: 0 } });
  });

  it('wraps Tab across rows and starts editing on Enter or F2', () => {
    expect(keyMove('Tab', false, false, { row: 0, col: 2 }, 3, 3, false)).toEqual({ kind: 'move', to: { row: 1, col: 0 } });
    expect(keyMove('Tab', true, false, { row: 1, col: 0 }, 3, 3, false)).toEqual({ kind: 'move', to: { row: 0, col: 2 } });
    expect(keyMove('F2', false, false, at, 3, 3, false)).toEqual({ kind: 'edit' });
    expect(keyMove('Enter', false, false, at, 3, 3, false)).toEqual({ kind: 'edit' });
  });

  // regression: Tab stayed in the last cell, so a keyboard could not leave the grid.
  it('lets Tab leave at either end', () => {
    expect(keyMove('Tab', false, false, { row: 2, col: 2 }, 3, 3, false)).toBeNull();
    expect(keyMove('Tab', true, false, { row: 0, col: 0 }, 3, 3, false)).toBeNull();
  });

  it('commits on Enter and Tab while editing, cancels on Escape, and leaves typing to the editor', () => {
    expect(keyMove('Enter', false, true, at, 3, 3, false)).toEqual({ kind: 'commit', to: { row: 2, col: 1 } });
    expect(keyMove('Tab', false, true, at, 3, 3, false)).toEqual({ kind: 'commit', to: { row: 1, col: 2 } });
    expect(keyMove('Escape', false, true, at, 3, 3, false)).toEqual({ kind: 'cancel' });
    expect(keyMove('ArrowLeft', false, true, at, 3, 3, false)).toBeNull();
  });

  it('parses typed text into the saved value, refusing what is not a value of the type', () => {
    expect(parseCell('number', '1,250.5', CLOCK)).toBe(1250.5);
    expect(parseCell('number', 'abc', CLOCK)).toBeUndefined();
    expect(parseCell('currency', '', CLOCK)).toBeNull();
    expect(['true', 'Yes', 'نعم'].map(text => parseCell('bool', text, CLOCK))).toEqual([true, true, true]);
    expect(parseCell('bool', 'perhaps', CLOCK)).toBeUndefined();
    expect(parseCell('date', '2026-10-27', CLOCK)).toBe('2026-10-27');
    expect(parseCell('date', '27/10/2026', CLOCK)).toBeUndefined();
    expect(editorText('date', '2026-10-27T00:00:00Z', CLOCK)).toBe('2026-10-27');
    expect(editorText('date_time', '2026-10-27T08:30:00Z', CLOCK)).toBe('2026-10-27T08:30');
    // Pasted from another program, a moment may carry its own zone.
    expect(['2026-10-27T08:30', '2026-10-27T11:30:00+03:00'].map(text => parseCell('date_time', text, CLOCK)))
      .toEqual(['2026-10-27T08:30:00.000Z', '2026-10-27T08:30:00.000Z']);
    expect(parseCell('date_time', 'soon', CLOCK)).toBeUndefined();
    expect(changed(null, undefined)).toBe(false);
    expect(changed('a', 'b')).toBe(true);
    expect(editable('lookup')).toBe(false);
  });
});

describe('EditableGridComponent (B6-T1)', () => {
  const COLUMNS = [testListColumn('name'), testListColumn('employees', 'number'), testListColumn('owner', 'lookup')];

  function setUp(kind = 'version_conflict') {
    const update = vi.fn((_entity: string, id: string, ..._rest: unknown[]) =>
      (id === 'b' ? throwError(() => ({ kind, status: 409, message: '' })) : of({})));
    const rows = [
      gridRow('a', 3, { name: 'Acme', employees: 10 }), gridRow('b', 5, { name: 'Beta', employees: 20 }), gridRow('c', 1, { name: 'Gamma', employees: 30 }),
    ];
    return { ...openGrid(COLUMNS, rows, { update }), update };
  }

  it('marks what changed and saves each changed row once, against the version it was changed on', () => {
    const { grid, fixture, el, edit, update } = setUp();
    edit(0, 0, 'Acme Ltd');
    edit(0, 1, '12');
    edit(2, 1, '31');
    fixture.detectChanges();
    expect(el.querySelectorAll('td.pending').length).toBe(3);
    expect(TestBed.inject(UnsavedWork).any()).toBe(true);
    grid.saveAll();
    expect(update.mock.calls).toEqual([
      ['account', 'a', { name: 'Acme Ltd', employees: 12 }, 3, { mergeAttributes: true }],
      ['account', 'c', { employees: 31 }, 1, { mergeAttributes: true }],
    ]);
    expect(TestBed.inject(UnsavedWork).any()).toBe(false);
  });

  it('keeps a refused row and says why', () => {
    const { grid, fixture, el, edit } = setUp();
    edit(1, 0, 'Beta Co');
    edit(2, 0, 'Gamma Co');
    grid.saveAll();
    fixture.detectChanges();
    expect(Object.keys(grid.pending())).toEqual(['b']);
    expect(el.querySelector('.row-message')?.textContent).toContain('recordList.grid.conflict');
  });

  it('blames nobody else’s change for a value that is taken', () => {
    const { grid, fixture, el, edit } = setUp('conflict');
    edit(1, 0, 'Acme');
    grid.saveAll();
    fixture.detectChanges();
    expect(el.querySelector('.row-message')?.textContent).not.toContain('recordList.grid.conflict');
  });

  it('refuses what is no number, and forgets a value put back as it was', () => {
    const { grid } = setUp();
    grid.select(0, 1);
    grid.startEdit();
    grid.draft.set('ten');
    expect(grid.commit()).toBe(false);
    expect(grid.invalid()).toBe(true);
    grid.draft.set('10');
    expect(grid.commit()).toBe(true);
    expect(grid.changedRows()).toBe(0);
  });

  it('leaves what a record is about to its form: that takes two fields at once', () => {
    const about = testField('record_id', 'text', { options: { polymorphic: { pair: 'entity_name', any: true } } as never });
    const schema = { id: 'e1', name: 'Activity', plural_name: 'Activities', relationships: [], fields: [testField('subject'), testField('entity_name'), about] };
    const { grid } = openGrid(['subject', 'entity_name', 'record_id'].map(name => testListColumn(name)), [], {}, schema);
    expect(grid.cells().map(cell => cell.locked)).toEqual([false, true, true]);
  });

  it('is written in like a spreadsheet', () => {
    const { grid, press } = setUp();
    press('Z');
    expect(grid.draft()).toBe('Z');
    press('Tab');
    expect(grid.pending()).toEqual({ a: { name: 'Z' } });
    expect(grid.active()).toEqual({ row: 0, col: 1 });
    press('Delete');
    expect(grid.pending()).toEqual({ a: { name: 'Z', employees: null } });
    // Another record is chosen on the form.
    press('ArrowRight');
    press('x');
    expect(grid.editing()).toBe(false);
  });

  it('is mirrored in Arabic', () => {
    const { grid, press } = setUp();
    vi.spyOn(TestBed.inject(LangService), 'isRtl').mockReturnValue(true);
    press('ArrowLeft');
    expect(grid.active()).toEqual({ row: 0, col: 1 });
  });

  // regression: closing the grid lost what was typed without a word.
  it('asks before changes are thrown away', async () => {
    const { grid, edit } = setUp();
    const confirm = vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    let closed = 0;
    grid.closed.subscribe(() => closed++);
    edit(0, 0, 'X');
    await grid.close();
    expect([closed, grid.changedRows()]).toEqual([0, 1]);
    await grid.close();
    expect([closed, grid.changedRows()]).toEqual([1, 0]);
    await grid.close();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});
