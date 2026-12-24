/**
 * Where widgets stand on a page's grid. Plain functions over plain numbers:
 * the designer measures, these decide.
 */

/** A widget's place, in cells counted from 0, and how many it covers. */
export interface Place { col: number; row: number; w: number; h: number }

/** A page's grid as it is stored. */
export interface GridShape { columns: number; row_height: number; gap: number }

/** A grid as it is drawn, in pixels. */
export interface Grid { columns: number; stepX: number; stepY: number }

/** What a grid is when its section does not say otherwise. */
export const USUAL_GRID: GridShape = { columns: 12, row_height: 100, gap: 12 };

const between = (value: number, least: number, most: number): number => Math.max(least, Math.min(most, value));

/** A grid drawn `width` pixels wide. */
export function gridOf(width: number, { columns, row_height, gap }: GridShape): Grid {
  return { columns, stepX: Math.max(20, (width - gap * (columns - 1)) / columns) + gap, stepY: row_height + gap };
}

/** The cell a pointer is in, so that something `w` cells wide still fits beside the edge. */
export function cellAt(x: number, y: number, w: number, { columns, stepX, stepY }: Grid): Pick<Place, 'col' | 'row'> {
  return { col: between(Math.floor(x / stepX), 0, Math.max(0, columns - w)), row: Math.max(0, Math.floor(y / stepY)) };
}

/** How many cells a pointer has travelled. */
export function cellsIn(x: number, y: number, { stepX, stepY }: Grid): { across: number; down: number } {
  return { across: Math.round(x / stepX), down: Math.round(y / stepY) };
}

/** Several places moved by the same step, as far as the grid lets all of them go. */
export function moved(places: readonly Place[], across: number, down: number, columns: number): Place[] {
  if (!places.length) return [];
  const right = Math.max(...places.map(({ col, w }) => col + w));
  const x = between(across, -Math.min(...places.map(({ col }) => col)), Math.max(0, columns - right));
  const y = Math.max(down, -Math.min(...places.map(({ row }) => row)));
  return places.map(place => ({ ...place, col: place.col + x, row: place.row + y }));
}

/** A place made larger or smaller at its end and its foot; never less than one cell, never past the edge. */
export function sized(place: Place, across: number, down: number, columns: number): Place {
  return { ...place, w: between(place.w + across, 1, Math.max(1, columns - place.col)), h: Math.max(1, place.h + down) };
}

/** The order in which a page is read: from the top, line by line. */
export function inOrder(a: Place, b: Place): number { return a.row - b.row || a.col - b.col; }

function overlap(a: Place, b: Place): boolean {
  return a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;
}

/**
 * Makes room for what was `fixed` in its place: everything else keeps its
 * column and moves down, as far as it has to and no further. Each is placed
 * once, in reading order, so this always comes to an end.
 */
export function settled(places: ReadonlyMap<string, Place>, fixed: ReadonlySet<string>): Map<string, Place> {
  const done = new Map([...places].filter(([id]) => fixed.has(id)));
  const others = [...places].filter(([id]) => !fixed.has(id)).sort(([, a], [, b]) => inOrder(a, b));
  for (const [id, place] of others) {
    let next = place;
    for (let hit = blocking(next, done); hit; hit = blocking(next, done)) next = { ...next, row: hit.row + hit.h };
    done.set(id, next);
  }
  return done;
}

function blocking(place: Place, done: ReadonlyMap<string, Place>): Place | undefined {
  return [...done.values()].find(other => overlap(place, other));
}

/** The first gap that takes something of this size, read from the top; below everything when there is none. */
export function freePlace(taken: readonly Place[], { w, h }: Pick<Place, 'w' | 'h'>, columns: number): Place {
  const wide = Math.min(w, columns);
  const foot = Math.max(0, ...taken.map(place => place.row + place.h));
  for (let row = 0; row < foot; row++) {
    for (let col = 0; col + wide <= columns; col++) {
      const place = { col, row, w: wide, h };
      if (!taken.some(other => overlap(place, other))) return place;
    }
  }
  return { col: 0, row: foot, w: wide, h };
}
