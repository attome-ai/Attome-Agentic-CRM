import type { SidebarAdminItem } from '@attome/xrm/core/admin/data';
import { describe, expect, it } from 'vitest';
import { menuRows, placeBetween, readRoute, standsIn, writeRoute } from './menu-entries';

const VIEW = '0190f1a0-0000-7000-8000-000000000001';
const entry = (id: string, parent_ref: string | null, display_order: number, more: Partial<SidebarAdminItem> = {}) =>
  ({ id, name: id, parent_ref, display_order, is_active: true, is_disabled: false, route: `/xrm/${id}`, privilege_ids: [], row_version: 1, owner_layer: 'project', ...more }) as SidebarAdminItem;
const MENU = [
  entry('sales', null, 100, { route: null }), entry('quotes', 'sales', 20), entry('deals', 'sales', 10), entry('old', 'sales', 30, { is_active: false }),
  entry('set up', 'sales', 40, { route: null }), entry('prices', 'set up', 10), entry('home', null, 10),
];
const rows = (more: object = {}) => menuRows(MENU, { nameOf: item => item.name, isOpen: () => false, all: false, ...more });

describe('entries of the menu', () => {
  it.each([null, '/xrm/entity/quote/list', `/xrm/entity/quote/list?view=${VIEW}`, `/xrm/dashboard/view?id=${VIEW}`, '/xrm/service/queues?tab=2'])('reads %s and writes it back', route => {
    expect(writeRoute(readRoute(route))).toBe(route);
  });

  it('knows a list, a dashboard and any other page', () => {
    expect(readRoute(`/xrm/entity/quote/list?view=${VIEW}`)).toMatchObject({ opens: 'list', entity: 'quote', view: VIEW });
    expect(readRoute(`/xrm/dashboard/view?id=${VIEW}`)).toMatchObject({ opens: 'dashboard', dashboard: VIEW });
    // A list that is narrowed some other way is kept as it was written.
    expect(readRoute('/xrm/entity/quote/list?q=abc')).toMatchObject({ opens: 'address', address: '/xrm/entity/quote/list?q=abc' });
    expect(writeRoute({ ...readRoute(null), opens: 'list' })).toBe('');
  });

  it('shows closed areas closed, and the order of the menu', () => {
    expect(rows().map(row => row.item.id)).toEqual(['home', 'sales']);
    const open = rows({ isOpen: (id: string) => id === 'sales' });
    expect(open.map(row => [row.item.id, row.depth])).toEqual([['home', 0], ['sales', 0], ['deals', 1], ['quotes', 1], ['set up', 1]]);
    expect(open[2].above).toBeNull();
    expect(open[2].below?.id).toBe('quotes');
    expect(rows({ isOpen: () => true, all: true }).map(row => row.item.id)).toContain('old');
  });

  it('finds an entry inside a closed area', () => {
    expect(rows({ text: 'PRI' }).map(row => row.item.id)).toEqual(['sales', 'set up', 'prices']);
  });

  it('finds a number between two entries', () => {
    expect(placeBetween(10, 20)).toBe(15);
    expect(placeBetween(undefined, 20)).toBe(10);
    expect(placeBetween(20, undefined)).toBe(30);
    expect(placeBetween(undefined, undefined)).toBe(10);
  });

  it('knows what stands in an area', () => {
    expect(standsIn(MENU, 'prices', 'sales')).toBe(true);
    expect(standsIn(MENU, 'home', 'sales')).toBe(false);
  });
});
