import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { LangService } from '@attome/base';
import { Observable, Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminService, SidebarItem } from './admin.service';
import { MenuService } from './menu.service';

const page = (name: string, route: string, child: SidebarItem[] = [], creates?: string): SidebarItem =>
  ({ id: name, name, route, icon: 'la-star', color: '', child, creates });

const MENU = [
  page('Home', '/xrm/dashboard'),
  page('Sales', '', [page('Accounts', '/xrm/entity/account/list', [], 'Account'), page('Leads', '/xrm/entity/lead/list')]),
  page('Administration', '/xrm/admin/console', [page('People and access', '', [page('Users', '/xrm/entity/user_account/list')])]),
];

const APP = {
  id: 'app-1', name: 'Service', landing: 'Desk/Leads', groups: [
    { label: 'Desk', items: [
      { label: 'Help', kind: 'url', url: 'https://help.example' }, { label: 'Service desk', kind: 'page', route: '/xrm/pages/p1' },
      { label: 'Leads', kind: 'view', route: '/xrm/entity/lead/list?view=v1' }, { label: 'Old', kind: 'view' },
    ] },
    { label: 'Nothing left', items: [{ label: 'Gone', kind: 'page' }] },
  ],
};

describe('MenuService', () => {
  const events = new Subject<unknown>();
  const lang = signal('en');
  let answer: () => Observable<SidebarItem[]>;
  let asked: ReturnType<typeof vi.fn>;
  let appMenu: ReturnType<typeof vi.fn>;
  const count = vi.fn(() => of({}));
  const go = vi.fn(() => Promise.resolve(true));

  beforeEach(() => {
    lang.set('en');
    answer = () => of(MENU);
    asked = vi.fn(() => answer());
    appMenu = vi.fn(() => of(APP));
    count.mockClear();
    go.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: AdminService, useValue: { getSidebar: asked, getAppMenu: appMenu, countAppOpen: count } },
        { provide: LangService, useValue: { current: lang } },
        { provide: Router, useValue: { url: '/xrm/dashboard', events, navigateByUrl: go } },
      ],
    });
  });

  function start(): MenuService {
    const menu = TestBed.inject(MenuService);
    TestBed.tick();
    return menu;
  }
  function open(url: string): void {
    events.next(new NavigationEnd(1, url, url));
    TestBed.tick();
  }

  it('keeps the work areas and Administration apart', () => {
    const menu = start();
    expect(menu.state()).toBe('ready');
    expect(menu.work().map(i => i.name)).toEqual(['Home', 'Sales']);
    expect(menu.administration()?.child.map(i => i.name)).toEqual(['People and access']);
    expect(menu.creatable()[0].kinds).toEqual([{ entity: 'account', name: 'Account' }]);
    expect(menu.listName('account')).toBe('Accounts');
  });

  it('offers what stands in the menu, and the records of its lists', () => {
    const menu = start();
    expect(menu.offers('/xrm/entity/account/form?id=7')).toBe(true);
    expect(menu.offers('/xrm/dashboard/view?id=7')).toBe(true);
    expect(menu.offers('/xrm/admin/queries/7')).toBe(false);
  });

  it('follows the open page into Administration and remembers the way back', () => {
    const menu = start();
    open('/xrm/entity/account/form?id=1');
    expect(menu.trail().map(i => i.name)).toEqual(['Sales', 'Accounts']);
    expect(menu.inAdministration()).toBe(false);

    // A record list can belong to Administration, whatever its address.
    open('/xrm/entity/user_account/list');
    expect(menu.inAdministration()).toBe(true);
    open('/xrm/admin/a-page-the-menu-does-not-hold');
    expect(menu.inAdministration()).toBe(true);
    expect(menu.workUrl()).toBe('/xrm/entity/account/form?id=1');
  });

  it('narrows the work areas to the picked app and leaves Administration whole', () => {
    const menu = start();
    menu.narrowTo.set(['lead']);
    expect(menu.work()[1].child.map(i => i.name)).toEqual(['Leads']);
    expect(menu.administration()?.child.length).toBe(1);
  });

  // A21-T4: until now nobody saw the menu of an app.
  it('puts the menu of an app in the place of the work areas', () => {
    const menu = start();
    menu.app.set('app-1');
    TestBed.tick();
    expect(menu.work().map(area => [area.name, area.child.map(page => page.name)])).toEqual([['Home', []], ['Desk', ['Help', 'Service desk', 'Leads']]]);
    expect(go).not.toHaveBeenCalled();
    open('/xrm/pages/p1');
    expect(menu.trail().map(item => item.name)).toEqual(['Desk', 'Service desk']);
    // The search still finds every page, and Administration stays.
    expect(menu.pages().map(each => each.name)).toContain('Accounts');
    expect(menu.creatable()[0].kinds.map(kind => kind.entity)).toEqual(['account']);
    expect(menu.administration()).not.toBeNull();
    menu.app.set(null);
    TestBed.tick();
    expect(menu.work().map(area => area.name)).toEqual(['Home', 'Sales']);
  });

  it('begins on the page of the person\'s role, else on the first one that is in here', () => {
    const menu = start();
    menu.begin('app-1');
    TestBed.tick();
    expect(go).toHaveBeenLastCalledWith('/xrm/entity/lead/list?view=v1');
    appMenu.mockReturnValue(of({ ...APP, landing: null }));
    menu.begin('app-1');
    expect(go).toHaveBeenLastCalledWith('/xrm/pages/p1');
    expect(go).toHaveBeenCalledTimes(2);
    menu.reloadApp();
    expect(go).toHaveBeenCalledTimes(2);
  });

  it('counts what is opened from the menu of an app, and nothing else', () => {
    const menu = start();
    menu.used(menu.work()[1].child[0]);
    menu.app.set('app-1');
    TestBed.tick();
    menu.used(menu.work()[0]);
    expect(count).not.toHaveBeenCalled();
    menu.used(menu.work()[1].child[1]);
    expect(count).toHaveBeenCalledWith('app-1', 'Desk/Service desk');
  });

  // negative: an app that is gone must not leave somebody without a menu.
  it('shows the whole menu when an app cannot be read', () => {
    appMenu.mockReturnValue(throwError(() => new Error('gone')));
    const menu = start();
    menu.app.set('app-1');
    TestBed.tick();
    expect(menu.work().map(area => area.name)).toEqual(['Home', 'Sales']);
  });

  it('asks again when the language changes', () => {
    start();
    lang.set('ar');
    TestBed.tick();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('says so when the menu could not be loaded, and loads it on another try', () => {
    answer = () => throwError(() => new Error('offline'));
    const menu = start();
    expect(menu.state()).toBe('error');
    answer = () => of(MENU);
    menu.load();
    expect(menu.state()).toBe('ready');
    // A later failure keeps the menu that is on the screen.
    answer = () => throwError(() => new Error('offline'));
    menu.load();
    expect(menu.state()).toBe('ready');
    expect(menu.work().length).toBe(2);
  });
});
