import type { InfluenceLink, OrgNode } from './orgchart.service';

/** A card's size and the gaps between cards, in chart units. */
export const CARD_W = 180;
export const CARD_H = 72;
const GAP_X = 24;
const GAP_Y = 40;
/** How many stand side by side under the trees, at least. */
const ACROSS = 4;

/** A card where the layout put it, and whom this person reports to. */
export interface PlacedCard {
  node: OrgNode;
  lead: OrgNode | null;
  x: number;
  y: number;
}

/** A line from one card to another. */
export interface ChartLine {
  from: string;
  to: string;
  path: string;
}

/** The laid-out chart. */
export interface ChartLayout {
  cards: PlacedCard[];
  /** From a manager to who reports to them. */
  connectors: ChartLine[];
  width: number;
  height: number;
  /** How much height each card has. */
  tall: number;
}

/** Whether somebody reports to this person. Pure. */
export function isLead(person: OrgNode): boolean {
  return person.children.length > 0 || !!person.collapsed_children;
}

/**
 * Lays the trees out top-down: each leaf takes the next slot, a manager is
 * centred over their reports, and trees sit side by side. People with nobody
 * above or below stand in rows under the trees. In right to left the x axis
 * is mirrored, so the first report is on the right. Pure.
 */
export function layoutChart(roots: readonly OrgNode[], rtl: boolean, tall = CARD_H): ChartLayout {
  const cards: PlacedCard[] = [];
  const [column, row] = [CARD_W + GAP_X, tall + GAP_Y];
  let next = 0;
  let rows = 0;
  const place = (node: OrgNode, lead: OrgNode | null, level: number): number => {
    rows = Math.max(rows, level + 1);
    const card: PlacedCard = { node, lead, x: next, y: level * row };
    cards.push(card);
    if (node.children.length) {
      const under = node.children.map(child => place(child, node, level + 1));
      card.x = (under[0] + under[under.length - 1]) / 2;
    } else {
      next += column;
    }
    return card.x;
  };
  for (const root of roots) if (isLead(root)) place(root, null, 0);
  const single = roots.filter(root => !isLead(root));
  const across = Math.max(ACROSS, next / column);
  single.forEach((node, at) => cards.push({ node, lead: null, x: (at % across) * column, y: (rows + Math.floor(at / across)) * row }));
  rows += Math.ceil(single.length / across);
  const width = Math.max(0, Math.max(next, Math.min(single.length, across) * column) - GAP_X);
  if (rtl) for (const card of cards) card.x = width - card.x - CARD_W;

  const at = new Map(cards.map(card => [card.node.id, card]));
  const connectors = cards.flatMap(card => card.node.children.flatMap(child => {
    const to = at.get(child.id);
    if (!to) return [];
    const [x, y] = [card.x + CARD_W / 2, card.y + tall];
    return [{ from: card.node.id, to: child.id, path: `M${x},${y} V${(y + to.y) / 2} H${to.x + CARD_W / 2} V${to.y}` }];
  }));
  return { cards, connectors, width, height: Math.max(0, rows * row - GAP_Y), tall };
}

/**
 * Curves from one card to the edge of another, where an arrow ends them. A
 * line bows to its left, so two people who influence each other have two
 * lines, and high enough to pass over a card between them. Pure.
 */
export function influenceLines(layout: ChartLayout, links: readonly InfluenceLink[]): ChartLine[] {
  const at = new Map(layout.cards.map(card => [card.node.id, card]));
  return links.flatMap(link => {
    const [a, b] = [at.get(link.from_contact), at.get(link.to_contact)];
    if (!a || !b || a === b) return [];
    const [x1, y1] = [a.x + CARD_W / 2, a.y + layout.tall / 2];
    const [x2, y2] = [b.x + CARD_W / 2, b.y + layout.tall / 2];
    const [dx, dy] = [x2 - x1, y2 - y1];
    const length = Math.hypot(dx, dy);
    const bow = length > CARD_W + GAP_X ? layout.tall + GAP_Y : GAP_Y;
    const [cx, cy] = [(x1 + x2) / 2 + (dy / length) * bow, (y1 + y2) / 2 - (dx / length) * bow];
    // Where the way from the bow to the middle of the card meets its edge.
    const [ex, ey] = [x2 - cx, y2 - cy];
    const share = Math.min(1, CARD_W / 2 / Math.abs(ex || 1), layout.tall / 2 / Math.abs(ey || 1));
    const round = (value: number): number => Math.round(value * 10) / 10;
    return [{ from: link.from_contact, to: link.to_contact, path: `M${round(x1)},${round(y1)} Q${round(cx)},${round(cy)} ${round(x2 - ex * share)},${round(y2 - ey * share)}` }];
  });
}

/** Whether a person matches what is looked for, by name, title or department. Pure. */
export function matches(person: OrgNode, query: string): boolean {
  const wanted = query.trim().toLocaleLowerCase();
  if (!wanted) return false;
  return [person.full_name, person.job_title, person.department, person.department_ar]
    .some(value => !!value && value.toLocaleLowerCase().includes(wanted));
}

/** Everybody in these trees, the managers first. Pure. */
export function everybody(roots: readonly OrgNode[]): OrgNode[] {
  return roots.flatMap(person => [person, ...everybody(person.children)]);
}

/** Whether `other` is `person` or reports to them, however far down. Pure. */
export function isUnder(roots: readonly OrgNode[], person: string, other: string): boolean {
  const start = everybody(roots).find(one => one.id === person);
  return person === other || (!!start && everybody(start.children).some(one => one.id === other));
}
