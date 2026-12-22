import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SdkService } from '@attome/base';
import { QueryService } from './query.service';
import { QueryExecResponse } from './types';

describe('QueryService', () => {
  function setUp(rows: number) {
    const post = vi.fn((_path: string, { body }: { body: { page: number; page_size: number } }) => {
      const from = (body.page - 1) * body.page_size;
      const count = Math.max(0, Math.min(rows - from, body.page_size));
      return of({
        metadata: {},
        data: {
          columns: [], total: rows, page: body.page, page_size: body.page_size, total_pages: 1,
          records: Array.from({ length: count }, (_, i) => ({ id: from + i })),
        },
      } as unknown as QueryExecResponse);
    });
    TestBed.configureTestingModule({ providers: [{ provide: SdkService, useValue: { post } }] });
    return { post, service: TestBed.inject(QueryService) };
  }

  it('asks once for a page the server allows', () => {
    const { post, service } = setUp(10);
    service.execute({ entity: 'account', page_size: 200 }).subscribe();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('joins smaller pages for a larger one, and never asks for more than 200', () => {
    const { post, service } = setUp(430);
    let result: QueryExecResponse | undefined;
    service.execute({ entity: 'opportunity', page: 1, page_size: 500 }).subscribe(res => (result = res));
    expect(post.mock.calls.every(call => call[1].body.page_size <= 200)).toBe(true);
    expect(result?.data.records.map(r => r['id'])).toEqual(Array.from({ length: 430 }, (_, i) => i));
    expect(result?.data.page_size).toBe(500);
    expect(result?.data.total).toBe(430);
  });

  it('stops at the first short page', () => {
    const { post, service } = setUp(3);
    service.execute({ entity: 'opportunity', page_size: 1000 }).subscribe();
    expect(post).toHaveBeenCalledTimes(1);
  });
});
