import { TestBed } from '@angular/core/testing';
import { DialogService } from '@attome/base/dialog';
import { type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../testing/page';
import { pageProviders } from '../../testing/page-providers';
import { MovesComponent } from './moves.component';

const MOVES = '/api/v1/admin/migration-projects';
const move = (id: string, more: object = {}) => ({ id, name: `Move ${id}`, source_ref: 'Our Salesforce', created_by: 'u-1', created_at: '2026-12-01T08:00:00Z', load_status: null, loaded_at: null, ...more });

describe('MovesComponent (A24-T1)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(items: object[], sources: object[] = [{ system: 'Our Salesforce', kind: 'salesforce' }, { system: 'Odoo there', kind: 'odoo' }]) {
    const api = {
      get: vi.fn((path: string, _query?: unknown): Observable<unknown> => of(path === MOVES ? { items, total: items.length } : path === '/api/v1/admin/migration-sources' ? { items: sources } : { items: [], fields: [], attributes: [] })),
      getAllPages: vi.fn(() => of([])),
      post: vi.fn((_path: string, _body?: unknown): Observable<unknown> => of(move('m-9'))),
      delete: vi.fn((_path: string): Observable<unknown> => of(undefined)),
    };
    TestBed.configureTestingModule({ providers: [...pageProviders(api), { provide: DialogService, useValue: { confirm: vi.fn(async () => true) } }] });
    return { ...await openInTest(MovesComponent), api };
  }

  it('lists the moves with their last load, and deletes one after asking', async () => {
    const { api, rows, page, press } = await open([move('m-1', { load_status: 'loaded', loaded_at: '2026-12-20T08:00:00Z' }), move('m-2')]);
    expect(api.get).toHaveBeenCalledWith(MOVES, { source_kind: 'connector', page: 1, page_size: 50 });
    expect(rows('moves')[0]).toContain('moves.status.loaded');
    expect(rows('moves')[1]).toContain('—');
    expect(page.querySelector('[data-testid="moves"] a')!.getAttribute('href')).toBe('/xrm/admin/migration/moves/m-1');
    await press('[data-delete="m-1"]');
    expect(api.delete).toHaveBeenCalledWith(`${MOVES}/m-1`);
  });

  it('starts a move from one of the connected systems, and opens it', async () => {
    const { api, page, press, type, submit, find, navigate } = await open([]);
    expect(page.querySelectorAll('[data-new]')).toHaveLength(1);
    await press('[data-new]');
    expect(find('[data-system]').textContent).toContain('Odoo there (Odoo)');
    await type('[data-system]', 'Odoo there', 'change');
    expect(find<HTMLInputElement>('[data-move-name]').value).toBe('Odoo there');
    await type('[data-move-name]', ' Odoo, spring ');
    await submit('#new-move');
    expect(api.post).toHaveBeenCalledWith(MOVES, { name: 'Odoo, spring', source_kind: 'connector', source_ref: 'Odoo there' });
    expect(navigate).toHaveBeenCalledWith(['/xrm/admin/migration/moves', 'm-9']);
  });

  it('leads to the connected systems when none is a source, and says what went wrong', async () => {
    const { page, press, find } = await open([], []);
    await press('[data-new]');
    expect(find('[data-connect]').getAttribute('href')).toBe('/xrm/entity/integration_system/list');
    expect(page.querySelector('[data-save]')).toBeNull();
    document.body.innerHTML = '';
    TestBed.resetTestingModule();
    const other = await open([]);
    other.api.post.mockReturnValue(throwError(() => ({ kind: 'internal', status: 500, message: '' })));
    await other.press('[data-new]');
    await other.submit('#new-move');
    expect(other.text('[role="alert"]')).toBe('words for the error');
  });
});
