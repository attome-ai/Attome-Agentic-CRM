import type { SidebarItem } from '@attome/xrm/core/admin/data';
import { describe, expect, it } from 'vitest';
import { homeShortcuts } from './home-shortcuts';

const item = (name: string, route: string | null, child: SidebarItem[] = [], extra: object = {}): SidebarItem =>
  ({ id: name, name, route, icon: '', child, is_disabled: false, ...extra }) as unknown as SidebarItem;

describe('homeShortcuts', () => {
  it('offers the everyday lists the menu holds, in working order', () => {
    const menu = [
      item('Access', null, [item('Users', '/xrm/entity/user_account/list')]),
      item('CRM', null, [
        item('Accounts', '/xrm/entity/account/list'),
        item('Leads', '/xrm/entity/lead/list'),
        item('Quotes', '/xrm/entity/quote/list', [], { is_disabled: true }),
      ], { icon: 'las la-address-book' }),
    ];
    expect(homeShortcuts(menu).map(s => [s.entity, s.icon])).toEqual([
      ['lead', 'las la-address-book'], ['account', 'las la-address-book'],
    ]);
  });

  it('offers nothing for an empty menu', () => {
    expect(homeShortcuts([])).toEqual([]);
  });
});
