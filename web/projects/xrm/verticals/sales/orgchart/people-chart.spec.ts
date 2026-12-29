import { describe, expect, it } from 'vitest';

import type { OrgNode } from './orgchart.service';
import { CARD_H, CARD_W, everybody, influenceLines, isUnder, layoutChart, matches } from './people-chart';

const person = (id: string, name: string, children: OrgNode[] = []): OrgNode => ({ id, full_name: name, is_former_employee: false, children });
const ceo = (): OrgNode => person('ceo', 'Ceo', [person('a', 'Amal'), person('b', 'Badr')]);
type Layout = ReturnType<typeof layoutChart>;
const at = (layout: Layout, id: string) => layout.cards.find(card => card.node.id === id)!;

describe('layoutChart', () => {
  it('centres a manager over the reports, the manager first', () => {
    const layout = layoutChart([ceo()], false);
    expect(layout.cards.map(card => [card.node.id, card.lead?.id])).toEqual([['ceo', undefined], ['a', 'ceo'], ['b', 'ceo']]);
    expect(at(layout, 'a').x).toBeLessThan(at(layout, 'b').x);
    expect(at(layout, 'ceo').x).toBe((at(layout, 'a').x + at(layout, 'b').x) / 2);
    expect(at(layout, 'a').y).toBeGreaterThan(at(layout, 'ceo').y + CARD_H);
    expect(layout.connectors.map(line => line.to)).toEqual(['a', 'b']);
    expect(layout.width).toBe(2 * CARD_W + 24);
  });

  it('is mirrored in right to left', () => {
    const [ltr, rtl] = [layoutChart([ceo()], false), layoutChart([ceo()], true)];
    expect(at(rtl, 'a').x).toBeGreaterThan(at(rtl, 'b').x);
    expect(at(rtl, 'a').x).toBe(ltr.width - at(ltr, 'a').x - CARD_W);
    expect(at(rtl, 'ceo').x).toBe(at(ltr, 'ceo').x);
  });

  it('puts people without a line in rows of four under the trees', () => {
    const single = ['1', '2', '3', '4', '5'].map(id => person(id, id));
    const layout = layoutChart([single[0], ceo(), ...single.slice(1)], false);
    const rows = [...new Set(layout.cards.map(card => card.y))].sort((one, other) => one - other);
    expect(rows.map(y => layout.cards.filter(card => card.y === y).map(card => card.node.id))).toEqual([['ceo'], ['a', 'b'], ['1', '2', '3', '4'], ['5']]);
    expect(layout.width).toBe(4 * CARD_W + 3 * 24);
    expect(layout.height).toBe(rows[3] + CARD_H);
    expect(layoutChart([], false)).toMatchObject({ width: 0, height: 0 });
  });
});

describe('influenceLines', () => {
  const layout = layoutChart([person('a', 'A'), person('b', 'B'), person('c', 'C')], false);
  const numbers = (path: string) => path.match(/-?[\d.]+/g)!.map(Number);

  it('ends at the edge of the card, and bows the other way for the way back', () => {
    const [there, back] = influenceLines(layout, [{ from_contact: 'a', to_contact: 'b' }, { from_contact: 'b', to_contact: 'a' }]).map(line => numbers(line.path));
    const middle = CARD_H / 2;
    expect(there[4]).toBe(at(layout, 'b').x);
    expect(there[3]).toBeLessThan(middle);
    expect(back[4]).toBe(at(layout, 'a').x + CARD_W);
    expect(back[3]).toBeGreaterThan(middle);
  });

  it('passes over a card between them, and needs both people', () => {
    const lines = influenceLines(layout, [{ from_contact: 'a', to_contact: 'c' }, { from_contact: 'a', to_contact: 'gone' }]);
    expect(lines.map(line => line.to)).toEqual(['c']);
    // The top of a curve lies halfway between its ends and the point that pulls it.
    const [, y1, , pull] = numbers(lines[0].path);
    expect((y1 + pull) / 2).toBeLessThan(0);
  });
});

describe('people', () => {
  it('are found by name, title and department', () => {
    const huda = { ...person('x', 'Huda Saleh'), job_title: 'Head of IT', department_ar: 'تقنية المعلومات' };
    expect(['huda', ' it ', 'تقنية', '', 'sales'].map(query => matches(huda, query))).toEqual([true, true, true, false, false]);
  });

  it('cannot report to somebody under them', () => {
    expect(isUnder([ceo()], 'ceo', 'b')).toBe(true);
    expect(isUnder([ceo()], 'a', 'a')).toBe(true);
    expect(isUnder([ceo()], 'a', 'b')).toBe(false);
    expect(everybody([ceo()]).map(one => one.id)).toEqual(['ceo', 'a', 'b']);
  });
});
