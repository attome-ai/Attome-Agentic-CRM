import type { EntityDetail, EntityMeta, RelationshipDef } from '@attome/xrm/core/admin/data';

/** What a record type is to the one in the middle: it is looked up, looks this one up, is linked many to many, or one extends the other. */
export type DiagramRole = 'center' | 'lookup' | 'child' | 'related' | 'base' | 'derived';

export interface DiagramNode {
  key: string;
  logicalname: string;
  label: string;
  role: DiagramRole;
  x: number;
  y: number;
  /** Set only on the box that stands for the ones left out: how many they are. */
  more?: number;
}

export interface DiagramEdge {
  from: string;
  to: string;
  /** `extends` edges are drawn dashed. */
  kind: 'lookup' | 'extends' | 'relationship';
  /** The fields or the link it goes through. */
  label: string;
  path: string;
}

export interface Diagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  width: number;
  height: number;
}

export const DIAGRAM_WIDTH = 900;
export const NODE = { width: 176, height: 36 } as const;
const ROW = 50;
const TOP = NODE.height / 2 + 4;
/** How many boxes stand on a side before the rest become "n more". */
const ON_A_SIDE = 7;
/** How many extending record types stand beside each other. */
const IN_A_ROW = 4;

interface Neighbour { other: string; role: DiagramRole; via: string[] }

function neighbours(role: DiagramRole, pairs: readonly { other: string; via: string }[], name: (of: string) => string): Neighbour[] {
  const found = new Map<string, Neighbour>();
  for (const { other, via } of pairs) {
    const known = found.get(other);
    if (known) known.via.push(via);
    else found.set(other, { other, role, via: [via] });
  }
  return [...found.values()].sort((a, b) => name(a.other).localeCompare(name(b.other)));
}

/**
 * What stands around `center`: what it looks up on the inline end; what looks
 * it up, and its many-to-many partners, on the inline start; what it extends
 * above and what extends it below. In a right-to-left language every x is
 * mirrored. Past seven boxes a side ends in "n more", unless `everything` is
 * wanted. Pure.
 */
export function layoutDiagram(
  center: EntityMeta,
  detail: EntityDetail | null,
  all: readonly EntityMeta[],
  relationships: readonly RelationshipDef[],
  rtl: boolean,
  everything = false,
): Diagram {
  const byName = new Map(all.map(e => [e.logicalname, e]));
  const name = (of: string) => byName.get(of)?.name ?? of;
  const self = center.logicalname;

  const end = neighbours('lookup', (detail?.attributes ?? [])
    .filter(a => a.is_active && !!a.lookup_entity_name && a.lookup_entity_name !== self)
    .map(a => ({ other: a.lookup_entity_name!, via: a.name })), name);
  const start = [
    ...neighbours('related', relationships
      .filter(r => r.is_active && (r.entity_a === self) !== (r.entity_b === self))
      .map(r => ({ other: r.entity_a === self ? r.entity_b : r.entity_a, via: r.name })), name),
    ...neighbours('child', (detail?.referenced_by ?? [])
      .filter(r => r.entity !== self)
      .map(r => ({ other: r.entity, via: r.attribute_name })), name),
  ];
  const base = center.extends_entity_id ? all.find(e => e.id === center.extends_entity_id) ?? null : null;
  const derived = all.filter(e => e.extends_entity_id === center.id);

  const kept = (side: readonly Neighbour[]) => (everything || side.length <= ON_A_SIDE ? side : side.slice(0, ON_A_SIDE - 1));
  const sides = [
    { all: start, kept: kept(start), x: NODE.width / 2 + 4, inner: NODE.width / 2, from: -NODE.width / 2 },
    { all: end, kept: kept(end), x: DIAGRAM_WIDTH - NODE.width / 2 - 4, inner: -NODE.width / 2, from: NODE.width / 2 },
  ];
  const rows = Math.max(1, ...sides.map(side => side.kept.length + (side.kept.length < side.all.length ? 1 : 0)));
  const middle = { x: DIAGRAM_WIDTH / 2, y: Math.max(TOP + (base ? ROW * 1.5 : 0), TOP + ((rows - 1) * ROW) / 2) };

  const x = (logical: number) => (rtl ? DIAGRAM_WIDTH - logical : logical);
  const nodes: DiagramNode[] = [];
  const edges: DiagramEdge[] = [];
  const place = (role: DiagramRole, logicalname: string, at: number, y: number, more?: number) =>
    nodes.push({ key: `${role}:${logicalname}`, logicalname, label: name(logicalname), role, x: x(at), y, ...(more ? { more } : {}) });

  place('center', self, middle.x, middle.y);
  for (const side of sides) {
    const drawn = side.kept.length + (side.kept.length < side.all.length ? 1 : 0);
    const top = middle.y - ((drawn - 1) * ROW) / 2;
    const curve = (y: number) => {
      const [a, b] = [middle.x + side.from, side.x + side.inner];
      const half = (a + b) / 2;
      return `M${x(a)} ${middle.y}C${x(half)} ${middle.y} ${x(half)} ${y} ${x(b)} ${y}`;
    };
    side.kept.forEach((one, i) => {
      const y = top + i * ROW;
      place(one.role, one.other, side.x, y);
      edges.push({ from: self, to: one.other, kind: one.role === 'related' ? 'relationship' : 'lookup', label: one.via.join(', '), path: curve(y) });
    });
    if (drawn > side.kept.length) {
      const y = top + side.kept.length * ROW;
      place(side.all[side.kept.length].role, '', side.x, y, side.all.length - side.kept.length);
      edges.push({ from: self, to: '', kind: 'lookup', label: '', path: curve(y) });
    }
  }
  if (base) {
    place('base', base.logicalname, middle.x, TOP);
    edges.push({ from: self, to: base.logicalname, kind: 'extends', label: '', path: `M${x(middle.x)} ${middle.y - NODE.height / 2}V${TOP + NODE.height / 2}` });
  }
  let bottom = Math.max(middle.y, middle.y + ((rows - 1) * ROW) / 2);
  derived.forEach((one, i) => {
    const row = Math.floor(i / IN_A_ROW);
    const beside = Math.min(IN_A_ROW, derived.length - row * IN_A_ROW);
    const at = (DIAGRAM_WIDTH / (beside + 1)) * ((i % IN_A_ROW) + 1);
    const y = middle.y + ((rows - 1) * ROW) / 2 + ROW * (1.5 + row);
    bottom = y;
    place('derived', one.logicalname, at, y);
    const [a, b] = [middle.y + NODE.height / 2, y - NODE.height / 2];
    edges.push({ from: one.logicalname, to: self, kind: 'extends', label: '', path: `M${x(at)} ${b}C${x(at)} ${(a + b) / 2} ${x(middle.x)} ${(a + b) / 2} ${x(middle.x)} ${a}` });
  });
  return { nodes, edges, width: DIAGRAM_WIDTH, height: bottom + NODE.height / 2 + 4 };
}
