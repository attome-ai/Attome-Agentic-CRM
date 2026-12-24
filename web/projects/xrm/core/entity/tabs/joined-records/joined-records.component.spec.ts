import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../../../testing/page-providers';
import { JoinedRecordsComponent } from './joined-records.component';

describe('JoinedRecordsComponent', () => {
  let entities: Record<'getSchema' | 'list' | 'create' | 'delete', ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    entities = {
      getSchema: vi.fn(() => of({ allowed_actions: ['read', 'create', 'delete'], fields: [] })),
      list: vi.fn((..._: unknown[]) => of({ data: [{ id: 'link-1', data: { user_ref: 'u1', team_ref: 't1' } }, { id: 'link-2', data: { user_ref: null } }] })),
      create: vi.fn((..._: unknown[]) => of({ id: 'link-3' })),
      delete: vi.fn((..._: unknown[]) => of(undefined)),
    };
    TestBed.configureTestingModule({
      imports: [JoinedRecordsComponent],
      providers: [...pageProviders({}), { provide: EntityService, useFactory: () => entities }],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(JoinedRecordsComponent);
    const given = { through: 'user_account_mm_team', own: 'team_ref', recordId: 't1', other: 'user_ref', entity: 'user_account', addLabel: 'Add people', emptyText: 'Nobody' };
    for (const [name, value] of Object.entries(given)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, root: fixture.nativeElement as HTMLElement };
  }

  it('shows the linked people by name, and nothing for a link without one', () => {
    const { root } = render();
    expect(entities.list).toHaveBeenCalledWith('user_account_mm_team', { filters: [{ field: 'team_ref', op: 'eq', value: 't1' }], limit: 200 });
    expect([...root.querySelectorAll('[data-linked]')].map(row => row.getAttribute('data-linked'))).toEqual(['u1']);
    expect(root.textContent).toContain('name of u1');
  });

  it('adds a link for each chosen one, closes the window and reads again', () => {
    const { page } = render();
    page.adding.set(true);
    page.add(['u2', 'u3']);
    expect(entities.create.mock.calls.map(call => call[1])).toEqual([{ team_ref: 't1', user_ref: 'u2' }, { team_ref: 't1', user_ref: 'u3' }]);
    expect(page.adding()).toBe(false);
    expect(entities.list).toHaveBeenCalledTimes(2);
  });

  it('removes the link, not the person', () => {
    const { root } = render();
    (root.querySelector('[data-linked="u1"] button') as HTMLButtonElement).click();
    expect(entities.delete).toHaveBeenCalledWith('user_account_mm_team', 'link-1');
  });

  it('keeps the window open and says why when adding is refused', () => {
    entities.create.mockReturnValue(throwError(() => ({ status: 403 })));
    const { page } = render();
    page.adding.set(true);
    page.add(['u2']);
    expect(page.adding()).toBe(true);
    expect(page.problem()).toBe('words for the error');
  });

  // negative: without the right to create a link the list is only read.
  it('offers nothing to whoever may not link', () => {
    entities.getSchema.mockReturnValue(of({ allowed_actions: ['read'], fields: [] }));
    expect(render().root.querySelector('button')).toBeNull();
  });
});
