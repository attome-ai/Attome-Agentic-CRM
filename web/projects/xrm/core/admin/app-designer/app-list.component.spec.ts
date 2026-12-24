import { TestBed } from '@angular/core/testing';
import { AppContextService } from '@attome/xrm/core/admin/data';
import { ModelService } from '@attome/xrm/model';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { menuProviders } from '../../../testing/menu';
import { AppListComponent } from './app-list.component';

const APPS = [
  { id: 'a1', kind: 'navigation', name: 'service', title: 'Service', icon: 'las la-life-ring', owner_layer: 'product', state: 'draft', published: true, changed_at: new Date().toISOString() },
  { id: 'a2', kind: 'navigation', name: 'Workshop', owner_layer: 'customer', state: 'draft', published: false },
];

describe('AppListComponent (A21-T3)', () => {
  function render(answer: () => unknown) {
    const open = vi.fn();
    TestBed.configureTestingModule({
      imports: [AppListComponent],
      providers: [...menuProviders(), { provide: ModelService, useValue: { all: vi.fn(answer) } }, { provide: AppContextService, useValue: { open } }],
    });
    const fixture = TestBed.createComponent(AppListComponent);
    fixture.detectChanges();
    return { root: fixture.nativeElement as HTMLElement, open, draw: () => fixture.detectChanges() };
  }

  it('shows every app with its icon, its state and the way into it', () => {
    const { root, open } = render(() => of(APPS));
    const [service, workshop] = root.querySelectorAll('[data-app]');
    expect(service.querySelector('h2')?.textContent).toBe('Service');
    expect(service.querySelector('h2 > i')?.classList).toContain('la-life-ring');
    expect(service.textContent).toContain('appDesigner.waits');
    expect(service.querySelector('a')?.getAttribute('href')).toBe('/xrm/admin/apps/a1/design');
    service.querySelector<HTMLButtonElement>('[data-testid="use-app"]')?.click();
    expect(open).toHaveBeenCalledWith({ id: 'a1', has_menu: true });
    // Nobody has an app that was never published.
    expect(workshop.querySelector('[data-testid="use-app"]')).toBeNull();
    expect(workshop.querySelector('h2')?.textContent).toBe('Workshop');
  });

  it('offers to make the first one, and to try again', () => {
    expect(render(() => of([])).root.querySelector('base-message a')?.getAttribute('href')).toBe('/xrm/admin/apps/new/design');
    TestBed.resetTestingModule();
    let broken = true;
    const { root, draw } = render(() => (broken ? throwError(() => ({ status: 500 })) : of(APPS)));
    expect(root.textContent).toContain('words for the error');
    broken = false;
    root.querySelector<HTMLButtonElement>('base-message button')?.click();
    draw();
    expect(root.querySelectorAll('[data-app]')).toHaveLength(2);
  });
});
