import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BrandService } from '@attome/base';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppContextService } from '@attome/xrm/core/admin/data';
import { TEST_MENU, menuProviders, openPage } from '../../testing/menu';
import { ShellSidebarComponent } from './shell-sidebar.component';

describe('ShellSidebarComponent', () => {
  beforeEach(() => localStorage.clear());

  function create(menu = TEST_MENU) {
    TestBed.configureTestingModule({
      imports: [ShellSidebarComponent],
      providers: [
        ...menuProviders(menu),
        { provide: BrandService, useValue: { name: () => 'Najd Cooling', logo: () => null, logoUrl: () => null, theme: signal(null) } },
        { provide: AppContextService, useValue: { apps: signal([]), selectedApp: signal(null) } },
      ],
    });
    const fixture = TestBed.createComponent(ShellSidebarComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, fold: () => el.querySelector<HTMLButtonElement>('[data-testid="menu-fold"]')! };
  }

  it('folds to a strip of icons and stays the way it was left', () => {
    const { fixture, el, fold } = create();
    expect(fold().getAttribute('aria-expanded')).toBe('true');
    fold().click();
    fixture.detectChanges();
    expect(fold().getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('.brand')).toBeNull();

    TestBed.resetTestingModule();
    expect(create().fold().getAttribute('aria-expanded')).toBe('false');
  });

  it('leads to Administration from the foot, and back from there', async () => {
    const { fixture, el } = create();
    expect(el.querySelector('[data-testid="menu-administration"]')?.getAttribute('href')).toBe('/xrm/admin/console');
    await openPage('/xrm/admin/console');
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="menu-administration"]')).toBeNull();
    expect(el.querySelector('[data-testid="menu-back"]')).not.toBeNull();
  });

  // negative: somebody without any page of Administration is not shown the way there.
  it('hides Administration from those who have none', () => {
    expect(create(TEST_MENU.slice(0, 3)).el.querySelector('[data-testid="menu-administration"]')).toBeNull();
  });
});
