import type { EntitySchema } from '@attome/xrm';
import { describe, expect, it } from 'vitest';
import { CLOCK } from '../../../testing/clock';
import { gridRow, openGrid } from '../../../testing/grid';
import { testChoice, testField, testListColumn } from '../../../testing/list';
import type { GridColumn } from './editable-grid.model';
import { fillValues, headerTarget, parseTsv, planPaste } from './grid-paste';

const COLUMNS: GridColumn[] = [
  { name: 'name', label: 'Name', type: 'text' },
  { name: 'employees', label: 'Employees', type: 'number' },
  { name: 'since', label: 'Customer since', type: 'date' },
  { name: 'owner', label: 'Owner', type: 'lookup' },
];

describe('grid paste (B6-T3)', () => {
  it('splits Excel text, keeping tabs, line breaks and quotes inside quoted cells', () => {
    expect(parseTsv('a\tb\r\n"x\ty"\t"two\nlines"\n"say ""hi"""\t\n')).toEqual([['a', 'b'], ['x\ty', 'two\nlines'], ['say "hi"', '']]);
    expect(headerTarget('customer_since', COLUMNS)).toBe(2);
    expect(headerTarget('nothing', COLUMNS)).toBe(-1);
  });

  it('maps by the headings when they name the columns, and marks cells that do not fit', () => {
    const plan = planPaste(parseTsv('Employees\tName\tColour\n12\tAcme\tred\nmany\tBeta\tblue\n'), COLUMNS, { row: 0, col: 0 }, 5, CLOCK);
    expect(plan.byHeader).toBe(true);
    expect(plan.targets).toEqual([1, 0, -1]);
    expect(plan.unmatched).toEqual(['Colour']);
    expect(plan.cells).toEqual([
      { row: 0, col: 1, raw: '12', value: 12 },
      { row: 0, col: 0, raw: 'Acme', value: 'Acme' },
      { row: 1, col: 1, raw: 'many', error: 'invalid' },
      { row: 1, col: 0, raw: 'Beta', value: 'Beta' },
    ]);
  });

  it('places a block without headings from the active cell and skips what falls off the grid', () => {
    const plan = planPaste(parseTsv('3\t2026-01-05\tx\textra\n4\t2026-01-06\ty\n5\t2026-01-07\tz\n'), COLUMNS, { row: 1, col: 1 }, 3, CLOCK);
    expect(plan.byHeader).toBe(false);
    expect(plan.targets).toEqual([1, 2, 3, -1]);
    expect(plan.overflowRows).toBe(1);
    expect(plan.cells.filter(cell => cell.col === 3).every(cell => cell.error === 'readonly')).toBe(true);
    expect(plan.cells.find(cell => cell.row === 2 && cell.col === 2)?.value).toBe('2026-01-06');
  });

  it('takes a choice by what it is called, and never one that does not exist', () => {
    const stage: GridColumn = { name: 'stage', label: 'Stage', type: 'choice', choices: [{ value: 'closed_won', label: 'Won' }] };
    const plan = planPaste([['won'], ['closed_won'], ['perhaps'], ['']], [stage], { row: 0, col: 0 }, 4, CLOCK);
    expect(plan.cells.map(cell => cell.error ?? cell.value)).toEqual(['closed_won', 'closed_won', 'invalid', null]);
  });

  it('continues a number or date series and copies anything else', () => {
    expect(fillValues([1, 3], 'number', 3)).toEqual([5, 7, 9]);
    expect(fillValues([0.1, 0.2], 'number', 2)).toEqual([0.3, 0.4]);
    expect(fillValues(['2026-01-30', '2026-01-31'], 'date', 2)).toEqual(['2026-02-01', '2026-02-02']);
    expect(fillValues([5], 'number', 2)).toEqual([5, 5]);
    expect(fillValues(['a', 'b'], 'text', 2)).toEqual(['b', 'b']);
  });

  it('shows a paste before it fills the cells, and fills only what fits', () => {
    const { grid, fixture, el } = openGrid(
      [testListColumn('name'), testListColumn('employees', 'number')], [gridRow('a', 1, { name: 'A', employees: 1 }), gridRow('b', 1, { name: 'B', employees: 2 })], {},
    );
    grid.previewPaste('name\temployees\nAcme\t10\nBeta\tlots\n');
    fixture.detectChanges();
    expect(el.querySelectorAll('td.refused').length).toBe(1);
    expect(grid.pasteValid()).toBe(3);
    expect(grid.pending()).toEqual({});
    grid.applyPaste();
    expect(grid.pastePlan()).toBeNull();
    expect(grid.pending()).toEqual({ a: { name: 'Acme', employees: 10 }, b: { name: 'Beta' } });

    // The corner of a cell copies it down; past the last row there is nothing to fill.
    grid.discardAll();
    grid.select(0, 1);
    grid.fill(1, false);
    expect(grid.pending()).toEqual({ b: { employees: 1 } });
    grid.discardAll();
    grid.select(1, 1);
    grid.fill(1, true);
    expect(grid.pending()).toEqual({});
  });

  // regression: pasting "Yes" emptied a yes/no cell.
  it('reads yes and no the way people write them', () => {
    const schema = { id: 'e1', name: 'a', plural_name: 'a', fields: [testField('active', 'bool'), testChoice('stage', ['open'])], relationships: [] } as EntitySchema;
    const { grid } = openGrid([testListColumn('active', 'bool'), testListColumn('stage', 'choice')], [gridRow('a', 1, {}), gridRow('b', 1, {})], {}, schema);
    grid.previewPaste('Yes\tOpen\nno\topen\n');
    grid.applyPaste();
    expect(grid.pending()).toEqual({ a: { active: true, stage: 'open' }, b: { active: false, stage: 'open' } });
  });
});
