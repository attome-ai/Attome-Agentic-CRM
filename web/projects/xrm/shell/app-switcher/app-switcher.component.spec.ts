import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SdkService } from '@attome/base';
import { Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContextService, AvailableApp, MenuService } from '@attome/xrm/core/admin/data';
import { menuProviders } from '../../testing/menu';
import { AppSwitcherComponent } from './app-switcher.component';

const APPS: AvailableApp[] = [
  { id: 'app-1', name: 'Sales', icon: 'las la-chart-line', sidebar_root_ref: null, default_dashboard_ref: null, entities: ['account'], has_menu: false },
  { id: 'app-2', name: 'Support', icon: 'las la-life-ring', sidebar_root_ref: null, default_dashboard_ref: null, entities: ['support_case'], has_menu: true },
];

function mount(answer: Observable<AvailableApp[]> = of(APPS)): { fixture: ComponentFixture<AppSwitcherComponent>; context: AppContextService } {
  TestBed.configureTestingModule({
    imports: [AppSwitcherComponent],
    providers: [
      ...menuProviders(),
      { provide: SdkService, useValue: { get: () => answer } },
    ],
  });
  const context = TestBed.inject(AppContextService);
  context.load();
  const fixture = TestBed.createComponent(AppSwitcherComponent);
  fixture.detectChanges();
  return { fixture, context };
}

const items = (fixture: ComponentFixture<unknown>): HTMLButtonElement[] =>
  [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];

// M65 (D-467): an app narrows the menu and never authorizes, so there is no
// access rule here to test; `narrowMenu` (core/admin/data) has the narrowing.
describe('AppSwitcherComponent', () => {
  afterEach(() => localStorage.clear());

  it('offers this person\'s apps and the whole menu', () => {
    const { fixture } = mount();
    expect(items(fixture).map(b => b.textContent?.trim())).toEqual(['shell.allApps', 'Sales', 'Support']);
    expect(items(fixture)[0].getAttribute('aria-checked')).toBe('true');
  });

  it('picks an app, and goes back to all of them', () => {
    const { fixture, context } = mount();
    items(fixture)[1].click();
    fixture.detectChanges();
    expect(context.selectedApp()?.entities).toEqual(['account']);
    expect(items(fixture)[1].getAttribute('aria-checked')).toBe('true');

    items(fixture)[0].click();
    expect(context.selectedApp()).toBeNull();
  });

  it('opens the first page of an app that brings its own menu', () => {
    const { fixture, context } = mount();
    const begin = vi.spyOn(TestBed.inject(MenuService), 'begin').mockReturnValue();
    items(fixture)[1].click();
    expect(begin).not.toHaveBeenCalled();
    items(fixture)[2].click();
    expect(begin).toHaveBeenCalledWith('app-2');
    expect(context.selectedApp()?.id).toBe('app-2');
  });

  it('remembers the choice on the next visit', () => {
    mount().context.select('app-2');
    TestBed.resetTestingModule();
    expect(mount().context.selectedApp()?.id).toBe('app-2');
  });

  it('shows nothing where there are no apps, or they cannot be read', () => {
    expect(mount(of([])).fixture.nativeElement.textContent.trim()).toBe('');
    TestBed.resetTestingModule();
    const failed = mount(throwError(() => new Error('network')));
    expect(failed.fixture.nativeElement.textContent.trim()).toBe('');
    expect(failed.context.loaded()).toBe(true);
  });
});
