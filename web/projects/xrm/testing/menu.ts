import type { EnvironmentProviders, Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AdminService, MenuService, SidebarItem } from '@attome/xrm/core/admin/data';
import { Observable, of } from 'rxjs';
import { pageProviders } from './page-providers';

export function menuItem(name: string, route: string, child: SidebarItem[] = [], more: Partial<SidebarItem> = {}): SidebarItem {
  return { id: name, name, route, icon: 'la-star', color: '', child, ...more };
}

/** A small menu: the working day, two areas and Administration. */
export const TEST_MENU: SidebarItem[] = [
  menuItem('Home', '/xrm/dashboard'),
  menuItem('Sales', '', [
    menuItem('Opportunities', '/xrm/entity/opportunity/list', [], { creates: 'Opportunity' }),
    menuItem('Accounts', '/xrm/entity/account/list', [], { creates: 'Account' }),
    menuItem('Planning', '', [menuItem('Territories', '/xrm/entity/territory/list')]),
  ]),
  menuItem('Service', '', [menuItem('Tickets', '/xrm/entity/service_ticket/list')]),
  menuItem('Administration', '/xrm/admin/console', [menuItem('People', '', [menuItem('Users', '/xrm/entity/user_account/list')])]),
];

/** What a part of the shell needs in a test: the real menu over `menu`, and addresses that all exist. */
export function menuProviders(
  menu: SidebarItem[] | (() => Observable<SidebarItem[]>) = TEST_MENU, api: Record<string, unknown> = {},
): (EnvironmentProviders | Provider)[] {
  return [
    ...pageProviders(api),
    provideRouter([{ path: '**', children: [] }]),
    { provide: AdminService, useValue: {
      getSidebar: typeof menu === 'function' ? menu : () => of(menu),
      getAppMenu: (id: string) => of({ id, name: id, groups: [], landing: null }), countAppOpen: () => of({}),
    } },
  ];
}

/** Opens `url`, and lets the menu see it. */
export async function openPage(url: string): Promise<void> {
  const menu = TestBed.inject(MenuService);
  await TestBed.inject(Router).navigateByUrl(url);
  menu.url.set(url);
  TestBed.tick();
}
