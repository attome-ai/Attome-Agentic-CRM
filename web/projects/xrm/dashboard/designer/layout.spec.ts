import { describe, expect, it } from 'vitest';

import { type Place, USUAL_GRID, cellAt, cellsIn, freePlace, gridOf, inOrder, moved, settled, sized } from './layout';

const at = (col: number, row: number, w = 4, h = 2): Place => ({ col, row, w, h });
/** 12 cells of 88 pixels with 12 between them. */
const GRID = gridOf(1188, USUAL_GRID);

describe('the places on a page (T2-T3)', () => {
  it('finds the cell under a pointer, beside the edge at the latest', () => {
    expect(GRID).toEqual({ columns: 12, stepX: 100, stepY: 112 });
    expect(cellAt(250, 230, 4, GRID)).toEqual({ col: 2, row: 2 });
    expect(cellAt(1150, -40, 4, GRID)).toEqual({ col: 8, row: 0 });
  });

  it('counts the cells a pointer has travelled, to the nearest one', () => {
    expect(cellsIn(149, -57, GRID)).toEqual({ across: 1, down: -1 });
    expect(cellsIn(40, 30, GRID)).toEqual({ across: 0, down: 0 });
  });

  it('moves several together and keeps them as they stand to each other', () => {
    expect(moved([at(1, 0), at(5, 3)], -3, -2, 12)).toEqual([at(0, 0), at(4, 3)]);
    expect(moved([at(1, 0), at(5, 3)], 9, 1, 12)).toEqual([at(4, 1), at(8, 4)]);
    expect(moved([], 1, 1, 12)).toEqual([]);
  });

  it('makes one larger as far as the grid goes, and never smaller than a cell', () => {
    expect(sized(at(6, 0), 9, 3, 12)).toEqual(at(6, 0, 6, 5));
    expect(sized(at(6, 0), -9, -9, 12)).toEqual(at(6, 0, 1, 1));
  });

  it('pushes the others down, as far as they have to go', () => {
    const places = new Map([['a', at(0, 0)], ['b', at(4, 0)], ['c', at(0, 2)], ['d', at(8, 0)]]);
    // "a" now lies over "b".
    const after = settled(new Map(places).set('a', at(2, 0)), new Set(['a']));
    expect(after.get('a')).toEqual(at(2, 0));
    expect(after.get('b')).toEqual(at(4, 2));
    expect(after.get('c')).toEqual(at(0, 2));
    expect(after.get('d')).toEqual(at(8, 0));
  });

  it('keeps several moved ones where they were put', () => {
    const after = settled(new Map([['a', at(0, 0)], ['b', at(4, 0)], ['c', at(0, 0, 12)]]), new Set(['a', 'b']));
    expect([after.get('a'), after.get('b'), after.get('c')]).toEqual([at(0, 0), at(4, 0), at(0, 2, 12)]);
  });

  it('leaves nothing on top of something else', () => {
    const many = new Map(Array.from({ length: 30 }, (_, n) => [`w${n}`, at((n * 5) % 9, (n * 3) % 7, 1 + (n % 4), 1 + (n % 3))] as const));
    const after = [...settled(many, new Set(['w7'])).values()].sort(inOrder);
    expect(after).toHaveLength(30);
    after.forEach((a, n) => after.slice(n + 1).forEach(b => {
      expect(a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h).toBe(false);
    }));
  });

  it('puts a new one into the first gap, or below everything', () => {
    expect(freePlace([at(0, 0), at(8, 0)], { w: 4, h: 2 }, 12)).toEqual(at(4, 0));
    expect(freePlace([at(0, 0), at(5, 0, 7)], { w: 4, h: 2 }, 12)).toEqual(at(0, 2));
    expect(freePlace([], { w: 20, h: 1 }, 12)).toEqual(at(0, 0, 12, 1));
  });
});
