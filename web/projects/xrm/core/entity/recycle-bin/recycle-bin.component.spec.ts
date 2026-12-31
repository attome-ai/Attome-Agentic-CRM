import { TestBed } from '@angular/core/testing';
import { MenuService } from '@attome/xrm/core/admin/data';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../../../testing/page';
import { pageProviders } from '../../../testing/page-providers';
import { type DeletedRecord, RecycleBinComponent } from './recycle-bin.component';

const row = (id: string, part: Partial<DeletedRecord> = {}): DeletedRecord =>
  ({ id, label: null, deleted_at: '2026-10-14T10:00:00Z', deleted_by: 'u-2', reason: null, operation_id: 'op-1', operation_kind: 'request', ...part });

describe('RecycleBinComponent (A18-T9)', () => {
  let get: ReturnType<typeof vi.fn>;
  let post: ReturnType<typeof vi.fn>;
  let allowed: string[];

  beforeEach(() => {
    get = vi.fn(() => of({ items: [row('r1', { label: 'Acme', reason: 'Entered twice' }), row('r2', { operation_id: null, operation_kind: 'merge' })], total: 120 }));
    post = vi.fn(() => of({ restored: 1, failed: [] }));
    allowed = ['read', 'update'];
  });

  const open = () => {
    TestBed.configureTestingModule({
      providers: [
        ...pageProviders({ get, post }),
        { provide: EntityService, useValue: { getSchema: () => of({ plural_name: 'Accounts', allowed_actions: allowed, fields: [] }) } },
        { provide: MenuService, useValue: { listName: () => null } },
      ],
    });
    return openInTest(RecycleBinComponent, { entity: 'account' });
  };

  it('says what was deleted, when, by whom, why and how', async () => {
    const page = await open();
    expect(get).toHaveBeenCalledWith('/api/v1/account/deleted', { page: 1, page_size: 50 });
    const [first, second] = page.rows('bin');
    for (const part of ['Acme', '14 Oct 2026', 'name of u-2', 'Entered twice', 'recycleBin.kind.request']) expect(first).toContain(part);
    expect(second).toContain('names.unnamed');
    expect(second).toContain('recycleBin.kind.merge');
    expect(page.text('.page-crumb')).toBe('Accounts');
  });

  // regression: only the first hundred deleted records could be seen, without a word about the others.
  it('turns to the older ones', async () => {
    const page = await open();
    await page.press('[data-testid="pager-next"]');
    expect(get).toHaveBeenLastCalledWith('/api/v1/account/deleted', { page: 2, page_size: 50 });
  });

  it('restores one record, or the ticked ones', async () => {
    const page = await open();
    await page.press('[data-restore="r2"]');
    expect(post).toHaveBeenLastCalledWith('/api/v1/bin/restore', { items: [{ entity: 'account', id: 'r2' }] });
    expect(page.text('[data-done]')).toContain('recycleBin.restored 1');

    expect(page.has('[data-testid="bin-bar"]')).toBe(false);
    page.find<HTMLInputElement>('[data-pick="r1"]').click();
    await page.settle();
    await page.press('[data-restore-picked]');
    expect(post).toHaveBeenLastCalledWith('/api/v1/bin/restore', { items: [{ entity: 'account', id: 'r1' }] });
    expect(page.has('[data-testid="bin-bar"]')).toBe(false);
  });

  it('restores all that went in the same go', async () => {
    const page = await open();
    expect(page.has('[data-together="r2"]')).toBe(false);
    await page.press('[data-together="r1"]');
    expect(post).toHaveBeenCalledWith('/api/v1/bin/operations/op-1/restore', {});
  });

  it('says why a record stayed, and restores what it belongs to with it', async () => {
    post.mockReturnValueOnce(of({ restored: 0, failed: [
      { entity: 'account', id: 'r1', code: 'invalid', parent: { entity: 'region', id: 'p1' } }, { entity: 'contact', id: 'c1', code: 'conflict' }, { entity: 'contact', id: 'c2', code: 'weird' },
      { entity: 'invoice_line', id: 'l1', code: 'invalid', message: 'The invoice was issued.' },
    ] }));
    const page = await open();
    await page.press('[data-together="r1"]');
    expect(page.has('[data-done]')).toBe(false);
    expect(page.text('[data-stayed="r1"]')).toContain('Acme');
    expect(page.text('[data-stayed="r1"]')).toContain('recycleBin.why.parent region');
    expect(page.text('[data-stayed="c1"]')).toContain('recycleBin.why.conflict');
    expect(page.text('[data-stayed="c2"]')).toContain('recycleBin.why.failed');
    expect(page.text('[data-stayed="l1"]')).toContain('The invoice was issued.');
    await page.press('[data-both="r1"]');
    expect(post).toHaveBeenLastCalledWith('/api/v1/bin/restore', { items: [{ entity: 'region', id: 'p1' }, { entity: 'account', id: 'r1' }] });
    expect(page.has('[data-testid="bin-stayed"]')).toBe(false);
  });

  it('offers nobody a restore they may not do', async () => {
    allowed = ['read'];
    const page = await open();
    expect(page.rows('bin').length).toBe(2);
    expect(page.has('[data-restore], [data-pick], [data-together]')).toBe(false);
  });
});
