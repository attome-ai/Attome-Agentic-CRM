import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openInTest } from '../testing/page';
import { pageProviders } from '../testing/page-providers';
import { ImportsComponent } from './imports.component';

const job = (id: string, more: object = {}) => ({
  id, entity_logicalname: 'contact', file_name: `${id}.csv`, status: 'applied', counts: { staged: 1200 }, mapping: {}, match_mode: 'create', match_columns: [], all_or_nothing: false,
  triggers_on: false, created_by: 'u-1', created_at: '2026-12-24T08:00:00Z', finished_at: null, row_version: 1, ...more,
});

describe('ImportsComponent (A23-T8)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  async function open(inputs: Record<string, string> = {}, items: object[] = [job('i-1'), job('i-2', { status: 'staged' })]) {
    const api = {
      get: vi.fn((path: string, _query?: unknown) => of(path === '/api/v1/admin/imports' ? { items, total: items.length } : { items: [], fields: [], attributes: [] }) as never),
      getAllPages: vi.fn(() => of([])),
    };
    TestBed.configureTestingModule({ providers: pageProviders(api) });
    return { ...await openInTest(ImportsComponent, inputs), api };
  }

  it('starts with a file, with the earlier imports of every record type below', async () => {
    const { api, has, rows, page } = await open();
    expect(has('xrm-import-start')).toBe(true);
    expect(api.get).toHaveBeenCalledWith('/api/v1/admin/imports', { page: 1, page_size: 20 });
    expect(rows('earlier-imports')[0]).toContain('i-1.csv');
    expect(rows('earlier-imports')[0]).toContain('imports.status.applied');
    expect(rows('earlier-imports')[0]).toContain('1,200');
    expect(rows('earlier-imports')[1]).toContain('imports.status.staged');
    expect(page.querySelector('[data-testid="earlier-imports"] a')!.getAttribute('href')).toBe('/xrm/admin/migration?type=contact&id=i-1');
  });

  it('shows no list before the first import', async () => {
    const { page } = await open({}, []);
    expect(page.querySelector('xrm-earlier-imports')!.textContent!.trim()).toBe('');
  });

  it('keeps the tab in the address, and opens the import it names', async () => {
    const { press, navigate, give, has } = await open();
    await press('[data-tab="systems"]');
    expect(navigate).toHaveBeenLastCalledWith([], expect.objectContaining({ queryParams: { tab: 'systems' } }));
    await give({ tab: 'systems' });
    expect([has('xrm-moves'), has('xrm-import-start')]).toEqual([true, false]);
    await give({ type: 'contact', id: 'i-1' });
    expect([has('xrm-import-job'), has('[role="tablist"]')]).toEqual([true, false]);
  });
});
