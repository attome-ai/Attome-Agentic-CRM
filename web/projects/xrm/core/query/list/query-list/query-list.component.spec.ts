import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../testing/page-providers';
import { QueryListComponent } from './query-list.component';

describe('QueryListComponent', () => {
  const remove = vi.fn(() => of(undefined));
  const confirm = vi.fn(async () => true);

  async function open() {
    const get = vi.fn((path: string) => of(path === '/api/v1/admin/queries' ? [
      { id: 'q1', name: 'Zeta', sql_preview: 'SELECT', entity_logical_name: null, is_active: true, owner_layer: 'project' },
      { id: 'q2', name: 'Alpha', sql_preview: 'SELECT', entity_logical_name: null, is_active: true, owner_layer: 'product' },
    ] : []));
    TestBed.configureTestingModule({
      imports: [QueryListComponent], providers: [...pageProviders({ get, getAllPages: get, delete: remove }), { provide: DialogService, useValue: { confirm } }],
    });
    const fixture = TestBed.createComponent(QueryListComponent);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    return { fixture, el, rows: () => [...el.querySelectorAll('tbody tr')] };
  }

  it('lists every query by name, each leading to its page', async () => {
    const { rows } = await open();
    expect(rows().map(row => row.querySelector('a')!.textContent?.trim())).toEqual(['Alpha', 'Zeta']);
    expect(rows()[0].querySelector('a')!.getAttribute('href')).toBe('/xrm/admin/queries/q2');
  });

  it('deletes only queries of this deployment, and asks first', async () => {
    const { fixture, rows } = await open();
    expect(rows()[0].querySelector('.danger')).toBeNull();
    rows()[1].querySelector<HTMLButtonElement>('.danger')!.click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith('/api/v1/admin/queries/q1');
    expect(rows()).toHaveLength(1);
  });
});
