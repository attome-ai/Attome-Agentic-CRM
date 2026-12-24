import { TestBed } from '@angular/core/testing';
import { EntityService } from '@attome/xrm/core/entity/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testAnswer } from '../../testing/list';
import { pageProviders } from '../../testing/page-providers';
import { PageDataService } from './page-data.service';

describe('PageDataService (T2-T2)', () => {
  const saved = { filters: [{ field: 'stage', op: 'neq', value: 'lost' }], sort: '-amount' };
  const execute = vi.fn((_request: Record<string, unknown>) => of(testAnswer({ rows: [{ id: 'd1' }], total: 7, metadata: { view_metadata: saved } })));
  const get = vi.fn((path: string): unknown => (path === '/api/v1/cooked/page'
    ? of({ items: [{ key: 'page:p1', hash: 'h', url: '/api/v1/cooked/page/h' }], total: 1 }) : of({ page_type: 'custom', title_en: 'One' })));
  let data: PageDataService;

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [...pageProviders({ get }), { provide: QueryService, useValue: { execute } }, { provide: EntityService, useValue: {} }],
    });
    data = TestBed.inject(PageDataService);
  });

  // regression: a page that showed a view ignored the conditions and the order the view was saved with.
  it('shows a view with the conditions and the order it was saved with, and knows them the next time', async () => {
    const rows = await firstValueFrom(data.rows({ view: 'v1' }, null, { page: 2, size: 10 }));
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenLastCalledWith({
      view_id: 'v1', page: 2, page_size: 10, include_total: true, filters: [{ field: 'stage', op: 'neq', value: 'lost' }], order_by: 'amount', order_dir: 'desc',
    });
    expect(rows).toMatchObject({ entity: 'deal', kind: 'list', total: 7 });
    await firstValueFrom(data.rows({ view: 'v1' }, null));
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('keeps to the page’s record, and shows nothing when there is none', async () => {
    await firstValueFrom(data.rows({ entity: 'deal', related_by: 'account_ref' }, 'a1', { latest: 'closed_on' }));
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      entity: 'deal', filters: [{ field: 'account_ref', op: 'eq', value: 'a1' }], order_by: 'closed_on', order_dir: 'desc' }));
    execute.mockClear();
    expect((await firstValueFrom(data.rows({ entity: 'deal', related_by: 'account_ref' }, null))).records).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('finds a published page, and answers 404 for one that is not', async () => {
    expect(await firstValueFrom(data.page('p1'))).toMatchObject({ title_en: 'One' });
    await expect(firstValueFrom(data.page('p2'))).rejects.toMatchObject({ status: 404 });
  });
});
