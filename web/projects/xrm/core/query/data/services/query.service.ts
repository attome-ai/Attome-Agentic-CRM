import { inject, Injectable } from '@angular/core';
import { EMPTY, Observable } from 'rxjs';
import { expand, map, reduce } from 'rxjs/operators';
import { SdkService } from '@attome/base';
import { QueryExecParams, QueryExecResponse } from './types';

/** The most rows one `query/execute` page may hold (`base_types::MAX_PAGE_SIZE`). */
export const MAX_QUERY_PAGE_SIZE = 200;

@Injectable({ providedIn: 'root' })
export class QueryService {
  private readonly sdk = inject(SdkService);

  /**
   * One page of a query. The server refuses a page of more than
   * `MAX_QUERY_PAGE_SIZE` rows, so a screen that shows more at once (a board,
   * a month, a thread) is answered from several smaller pages, joined here;
   * it stops at the first short one.
   */
  execute(params: QueryExecParams): Observable<QueryExecResponse> {
    const size = params.page_size ?? 50;
    if (size <= MAX_QUERY_PAGE_SIZE) return this.page(params);

    let parts = Math.ceil(size / MAX_QUERY_PAGE_SIZE);
    while (size % parts !== 0) parts++;
    const partSize = size / parts;
    const first = ((params.page ?? 1) - 1) * parts + 1;
    const part = (index: number) =>
      this.page({ ...params, page: first + index, page_size: partSize, include_total: true });
    return part(0).pipe(
      expand((res, index) =>
        res.data.records.length < partSize || index + 1 >= parts ? EMPTY : part(index + 1)),
      reduce((all, res) => ({
        ...all,
        data: { ...all.data, records: [...all.data.records, ...res.data.records] },
      })),
      map(all => ({
        ...all,
        data: {
          ...all.data,
          page: params.page ?? 1,
          page_size: size,
          total_pages: all.data.total === null ? null : Math.ceil(all.data.total / size),
        },
      })),
    );
  }

  private page(params: QueryExecParams): Observable<QueryExecResponse> {
    return this.sdk.post<QueryExecResponse>('/api/v1/query/execute', { body: {
      entity:    params.entity,
      entity_logical_name: params.entity_logical_name,
      query_id:  params.query_id,
      view_id:   params.view_id,
      page:      params.page      ?? 1,
      page_size: params.page_size ?? 50,
      search:    params.search    ?? '',
      order_by:  params.order_by  ?? '',
      order_dir: params.order_dir ?? 'asc',
      filters:   params.filters   ?? [],
      include_total: params.include_total ?? false,
      after_id: params.after_id,
      query_version_id: params.query_version_id,
    } });
  }
}
