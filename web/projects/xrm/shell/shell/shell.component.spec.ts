import { computed, signal } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AuthService, BrandService, CommandRegistry, IdleSessionService, ScreenService, UiTextOverrides } from '@attome/base';
import { AppContextService, AvailableApp, MenuService } from '@attome/xrm/core/admin/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { menuProviders, openPage } from '../../testing/menu';
import { FavouritesService } from '../favourites/favourites.service';
import { WebVitals } from '../services/web-vitals.service';
import { PersonalSettingsService } from '../settings/personal-settings.service';
import { ShellComponent } from './shell.component';

/** The shell without its template: the parts in it have tests of their own. */
function setUp({ startPage = null as string | null } = {}) {
  const app = signal<Partial<AvailableApp> | null>(null);
  const openPinned = vi.fn((n: number) => n <= 2);
  TestBed.configureTestingModule({
    providers: [
      ...menuProviders(),
      { provide: AuthService, useValue: { userId: () => 'u-9', isLoggedIn: () => true, logout: () => of(undefined) } },
      { provide: BrandService, useValue: { loadMine: vi.fn(), name: () => 'Najd Cooling' } },
      { provide: UiTextOverrides, useValue: { start: vi.fn() } },
      { provide: WebVitals, useValue: { start: vi.fn() } },
      { provide: IdleSessionService, useValue: { startFromSession: vi.fn() } },
      { provide: PersonalSettingsService, useValue: { load: () => of({}), startPage: () => startPage } },
      { provide: FavouritesService, useValue: { start: vi.fn(), openPinned } },
      { provide: AppContextService, useValue: { load: vi.fn(), selectedApp: computed(() => app()) } },
      { provide: ScreenService, useValue: { phone: signal(false) } },
    ],
  });
  const shell = TestBed.runInInjectionContext(() => new ShellComponent());
  const search = TestBed.inject(CommandRegistry);
  const press = (key: string, more: KeyboardEventInit = {}, target?: HTMLElement) => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...more });
    if (target) Object.defineProperty(event, 'target', { value: target });
    shell['onKeydown'](event);
    return event;
  };
  return { shell, search, press, app, openPinned };
}

describe('ShellComponent', () => {
  it('opens and closes the search on Ctrl+K (B10-T1)', () => {
    const { search, press } = setUp();
    expect(press('k', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(search.palette()).toBe('');
    press('K', { metaKey: true });
    expect(search.palette()).toBeNull();
  });

  it('opens the search on two quick presses of Shift, not on one or on two slow ones', () => {
    vi.useFakeTimers({ now: 10_000 });
    try {
      const { search, press } = setUp();
      press('Shift');
      expect(search.palette()).toBeNull();
      vi.advanceTimersByTime(1_000);
      press('Shift');
      expect(search.palette()).toBeNull();
      vi.advanceTimersByTime(100);
      press('Shift');
      expect(search.palette()).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists the shortcuts on "?", but not while somebody writes (B10-T2)', () => {
    const { shell, press } = setUp();
    press('?', {}, document.createElement('input'));
    expect(shell.shortcutsOpen()).toBe(false);
    press('?', {}, document.createElement('main'));
    expect(shell.shortcutsOpen()).toBe(true);
  });

  it('opens a pinned page on Ctrl and its number, and leaves the browser the rest (B9-T3)', () => {
    const { press, openPinned } = setUp();
    expect(press('2', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press('5', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(openPinned.mock.calls).toEqual([[2], [5]]);
  });

  // M65 (D-467): an app narrows what the menu shows, and decides nothing about access.
  it('shows only the picked app\'s record types in the menu', () => {
    const { app } = setUp();
    const menu = TestBed.inject(MenuService);
    TestBed.tick();
    expect(menu.work().map(area => area.name)).toEqual(['Home', 'Sales', 'Service']);
    app.set({ entities: ['service_ticket'] });
    TestBed.tick();
    expect(menu.work().map(area => area.name)).toEqual(['Home', 'Service']);
    app.set({ id: 'app-1', entities: [], has_menu: true });
    TestBed.tick();
    expect([menu.narrowTo(), menu.app()]).toEqual([null, 'app-1']);
    app.set(null);
    TestBed.tick();
    expect(menu.work()).toHaveLength(3);
  });

  it('says on a phone where you are', async () => {
    const { shell } = setUp();
    TestBed.tick();
    expect(shell['place']()).toBe('Najd Cooling');
    await openPage('/xrm/entity/opportunity/form?id=1');
    expect(shell['place']()).toBe('Opportunities');
    await openPage('/xrm/admin/console');
    expect(shell['place']()).toBe('Administration');
  });

  it('leads on a phone from a record back to its list', async () => {
    const { shell } = setUp();
    TestBed.tick();
    await openPage('/xrm/entity/opportunity/form?id=1');
    expect(shell['back']()).toBeNull();
    (TestBed.inject(ScreenService).phone as WritableSignal<boolean>).set(true);
    expect(shell['back']()).toBe('/xrm/entity/opportunity/list');
    await openPage('/xrm/entity/opportunity/list?view=v1');
    expect(shell['back']()).toBeNull();
    await openPage('/xrm/admin/console');
    expect(shell['back']()).toBeNull();
  });

  it('opens the start page somebody chose, only at the front door (B11-T2)', async () => {
    const { shell } = setUp({ startPage: '/xrm/my-work' });
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    shell.ngOnInit();
    expect(go).toHaveBeenCalledWith('/xrm/my-work');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/xrm/my-work'));
    await TestBed.inject(Router).navigateByUrl('/xrm/feed');
    go.mockClear();
    shell.ngOnInit();
    expect(go).not.toHaveBeenCalled();
  });
});
