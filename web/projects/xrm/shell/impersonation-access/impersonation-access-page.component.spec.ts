import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../testing/page-providers';
import { ImpersonationAccessPageComponent } from './impersonation-access-page.component';

describe('ImpersonationAccessPageComponent', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    api = {
      getAllPages: vi.fn((path: string) => of(path.endsWith('sessions')
        ? [{ id: 's1', actor_id: 'a1', mode: 'view', reason: 'ticket', started_at: '2026-10-27T00:00:00Z', expires_at: '2026-10-27T00:30:00Z' }]
        : [])),
      post: vi.fn(() => of({ id: 'c1', actor_id: 'a1', granted_at: '2026-10-27T00:00:00Z', expires_at: '2999-10-27T04:00:00Z' })),
      delete: vi.fn(() => of(undefined)),
    };
    TestBed.configureTestingModule({
      imports: [ImpersonationAccessPageComponent],
      providers: [...pageProviders(api), { provide: EntityService, useValue: {} }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(ImpersonationAccessPageComponent);
    fixture.detectChanges();
    const q = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, page: fixture.componentInstance, q };
  }

  it('lists the sessions about me by the administrator\'s name', () => {
    expect(render().q('ia-sessions')?.textContent).toContain('name of a1');
  });

  it('allows an administrator for a number of hours, and withdraws it', () => {
    const { fixture, page, q } = render();
    page.person.set('a1');
    page.hours.set(6);
    fixture.detectChanges();
    q('ia-allow')!.click();
    expect(api['post']).toHaveBeenCalledWith('/api/v1/me/impersonation-consents', { actor_id: 'a1', hours: 6 });
    const [consent] = page.consents()!;
    expect(page.stateOf(consent)).toBe('active');
    page.withdraw(consent);
    expect(api['delete']).toHaveBeenCalledWith('/api/v1/me/impersonation-consents/c1');
    expect(page.stateOf(page.consents()![0])).toBe('withdrawn');
  });

  it('needs a person, and 1 to 72 hours', () => {
    const { page } = render();
    page.grant();
    expect(api['post']).not.toHaveBeenCalled();
    page.person.set('a1');
    page.hours.set(73);
    expect(page.canAllow()).toBe(false);
  });
});
