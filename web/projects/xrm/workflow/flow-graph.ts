import {
  type EditCommand, type GraphDoc, type GraphDocNode, type GraphNodeKind, type PortRef, checkConnection, escapeSegment, outputsOf,
} from '@attome/xrm/canvas';

/** How far apart steps stand that nobody has placed yet, and from the edge. */
const APART = { x: 280, y: 160 } as const;
const EDGE = 40;

const isPlaced = ({ ports }: GraphDocNode): boolean => typeof ports?.x === 'number' && typeof ports.y === 'number';

/** Each step's column: how many steps lie before it on the longest way to it. */
function columnsOf({ nodes, edges }: GraphDoc): ReadonlyMap<string, number> {
  const columns = new Map(nodes.map(node => [node.id, 0]));
  // At most once for each step: on a loop it would never end by itself.
  let rounds = nodes.length;
  for (let moved = true; moved && rounds > 0; rounds--) {
    moved = false;
    for (const { from_node, to_node } of edges) {
      const [from, to] = [columns.get(from_node), columns.get(to_node)];
      if (from === undefined || to === undefined || to > from) continue;
      columns.set(to_node, from + 1);
      moved = true;
    }
  }
  return columns;
}

/** A stored flow as it is drawn: every step has settings and a place, those without one after the steps before them. Pure. */
export function placedGraph(graph: unknown): GraphDoc {
  const { nodes, edges, ...more } = (graph && typeof graph === 'object' ? graph : {}) as Partial<GraphDoc>;
  const doc: GraphDoc = { ...more, nodes: Array.isArray(nodes) ? nodes : [], edges: Array.isArray(edges) ? edges : [] };
  const below = Math.max(0, ...doc.nodes.filter(isPlaced).map(({ ports }) => ports.y + APART.y));
  const columns = columnsOf(doc);
  const filled = new Map<number, number>();
  return {
    ...doc,
    nodes: doc.nodes.map(node => {
      const config = node.config && typeof node.config === 'object' && !Array.isArray(node.config) ? node.config : {};
      if (isPlaced(node)) return { ...node, config };
      const column = columns.get(node.id) ?? 0;
      const row = filled.get(column) ?? 0;
      filled.set(column, row + 1);
      return { ...node, config, ports: { ...node.ports, x: EDGE + column * APART.x, y: EDGE + below + row * APART.y } };
    }),
  };
}

/**
 * The steps in the order they run: each after those that lead to it, else as
 * they were added; one on a loop comes last, not lost. Pure.
 */
export function stepOrder({ nodes, edges }: GraphDoc): GraphDocNode[] {
  const waiting = new Map(nodes.map(node => [node.id, 0]));
  for (const { from_node, to_node } of edges) {
    if (waiting.has(to_node) && waiting.has(from_node)) waiting.set(to_node, (waiting.get(to_node) ?? 0) + 1);
  }
  const [ordered, left] = [[] as GraphDocNode[], [...nodes]];
  while (left.length) {
    const at = left.findIndex(node => waiting.get(node.id) === 0);
    const [node] = left.splice(Math.max(0, at), 1);
    ordered.push(node);
    for (const { from_node, to_node } of edges) {
      if (from_node === node.id && waiting.has(to_node)) waiting.set(to_node, (waiting.get(to_node) ?? 0) - 1);
    }
  }
  return ordered;
}

/** What can be led to one of a step's ways in, in the order the steps run. Pure. */
export function sourcesFor(doc: GraphDoc, kinds: readonly GraphNodeKind[], to: PortRef): PortRef[] {
  return stepOrder(doc).flatMap(({ id, type }) => outputsOf(kinds.find(kind => kind.type === type)).map(port => ({ node: id, port: port.name })))
    .filter(from => !checkConnection(doc, kinds, from, to));
}

type Settings = Readonly<Record<string, unknown>>;

/** The edit that turns a step's settings at `path` into others; null when there are none there yet. Pure. */
export function settingCommands(path: string, before: Settings | null, after: Settings): EditCommand[] {
  if (!before) return [{ op: 'set', path, value: after }];
  const at = (key: string) => `${path}/${escapeSegment(key)}`;
  return [
    ...Object.keys(before).filter(key => !(key in after)).map((key): EditCommand => ({ op: 'remove', path: at(key) })),
    ...Object.entries(after).filter(([key, value]) => before[key] !== value).map(([key, value]): EditCommand => ({ op: 'set', path: at(key), value })),
  ];
}
