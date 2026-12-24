import type { GraphDoc, GraphDocEdge } from '@attome/xrm/canvas';

import type { Move } from './state-models.service';

export const IN = 'in';
export const OUT = 'out';
const COLUMN = 304;
const ROW = 120;

export interface Place { x: number; y: number }
type Edge = Pick<Move, 'from_state' | 'to_state'>;

/** Where each state starts: by its distance from the first state, each distance a column. Pure. */
export function layoutStates(states: readonly string[], moves: readonly Edge[], first: string): Map<string, Place> {
  const depth = new Map<string, number>();
  const queue = states.includes(first) ? [first] : [];
  if (queue.length) depth.set(first, 0);
  while (queue.length) {
    const at = queue.shift() as string;
    for (const move of moves) {
      if (move.from_state === at && !depth.has(move.to_state)) {
        depth.set(move.to_state, (depth.get(at) ?? 0) + 1);
        queue.push(move.to_state);
      }
    }
  }
  const lastColumn = Math.max(0, ...depth.values());
  const rows = new Map<number, number>();
  const places = new Map<string, Place>();
  for (const state of states) {
    // A state nothing leads to yet waits in a column after the rest.
    const column = depth.get(state) ?? lastColumn + 1;
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    places.set(state, { x: 40 + column * COLUMN, y: 40 + row * ROW });
  }
  return places;
}

/** The model as a graph: states as cards, moves as wires. `placed` holds the cards somebody has put elsewhere. Pure. */
export function stateGraph(states: readonly string[], moves: readonly Edge[], first: string, placed: ReadonlyMap<string, Place> = new Map()): GraphDoc {
  const layout = layoutStates(states, moves, first);
  return {
    nodes: states.map(state => ({ id: state, type: state, config: {}, ports: { ...(placed.get(state) ?? layout.get(state) ?? { x: 40, y: 40 }) } })),
    edges: moves.map(move => ({ from_node: move.from_state, from_port: OUT, to_node: move.to_state, to_port: IN })),
  };
}

/** What a changed drawing asks for: a move to add, moves to take away. Shifting a card asks for nothing. Pure. */
export function movesAsked(edges: readonly GraphDocEdge[], moves: readonly Move[]): { add: { from: string; to: string } | null; remove: Move[] } {
  const pair = (from: string, to: string) => `${from}\u0000${to}`;
  const drawn = new Set(edges.map(edge => pair(edge.from_node, edge.to_node)));
  const saved = new Set(moves.map(move => pair(move.from_state, move.to_state)));
  const added = edges.find(edge => !saved.has(pair(edge.from_node, edge.to_node)));
  return {
    add: added ? { from: added.from_node, to: added.to_node } : null,
    remove: moves.filter(move => !drawn.has(pair(move.from_state, move.to_state))),
  };
}

const layoutKey = (model: string) => `attome.stateModelLayout.${model}`;

/** Where this person has put the states of a model; the model itself has no place for it. */
export function readPlaces(model: string): Map<string, Place> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(layoutKey(model)) ?? '{}');
    return new Map(Object.entries(saved as Record<string, Place>).filter(([, at]) => typeof at?.x === 'number' && typeof at?.y === 'number'));
  } catch {
    return new Map();
  }
}

export function keepPlaces(model: string, places: ReadonlyMap<string, Place>): void {
  try {
    localStorage.setItem(layoutKey(model), JSON.stringify(Object.fromEntries(places)));
  } catch {
    // Without storage the states open where the layout puts them.
  }
}
