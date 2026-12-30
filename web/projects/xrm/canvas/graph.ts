/**
 * M2-T1 — the canvas's graph mode: a document of nodes placed freely, edges
 * between typed ports, and the groups and notes a builder adds around them.
 * Pure functions only; `graph-canvas.component.ts` renders and edits it, and
 * every change is an edit command (`commands.ts`), so undo, redo and the
 * unsaved command list work as on the tree canvas.
 *
 * The document is the workflow engine's graph (`attome_workflow::graph::Graph`):
 * `nodes` (id, type, config, and `ports` — the editor's own position, opaque
 * to the engine) and `edges` (`from_node:from_port -> to_node:to_port`).
 * `groups` and `notes` are extra members the engine ignores and stores as
 * sent.
 */
import { type EditCommand, applyCommand } from './commands';

/** A typed port of a node kind. */
export interface GraphPortSpec {
  name: string;
  portType: string;
  required?: boolean;
  /** What comes in or goes out here, in words. */
  title?: string;
  /** A word beside its dot, where a step's ways have to be told apart; without one the dot stands alone. */
  label?: string;
}

/** What the canvas knows about a node type: its ports and whether it starts a flow. */
export interface GraphNodeKind {
  type: string;
  label: string;
  inputs: GraphPortSpec[];
  outputs: GraphPortSpec[];
  isEntry?: boolean;
  /** Its error output in words, like the `title` of every other port. */
  errorTitle?: string;
  /** No error output: a kind that is not a running step (a state of a state model). */
  noErrorPort?: boolean;
}

export interface GraphDocNode {
  id: string;
  type: string;
  config?: Record<string, unknown>;
  /** The node's place on the canvas (editor-owned). */
  ports: { x: number; y: number; [k: string]: unknown };
}

export interface GraphDocEdge { from_node: string; from_port: string; to_node: string; to_port: string }

/** What a card says: what the node is called, what it is about, and its icon. */
export interface NodeWords { name: string; about?: string; icon?: string }

/**
 * A mark on a node card, from the designer around the canvas: a problem found
 * while editing (M2-T2), a run's state (M2-T3), a simulated run's result or a
 * test coverage gap (M4-T4). The note is the mark's translated text.
 */
export interface GraphNodeMark {
  tone: 'problem' | 'ran' | 'active' | 'failed' | 'skipped' | 'uncovered' | 'initial';
  note: string;
}

/** An edge's identity, as `litEdges` names it. Pure. */
export function edgeKey(e: GraphDocEdge): string {
  return `${e.from_node}:${e.from_port}>${e.to_node}:${e.to_port}`;
}

/** A frame around nodes, with a label. */
export interface GraphDocGroup { id: string; label: string; nodes: string[] }

/** A free-standing note on the canvas. */
export interface GraphDocNote { id: string; text: string; x: number; y: number }

export interface GraphDoc {
  nodes: GraphDocNode[];
  edges: GraphDocEdge[];
  groups?: GraphDocGroup[];
  notes?: GraphDocNote[];
}

/** One end of a connection being dragged. */
export interface PortRef { node: string; port: string }

/** The error port every node but an entry has (`attome_workflow::node_types::ON_ERROR_PORT`). */
export const ON_ERROR_PORT = 'on_error';

/**
 * Why a connection is refused; the key is an i18n key under `graphCanvas.refuse`.
 * `types` are the two port types that do not meet, for `refusalText` to name.
 */
export interface Refusal { key: string; types?: { from: string; to: string } }

/** Why a connection is refused, in words. */
export function refusalText(lang: { translate(key: string, params?: Record<string, string>): string }, { key, types }: Refusal): string {
  const word = (type: string) => lang.translate(`graphCanvas.types.${type}`);
  return lang.translate(key, types && { from: word(types.from), to: word(types.to) });
}

/**
 * Mirrors `PortType::compatible_with`: `any` meets everything, otherwise the
 * types must be equal. Pure.
 */
export function portsCompatible(out: string, input: string): boolean {
  return out === 'any' || input === 'any' || out === input;
}

/** The output ports of a node, the error port included for non-entry kinds. Pure. */
export function outputsOf(kind: GraphNodeKind | undefined): GraphPortSpec[] {
  if (!kind) return [];
  return kind.isEntry || kind.noErrorPort ? kind.outputs : [...kind.outputs, { name: ON_ERROR_PORT, portType: 'json', title: kind.errorTitle }];
}

/** Whether `to` is reachable from `from` along the edges. Pure. */
export function reaches(edges: readonly GraphDocEdge[], from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const n = stack.pop() as string;
    if (n === to) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const e of edges) if (e.from_node === n) stack.push(e.to_node);
  }
  return false;
}

/**
 * Checks a connection from an output port to an input port while it is being
 * dragged: `null` when it may be made, otherwise why not. The same rules the
 * engine applies at publish (`attome_workflow::graph::validate`): the ports
 * exist, their types meet, an entry node takes no input, no edge is made
 * twice and no cycle is closed. A state model has no cycle rule (a record may
 * go back to a state), so its canvas passes `allowCycles` (M8-T4). Pure.
 */
export function checkConnection(
  doc: GraphDoc,
  kinds: readonly GraphNodeKind[],
  from: PortRef,
  to: PortRef,
  options: { allowCycles?: boolean } = {},
): Refusal | null {
  const kindOf = (id: string) => {
    const node = doc.nodes.find(n => n.id === id);
    return node ? kinds.find(k => k.type === node.type) : undefined;
  };
  if (from.node === to.node) return { key: 'graphCanvas.refuse.self' };
  const fromKind = kindOf(from.node);
  const toKind = kindOf(to.node);
  const out = outputsOf(fromKind).find(p => p.name === from.port);
  if (!out) return { key: 'graphCanvas.refuse.noOutput' };
  if (toKind?.isEntry) return { key: 'graphCanvas.refuse.entry' };
  const input = toKind?.inputs.find(p => p.name === to.port);
  if (!input) return { key: 'graphCanvas.refuse.noInput' };
  if (!portsCompatible(out.portType, input.portType)) return typesApart(out.portType, input.portType);
  if (doc.edges.some(e => e.from_node === from.node && e.from_port === from.port
      && e.to_node === to.node && e.to_port === to.port)) {
    return { key: 'graphCanvas.refuse.duplicate' };
  }
  if (!options.allowCycles && reaches(doc.edges, to.node, from.node)) return { key: 'graphCanvas.refuse.cycle' };
  return null;
}

function typesApart(from: string, to: string): Refusal {
  return { key: 'graphCanvas.refuse.type', types: { from, to } };
}

/** The input a value of this type goes into: one the node needs before one it can do without. Pure. */
export function inputFor(kind: GraphNodeKind, portType: string): GraphPortSpec | undefined {
  const fitting = kind.isEntry ? [] : kind.inputs.filter(port => portsCompatible(portType, port.portType));
  return fitting.find(port => port.required) ?? fitting[0];
}

/** The command that adds an edge. Pure. */
export function connectCommand(from: PortRef, to: PortRef): EditCommand {
  return {
    op: 'add', path: '/edges/-',
    value: { from_node: from.node, from_port: from.port, to_node: to.node, to_port: to.port },
  };
}

/** What is moved stays on a grid of this size. */
const GRID = 8;
export const onGrid = (value: number): number => Math.max(0, Math.round(value / GRID) * GRID);

/** The command that moves node `index` to (`x`, `y`), kept on the grid. Pure. */
export function moveNodeCommand(doc: GraphDoc, index: number, x: number, y: number): EditCommand {
  return { op: 'set', path: `/nodes/${index}/ports`, value: { ...doc.nodes[index].ports, x: onGrid(x), y: onGrid(y) } };
}

/** The commands that remove nodes, each as `removeNodeCommands` does; together they are one step to take back. Pure. */
export function removeNodesCommands(doc: GraphDoc, kinds: readonly GraphNodeKind[], ids: readonly string[]): EditCommand[] {
  const out: EditCommand[] = [];
  let now = doc;
  for (const id of ids) {
    const commands = removeNodeCommands(now, kinds, id);
    out.push(...commands);
    now = commands.reduce((graph, command) => applyCommand(graph, command), now);
  }
  return out;
}

/** What connects the two neighbours of a node that is taken out from between them, when they fit. */
function closing(doc: GraphDoc, kinds: readonly GraphNodeKind[], id: string): EditCommand[] {
  const into = doc.edges.filter(edge => edge.to_node === id);
  const outOf = doc.edges.filter(edge => edge.from_node === id);
  if (into.length !== 1 || outOf.length !== 1 || outOf[0].from_port === ON_ERROR_PORT) return [];
  const [from, to] = [{ node: into[0].from_node, port: into[0].from_port }, { node: outOf[0].to_node, port: outOf[0].to_port }];
  return checkConnection(doc, kinds, from, to, { allowCycles: true }) ? [] : [connectCommand(from, to)];
}

/**
 * The commands that remove a node with every edge touching it, and drop it
 * from its groups; a node that stood between two others leaves these
 * connected. Edges are removed from the last, so the indexes hold. Pure.
 */
export function removeNodeCommands(doc: GraphDoc, kinds: readonly GraphNodeKind[], id: string): EditCommand[] {
  const out: EditCommand[] = [];
  const closed = closing(doc, kinds, id);
  doc.edges.forEach((e, i) => {
    if (e.from_node === id || e.to_node === id) out.unshift({ op: 'remove', path: `/edges/${i}` });
  });
  (doc.groups ?? []).map((group, index) => ({ group, index })).reverse().forEach(({ group, index }) => {
    const at = group.nodes.indexOf(id);
    // A group goes with the last of its nodes.
    if (at >= 0) out.push({ op: 'remove', path: group.nodes.length > 1 ? `/groups/${index}/nodes/${at}` : `/groups/${index}` });
  });
  const index = doc.nodes.findIndex(n => n.id === id);
  if (index >= 0) out.push({ op: 'remove', path: `/nodes/${index}` });
  return [...out, ...closed];
}

/** A new id not used by any node, group or note. Pure. */
export function freshId(doc: GraphDoc, prefix: string): string {
  const used = new Set([
    ...doc.nodes.map(n => n.id),
    ...(doc.groups ?? []).map(g => g.id),
    ...(doc.notes ?? []).map(n => n.id),
  ]);
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

/** The commands that make sure `groups` and `notes` exist before adding to them. Pure. */
export function ensureLists(doc: GraphDoc): EditCommand[] {
  const out: EditCommand[] = [];
  if (!Array.isArray(doc.groups)) out.push({ op: 'add', path: '/groups', value: [] });
  if (!Array.isArray(doc.notes)) out.push({ op: 'add', path: '/notes', value: [] });
  return out;
}

/** Node card geometry, shared by the component's layout and its wires. */
export const CARD = { width: 200, header: 48, row: 24, pad: 8 } as const;
/** The room a new card leaves beside and below others. */
const GAP = { x: 80, y: 24 } as const;

/** Where a port's dot sits, in canvas units. Inputs on the start edge, outputs on the end. Pure. */
export function portPoint(
  node: GraphDocNode, kind: GraphNodeKind | undefined, side: 'in' | 'out', port: string,
): { x: number; y: number } {
  const list = side === 'in' ? (kind?.inputs ?? []) : outputsOf(kind);
  const i = Math.max(0, list.findIndex(p => p.name === port));
  return {
    x: node.ports.x + (side === 'in' ? 0 : CARD.width),
    y: node.ports.y + CARD.header + CARD.pad + i * CARD.row + CARD.row / 2,
  };
}

/** A node card's height. Pure. */
export function cardHeight(kind: GraphNodeKind | undefined): number {
  const rows = Math.max(kind?.inputs.length ?? 0, outputsOf(kind).length, 1);
  return CARD.header + CARD.pad * 2 + rows * CARD.row;
}

export interface Point { x: number; y: number }

/** Where a new node goes: behind an output, into a line (its index), after a node, at a place, or (`null`) anywhere. */
export type InsertAt = { after: PortRef } | { line: number } | { node: string } | { place: Point } | null;

/** The first place at or below `at` where a card of this height stands clear of the others. Pure. */
export function freePlace(doc: GraphDoc, kinds: readonly GraphNodeKind[], height: number, at: Point): Point {
  const cards = doc.nodes.map(node => ({ ...node.ports, bottom: node.ports.y + cardHeight(kinds.find(kind => kind.type === node.type)) }));
  let y = at.y;
  for (;;) {
    const inTheWay = cards.find(card => Math.abs(card.x - at.x) < CARD.width + GAP.y && y < card.bottom + GAP.y && card.y < y + height + GAP.y);
    if (!inTheWay) return { x: at.x, y };
    y = Math.ceil((inTheWay.bottom + GAP.y) / GRID) * GRID;
  }
}

/**
 * The commands that put a new node where it belongs, in one step:
 * - behind an output, connected to it;
 * - into a line, between the two it connects; what comes after moves on when
 *   there is no room;
 * - after a node: at its first way out that leads nowhere yet and fits, else
 *   into the line that leaves it, else as one more branch. When nothing fits
 *   it stands beside the node, not connected, and `refusal` says why;
 * - at a place, or below everything else, not connected.
 * Without commands it cannot go there, and `refusal` says why. Pure.
 */
export function insertCommands(
  doc: GraphDoc, kinds: readonly GraphNodeKind[], node: { id: string; type: string; config: Record<string, unknown> }, at: InsertAt,
): { commands: EditCommand[]; refusal: Refusal | null } {
  const kindOf = (id: string) => kinds.find(kind => kind.type === doc.nodes.find(one => one.id === id)?.type);
  const kind = kinds.find(one => one.type === node.type);
  const height = cardHeight(kind);
  const add = (place: Point): EditCommand => ({ op: 'add', path: '/nodes/-', value: { ...node, ports: freePlace(doc, kinds, height, { x: onGrid(place.x), y: onGrid(place.y) }) } });
  const beside = (id: string): Point => {
    const { x, y } = doc.nodes.find(one => one.id === id)?.ports ?? { x: 0, y: 0 };
    return { x: x + CARD.width + GAP.x, y };
  };
  const refused = (refusal: Refusal) => ({ commands: [], refusal });

  if (!kind) return refused({ key: 'graphCanvas.refuse.noInput' });
  if (at && 'after' in at) {
    const type = outputsOf(kindOf(at.after.node)).find(port => port.name === at.after.port)?.portType ?? 'any';
    const input = inputFor(kind, type);
    if (!input) return refused(kind.isEntry || !kind.inputs.length ? { key: 'graphCanvas.refuse.entry' } : typesApart(type, kind.inputs[0].portType));
    return { commands: [add(beside(at.after.node)), connectCommand(at.after, { node: node.id, port: input.name })], refusal: null };
  }
  if (at && 'line' in at) {
    const line = doc.edges[at.line];
    if (!line) return insertCommands(doc, kinds, node, null);
    const before = insertCommands(doc, kinds, node, { after: { node: line.from_node, port: line.from_port } });
    if (before.refusal) return before;
    const needs = kindOf(line.to_node)?.inputs.find(port => port.name === line.to_port)?.portType ?? 'any';
    const output = kind.outputs.find(port => portsCompatible(port.portType, needs));
    if (!output) return refused(typesApart(kind.outputs[0]?.portType ?? 'json', needs));
    const start = beside(line.from_node);
    const next = doc.nodes.find(one => one.id === line.to_node)?.ports ?? start;
    // What comes after moves on together, unless it is drawn before the step it follows.
    const short = next.x > start.x - CARD.width ? start.x + CARD.width + GAP.x - next.x : 0;
    const moved = short > 0 ? doc.nodes.flatMap((one, index) => (one.ports.x >= next.x && reaches(doc.edges, line.to_node, one.id) ? [index] : [])) : [];
    const later = moved.reduce((now, index) => applyCommand(now, moveNodeCommand(now, index, now.nodes[index].ports.x + short, now.nodes[index].ports.y)), doc);
    return {
      commands: [
        ...moved.map(index => moveNodeCommand(doc, index, doc.nodes[index].ports.x + short, doc.nodes[index].ports.y)),
        { op: 'add', path: '/nodes/-', value: { ...node, ports: freePlace(later, kinds, height, { x: start.x, y: next.y }) } },
        { op: 'remove', path: `/edges/${at.line}` },
        ...before.commands.slice(1),
        connectCommand({ node: node.id, port: output.name }, { node: line.to_node, port: line.to_port }),
      ],
      refusal: null,
    };
  }
  if (at && 'node' in at && !kind.isEntry) {
    const from = outputsOf(kindOf(at.node)).filter(port => port.name !== ON_ERROR_PORT);
    const lines = (port: string) => doc.edges.flatMap((edge, index) => (edge.from_node === at.node && edge.from_port === port ? [index] : []));
    const fitting = from.filter(port => inputFor(kind, port.portType));
    const free = fitting.find(port => !lines(port.name).length);
    if (free) return insertCommands(doc, kinds, node, { after: { node: at.node, port: free.name } });
    for (const port of fitting) {
      const [line, ...more] = lines(port.name);
      const between = more.length ? null : insertCommands(doc, kinds, node, { line });
      if (between?.commands.length) return between;
    }
    if (fitting.length) return insertCommands(doc, kinds, node, { after: { node: at.node, port: fitting[0].name } });
    const [out, needs] = [from[0]?.portType, kind.inputs[0]?.portType];
    return { commands: [add(beside(at.node))], refusal: out && needs ? typesApart(out, needs) : null };
  }
  if (at && 'place' in at) return { commands: [add(at.place)], refusal: null };
  const lowest = Math.max(0, ...doc.nodes.map(one => one.ports.y + cardHeight(kindOf(one.id)) + GAP.y));
  return { commands: [add({ x: Math.min(...doc.nodes.map(one => one.ports.x), doc.nodes.length ? Infinity : 40), y: lowest || 40 })], refusal: null };
}

/** How far a wire swings out before it turns back. */
const TURN = 40;

/** The height a wire runs at when it goes back to an earlier card: below both, the further it goes the lower. */
function lowOf(a: Point, b: Point): number {
  return Math.max(a.y, b.y) + 30 + Math.min(24, (a.x - b.x) / 30);
}

/** A smooth wire between two points; one that goes back runs below the cards, not behind them. Pure. */
export function wirePath(a: Point, b: Point): string {
  if (b.x < a.x) {
    const low = lowOf(a, b);
    return `M ${a.x} ${a.y} C ${a.x + TURN} ${a.y}, ${a.x + TURN} ${low}, ${a.x} ${low}`
      + ` L ${b.x} ${low} C ${b.x - TURN} ${low}, ${b.x - TURN} ${b.y}, ${b.x} ${b.y}`;
  }
  const dx = Math.max(TURN, Math.abs(b.x - a.x) / 2);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

/** The middle of that wire, where its name stands. Pure. */
export function wireMiddle(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: b.x < a.x ? lowOf(a, b) : (a.y + b.y) / 2 };
}

/** The box around a group's nodes, with a margin. `null` for an empty group. Pure. */
export function groupBox(
  doc: GraphDoc, kinds: readonly GraphNodeKind[], group: GraphDocGroup, margin = 16,
): { x: number; y: number; width: number; height: number } | null {
  const members = doc.nodes.filter(n => group.nodes.includes(n.id));
  if (!members.length) return null;
  const kindOf = (n: GraphDocNode) => kinds.find(k => k.type === n.type);
  const x0 = Math.min(...members.map(n => n.ports.x)) - margin;
  const y0 = Math.min(...members.map(n => n.ports.y)) - margin - 20;
  const x1 = Math.max(...members.map(n => n.ports.x + CARD.width)) + margin;
  const y1 = Math.max(...members.map(n => n.ports.y + cardHeight(kindOf(n)))) + margin;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
