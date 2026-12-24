import { describe, expect, it } from 'vitest';
import { creatable, listedType, menuIcon, menuLabel, menuPages, narrowMenu, prepareMenu, trailTo } from './menu';
import type { SidebarItem } from './services/admin.service';

function item(name: string, route: string, child: SidebarItem[] = [], more: Partial<SidebarItem> = {}): SidebarItem {
  return { id: name, name, route, icon: '', color: '', child, ...more };
}

const MENU = [
  item('Home', '/xrm/dashboard'),
  item('Sales', '', [
    item('Opportunities', '/xrm/entity/opportunity/list', [], { creates: 'Opportunity' }),
    item('Accounts', '/xrm/entity/account/list', [], { creates: 'Account' }),
    item('Forecast', '/xrm/sales/forecast'),
    item('Planning', '', [item('Territories', '/xrm/entity/territory/list', [], { creates: 'Territory' })]),
  ], { icon: 'la-chart-line' }),
  item('Administration', '/xrm/admin/console', [
    item('Data', '', [item('Record types', '/xrm/admin/entities'), item('Type details', '/xrm/admin/entities/details')]),
  ]),
];
const names = (items: readonly SidebarItem[]): string[] => items.map(i => i.name);

describe('menu names and icons', () => {
  it('reads a built-in entry in Arabic and leaves an administrator\'s own name alone', () => {
    expect(menuLabel('Opportunities', 'en')).toBe('Opportunities');
    expect(menuLabel('Opportunities', 'ar')).not.toBe('Opportunities');
    expect(menuLabel('Najd price lists', 'ar')).toBe('Najd price lists');
  });

  it('draws the icon a pack wrote without its font, and one for an entry without any', () => {
    expect(menuIcon('la-truck', false)).toBe('las la-truck');
    expect(menuIcon('lab la-whatsapp', false)).toBe('lab la-whatsapp');
    expect(menuIcon('', true)).toBe('las la-folder');
    expect(menuIcon(null, false)).toBe('las la-list');
  });

  it('gives an entry without an icon the one of its area', () => {
    const [, sales] = prepareMenu(MENU, 'en');
    expect(sales.icon).toBe('las la-chart-line');
    expect(sales.child[0].icon).toBe('las la-chart-line');
  });
});

describe('trailTo', () => {
  it('counts a record as part of its list', () => {
    expect(names(trailTo(MENU, '/xrm/entity/opportunity/form?id=1'))).toEqual(['Sales', 'Opportunities']);
    expect(names(trailTo(MENU, '/xrm/entity/opportunity/list'))).toEqual(['Sales', 'Opportunities']);
  });

  it('takes the entry that says the most about the address', () => {
    expect(names(trailTo(MENU, '/xrm/admin/entities/details/7'))).toEqual(['Administration', 'Data', 'Type details']);
    expect(names(trailTo(MENU, '/xrm/admin/entities/other'))).toEqual(['Administration', 'Data', 'Record types']);
  });

  it('never mistakes a longer name for the same page', () => {
    expect(trailTo(MENU, '/xrm/entity/account_plan/list')).toEqual([]);
  });
});

describe('what the menu offers', () => {
  it('lists every page once, with the area it stands in', () => {
    const pages = menuPages([...MENU, item('Again', '', [item('Accounts', '/xrm/entity/account/list')])]);
    expect(pages.filter(p => p.route === '/xrm/entity/account/list').map(p => p.where)).toEqual([['Sales']]);
    expect(pages.find(p => p.name === 'Record types')?.where).toEqual(['Administration', 'Data']);
  });

  it('offers to create the everyday records only, by area', () => {
    expect(creatable(MENU)).toEqual([{
      id: 'Sales', name: 'Sales', icon: 'la-chart-line',
      kinds: [{ entity: 'opportunity', name: 'Opportunity' }, { entity: 'account', name: 'Account' }],
    }]);
  });

  it('knows a record list by its address', () => {
    expect(listedType('/xrm/entity/service_ticket/list')).toBe('service_ticket');
    expect(listedType('/xrm/entity/service_ticket/form')).toBeNull();
    expect(listedType('/xrm/sales/forecast')).toBeNull();
    expect(listedType(undefined)).toBeNull();
  });

  it('narrows to an app\'s record types, keeps other pages and drops an empty area', () => {
    const narrow = narrowMenu(MENU, ['account']);
    expect(names(narrow)).toEqual(['Home', 'Sales', 'Administration']);
    expect(names(narrow[1].child)).toEqual(['Accounts', 'Forecast']);
  });
});
