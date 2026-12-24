import { compareText } from '@attome/base';

import type { Direction, LineageComparison, LineageGraph, NodeName, UseKind } from './lineage.service';

/** What the walk began at. */
export const START = 'start';

/** What has a line of its own in a list: a definition, a dashboard, a record type. */
export interface Thing extends NodeName {
  kind: string;
  /** The id of a definition, the API name of a record type. */
  id: string;
}

/** What something is called on the screen. */
export type Naming = (node: NodeName) => string;

/** `entity:contact.email` in its parts. Pure. */
export function readKey(key: string): { kind: string; id: string; field: string | null } {
  const at = key.indexOf(':');
  const [kind, ref] = [key.slice(0, at), key.slice(at + 1)];
  const dot = kind === 'entity' ? ref.indexOf('.') : -1;
  return dot < 0 ? { kind, id: ref, field: null } : { kind, id: ref.slice(0, dot), field: ref.slice(dot + 1) };
}

/** Where a node is listed: a field with its record type, a widget with its dashboard, all others by themselves. Pure. */
export function thingOf({ key, label, part_of }: NodeName): Thing {
  const { kind, id, field } = readKey(key);
  if (field) return { key: `entity:${id}`, kind, id, label: part_of?.name ?? '', part_of: null };
  if (part_of?.kind === 'dashboard') return { key: `dashboard:${part_of.ref}`, kind, id: part_of.ref, label: part_of.name, part_of: null };
  return { key, kind, id, label, part_of };
}

/** One thing a walk came to. */
export interface LineageRow extends Thing {
  /** The widgets of a dashboard that take part. */
  widgets: string[];
  /** The fields that take part: of the start, or of the record type this is. */
  fields: string[];
  /** A record type takes part as a whole. */
  whole: boolean;
  uses: UseKind[];
  /** The definitions between it and the start. */
  through: string[];
  depth: number;
  personal: boolean;
}

function add<T>(list: T[], one: T): void { if (!list.includes(one)) list.push(one); }

/** What a walk came to, the nearest first, each thing once. Pure. */
export function lineageRows(graph: LineageGraph, name: Naming): LineageRow[] {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]));
  const rows = new Map<string, LineageRow>();
  for (const node of graph.nodes) {
    if (!node.depth) continue;
    const thing = thingOf(node);
    const row = rows.get(thing.key) ?? { ...thing, label: name(thing), widgets: [], fields: [], whole: false, uses: [], through: [], depth: node.depth, personal: false };
    rows.set(thing.key, row);
    row.depth = Math.min(row.depth, node.depth);
    row.personal ||= node.personal;
    if (thing.key !== node.key) add(thing.kind === 'entity' ? row.fields : row.widgets, name(node));
    else if (thing.kind === 'entity') row.whole = true;
  }
  for (const { from, to, edge_kind } of graph.edges) {
    const [user, used] = [nodes.get(from), nodes.get(to)];
    if (!user || !used || user.depth === used.depth) continue;
    const [near, far] = user.depth < used.depth ? [user, used] : [used, user];
    const [home, row] = [thingOf(near), rows.get(thingOf(far).key)];
    if (!row || home.key === row.key) continue;
    add(row.uses, edge_kind);
    if (near.depth) add(row.through, name(home));
    else if (home.kind === 'entity') {
      if (home.key === near.key) row.whole = true;
      else add(row.fields, name(near));
    }
  }
  return [...rows.values()].sort((a, b) => a.depth - b.depth || compareText(a.label, b.label));
}

/** A line of the picture, from what is used to what uses it. */
export interface Wire { source: string; target: string }

/** The links between the things of a list and the start, each once. Pure. */
export function lineageWires(graph: LineageGraph): Wire[] {
  const homes = new Map(graph.nodes.map(node => [node.key, node.depth ? thingOf(node).key : START]));
  const wires = new Map<string, Wire>();
  for (const { from, to } of graph.edges) {
    const [source, target] = [homes.get(to), homes.get(from)];
    if (source && target && source !== target) wires.set(`${source} ${target}`, { source, target });
  }
  return [...wires.values()];
}

/** The most things a picture shows. */
export const DRAWN = 60;
export const CARD = { width: 208, height: 52 } as const;
const COLUMN = 288;
const ROW = 68;

export interface Card { key: string; row: LineageRow | null; x: number; y: number }
export interface Picture { cards: Card[]; lines: { key: string; path: string }[]; width: number; height: number }

/** The nearest things in columns, one for each step, so that data runs from the start of a line of text to its end. Pure. */
export function lineagePicture(rows: readonly LineageRow[], wires: readonly Wire[], direction: Direction): Picture {
  const near = rows.slice(0, DRAWN);
  const last = Math.max(0, ...near.map(row => row.depth));
  const columns = new Map<number, (LineageRow | null)[]>([[0, [null]]]);
  for (const row of near) columns.set(row.depth, [...(columns.get(row.depth) ?? []), row]);
  const tallest = Math.max(...[...columns.values()].map(column => column.length));
  const cards = [...columns].flatMap(([depth, column]) => column.map((row, index): Card => ({
    key: row?.key ?? START, row, x: (direction === 'down' ? depth : last - depth) * COLUMN, y: ((tallest - column.length) / 2 + index) * ROW,
  })));
  const at = new Map(cards.map(card => [card.key, card]));
  const lines = wires.flatMap(({ source, target }) => {
    const [from, to] = [at.get(source), at.get(target)];
    return from && to ? [{ key: `${source} ${target}`, path: lineBetween(from, to) }] : [];
  });
  return { cards, lines, width: last * COLUMN + CARD.width, height: (tallest - 1) * ROW + CARD.height };
}

function lineBetween(from: Card, to: Card): string {
  const [y1, y2] = [from.y + CARD.height / 2, to.y + CARD.height / 2];
  // Things in one column are joined around their outer side.
  if (from.x === to.x) return `M${from.x + CARD.width},${y1} C${from.x + CARD.width + 48},${y1} ${to.x + CARD.width + 48},${y2} ${to.x + CARD.width},${y2}`;
  const ahead = to.x > from.x;
  const [x1, x2] = [from.x + (ahead ? CARD.width : 0), to.x + (ahead ? 0 : CARD.width)];
  const middle = (x1 + x2) / 2;
  return `M${x1},${y1} C${middle},${y1} ${middle},${y2} ${x2},${y2}`;
}

/** Something that began to use something else, or stopped, at one moment. */
export interface ChangeRow {
  key: string;
  at: string;
  added: boolean;
  who: Thing;
  /** The widgets of a dashboard that did. */
  widgets: string[];
  what: Thing;
  fields: string[];
  whole: boolean;
  uses: UseKind[];
}

/** The changes, those of one definition at one moment together, in the order they came. Pure. */
export function changeRows({ changes, nodes }: LineageComparison, name: Naming): ChangeRow[] {
  const names = new Map(nodes.map(node => [node.key, node]));
  const end = (key: string): NodeName => names.get(key) ?? { key, label: '', part_of: null };
  const rows = new Map<string, ChangeRow>();
  for (const { from, to, edge_kind, added, at } of changes) {
    const [user, used] = [end(from), end(to)];
    const [who, what] = [thingOf(user), thingOf(used)];
    const key = `${who.key} ${what.key} ${added} ${at}`;
    const row = rows.get(key) ?? { key, at, added, who: { ...who, label: name(who) }, widgets: [], what: { ...what, label: name(what) }, fields: [], whole: false, uses: [] };
    rows.set(key, row);
    add(row.uses, edge_kind);
    if (who.key !== user.key) add(row.widgets, name(user));
    if (what.key !== used.key) add(row.fields, name(used));
    else if (what.kind === 'entity') row.whole = true;
  }
  return [...rows.values()];
}

/** The most fields named in one line. */
export const NAMED = 3;
