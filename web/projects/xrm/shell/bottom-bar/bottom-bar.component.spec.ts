import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { AppContextService } from '@attome/xrm/core/admin/data';
import { TEST_MENU, menuProviders, openPage } from '../../testing/menu';
import { BottomBarComponent } from './bottom-bar.component';

describe('BottomBarComponent', () => {
  function create(menu = TEST_MENU) {
    TestBed.configureTestingModule({
      imports: [BottomBarComponent],
      providers: [
        ...menuProviders(menu, { get: () => of({ items: [], total: 0 }), getBackground: () => of({ count: 0 }) }),
        { provide: AppContextService, useValue: { apps: signal([]), selectedApp: signal(null) } },
      ],
    });
    const fixture = TestBed.createComponent(BottomBarComponent);
    TestBed.tick();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, bar: fixture.componentInstance, find: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  }

  it('marks the page that is open', async () => {
    const { fixture, el } = create();
    const current = () => el.querySelector('.bar-item[aria-current="page"]')?.textContent?.trim();
    await openPage('/xrm/my-work?show=approvals');
    fixture.detectChanges();
    expect(current()).toBe('shell.myWork');
    await openPage('/xrm/dashboard');
    fixture.detectChanges();
    expect(current()).toBe('shell.home');
  });

  it('opens the whole menu, and closes it once a page was picked', () => {
    const { fixture, find, bar } = create();
    find('menu-open')!.click();
    fixture.detectChanges();
    const sheet = find('menu-sheet')!;
    expect(sheet.textContent).toContain('Sales');
    expect(sheet.querySelector('[data-testid="menu-administration"]')?.getAttribute('href')).toBe('/xrm/admin/console');
    [...sheet.querySelectorAll<HTMLElement>('a')].find(link => link.textContent?.includes('Home'))!.click();
    expect(bar.open()).toBe(false);
  });

  it('offers "Create" only to those who may add something', () => {
    expect(create().find('create-menu')).not.toBeNull();
    TestBed.resetTestingModule();
    expect(create(TEST_MENU.slice(2)).find('create-menu')).toBeNull();
  });
});
