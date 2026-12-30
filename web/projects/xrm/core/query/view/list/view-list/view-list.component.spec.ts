import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../../testing/page-providers';
import { ViewListComponent } from './view-list.component';

const view = (id: string, name: string, part: object = {}) => ({
  id, name, icon: '', entity_logical_name: 'e-deal', entity_name: 'deal', kind: 'list', is_default: false, owner_layer: 'project', view_metadata: {}, table_definition: null, ...part,
});

describe('ViewListComponent', () => {
  const remove = vi.fn(() => of(undefined));
  const confirm = vi.fn(async (_question: { message: string }) => true);
  let uses: { dashboards: number; sidebar_items: number } | null;

  beforeEach(() => { confirm.mockClear(); uses = { dashboards: 0, sidebar_items: 0 }; });

  async function open() {
    const get = vi.fn((path: string) => {
      if (path === '/api/v1/admin/views') return of([view('v1', 'Mine'), view('v2', 'All', { is_default: true, owner_layer: 'product', kind: 'kanban' })]);
      if (path.endsWith('/impact')) return uses ? of({ id: 'v1', name: 'Mine', ...uses }) : throwError(() => ({ kind: 'internal' }));
      return of([]);
    });
    TestBed.configureTestingModule({
      imports: [ViewListComponent], providers: [...pageProviders({ get, getAllPages: get, delete: remove }), { provide: DialogService, useValue: { confirm } }],
    });
    const fixture = TestBed.createComponent(ViewListComponent);
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    return { fixture, el, row: (name: string) => [...el.querySelectorAll('tbody tr')].find(row => row.textContent!.includes(name))! };
  }

  it('says which view opens first and what each is shown as', async () => {
    const { row } = await open();
    expect(row('All').textContent).toContain('viewPages.main');
    expect(row('All').textContent).toContain('recordList.as.kanban');
    expect(row('All').querySelector('.danger')).toBeNull();
  });

  it('says where a view is used before it is deleted', async () => {
    uses = { dashboards: 2, sidebar_items: 1 };
    const { fixture, row, el } = await open();
    row('Mine').querySelector<HTMLButtonElement>('.danger')!.click();
    await fixture.whenStable();
    expect(confirm.mock.calls[0][0].message).toBe('viewPages.usedText 2 1');
    expect(remove).toHaveBeenCalledWith('/api/v1/admin/views/v1');
    expect(el.textContent).not.toContain('Mine');
  });

  it('says so when it cannot tell where a view is used', async () => {
    uses = null;
    const { fixture, row } = await open();
    row('Mine').querySelector<HTMLButtonElement>('.danger')!.click();
    await fixture.whenStable();
    expect(confirm.mock.calls[0][0].message).toBe('viewPages.usesUnknown');
  });
});
