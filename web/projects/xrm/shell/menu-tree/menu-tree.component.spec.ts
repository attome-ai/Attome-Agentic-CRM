import { TestBed } from '@angular/core/testing';
import { MenuService, type SidebarItem } from '@attome/xrm/core/admin/data';
import { Observable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_MENU, menuItem, menuProviders, openPage } from '../../testing/menu';
import { MenuTreeComponent } from './menu-tree.component';

describe('MenuTreeComponent', () => {
  beforeEach(() => localStorage.clear());

  function create(menu: Parameters<typeof menuProviders>[0] = TEST_MENU, strip = false) {
    TestBed.configureTestingModule({ imports: [MenuTreeComponent], providers: menuProviders(menu) });
    const fixture = TestBed.createComponent(MenuTreeComponent);
    fixture.componentRef.setInput('strip', strip);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const named = (name: string) => [...el.querySelectorAll<HTMLElement>('a, button, span.off')].find(each => each.textContent?.trim() === name);
    const press = (name: string) => { named(name)!.click(); fixture.detectChanges(); };
    return { fixture, el, named, press };
  }

  it('opens the area of the page that is open, and marks that page', async () => {
    const { fixture, named } = create();
    expect(named('Accounts')).toBeUndefined();
    await openPage('/xrm/entity/account/form?id=1');
    fixture.detectChanges();
    expect(named('Accounts')?.getAttribute('aria-current')).toBe('page');
    expect(named('Sales')?.getAttribute('aria-expanded')).toBe('true');
    expect(named('Opportunities')?.getAttribute('aria-current')).toBeNull();
  });

  it('keeps one area open at a time', () => {
    const { named, press } = create();
    press('Sales');
    press('Service');
    expect(named('Tickets')).toBeDefined();
    expect(named('Accounts')).toBeUndefined();
    press('Service');
    expect(named('Tickets')).toBeUndefined();
  });

  it('keeps a named group closed until it is opened, and then as it was left', () => {
    const { named, press } = create();
    press('Sales');
    expect(named('Territories')).toBeUndefined();
    press('Planning');
    expect(named('Territories')?.getAttribute('href')).toBe('/xrm/entity/territory/list');

    TestBed.resetTestingModule();
    const again = create();
    again.press('Sales');
    expect(again.named('Territories')).toBeDefined();
  });

  it('shows Administration\'s areas while a page of it is open, with the way back', async () => {
    const { fixture, named } = create();
    await openPage('/xrm/entity/account/list');
    await openPage('/xrm/admin/console');
    fixture.detectChanges();
    expect(named('People')).toBeDefined();
    expect(named('Sales')).toBeUndefined();
    expect(named('shell.backToWork')?.getAttribute('href')).toBe('/xrm/entity/account/list');
    expect(named('shell.overview')?.getAttribute('aria-current')).toBe('page');
  });

  it('asks for more room when an area is pressed on the strip', () => {
    const { fixture, el, press } = create(TEST_MENU, true);
    const widen = vi.fn();
    fixture.componentInstance.widen.subscribe(widen);
    press('Sales');
    expect(widen).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.openArea()).toBe('Sales');
    expect(el.querySelector('.pages')).toBeNull();
  });

  // negative: a page of a module that is off is named, and leads nowhere.
  it('opens another website in a new tab, and tells the menu what was opened', () => {
    const { el, press } = create([menuItem('Desk', '', [menuItem('Help', 'https://help.example'), menuItem('Queues', '/xrm/service/queues')])]);
    const used = vi.spyOn(TestBed.inject(MenuService), 'used');
    press('Desk');
    const [help, queues] = el.querySelectorAll<HTMLAnchorElement>('a');
    expect([help.getAttribute('href'), help.target, help.rel]).toEqual(['https://help.example', '_blank', 'noopener noreferrer']);
    expect([queues.getAttribute('href'), queues.target]).toEqual(['/xrm/service/queues', '']);
    help.addEventListener('click', event => event.preventDefault());
    help.click();
    expect(used.mock.lastCall?.[0].name).toBe('Help');
  });

  it('gives a page that is switched off no link', () => {
    const { named } = create([menuItem('Reports', '/xrm/reports', [], { is_disabled: true })]);
    expect(named('Reports')?.tagName).toBe('SPAN');
  });

  it('says that the menu did not load, and tries again', () => {
    const answer = vi.fn((): Observable<SidebarItem[]> => throwError(() => new Error('offline')));
    const { fixture, el, named } = create(answer);
    expect(el.textContent).toContain('shell.menuFailed');
    answer.mockReturnValue(of(TEST_MENU));
    el.querySelector<HTMLElement>('[data-testid="try-again"]')!.click();
    fixture.detectChanges();
    expect(named('Sales')).toBeDefined();
  });
});
