import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import type { ApiError } from '@attome/base';
import { EMPTY, Observable, catchError, expand, reduce, throwError } from 'rxjs';

import { storedRow } from './line-rows';
import type { LineList, LineRow, LineStep, StepsAnswer } from './line-rows';

interface RowsPage { items: Record<string, unknown>[]; next_cursor?: string | null }

/** Reads the lines of a document and stores what changed in them. */
@Injectable({ providedIn: 'root' })
export class LineStore {
  private readonly sdk = inject(SdkService);

  /**
   * Every line of `document`, in the order they were added. `quiet` are
   * fields of records the lines link to (`product_ref.sku`): somebody who may
   * not read one of them reads the lines without them.
   */
  read(list: LineList, document: string, fields: readonly string[], quiet: readonly string[]): Observable<LineRow[]> {
    const page = (cursor?: string) => this.sdk.post<RowsPage>('/api/v1/query/run', {
      body: {
        spec: {
          entity: list.entity,
          select: [...fields, ...quiet, 'row_version'],
          where: { kind: 'and', all: [{ kind: 'compare', field: list.via, op: 'eq', value: document }] },
          sort: [{ field: 'created_at' }],
          page_size: 200,
          ...(cursor ? { cursor } : {}),
        },
      },
    });
    return page().pipe(
      expand(answer => answer.next_cursor ? page(answer.next_cursor) : EMPTY),
      reduce((rows, answer) => [...rows, ...answer.items.map(({ id, row_version, ...values }) => storedRow(String(id), Number(row_version), values))], [] as LineRow[]),
      catchError((error: ApiError) => quiet.length && error.status === 422 ? this.read(list, document, fields, []) : throwError(() => error)),
    );
  }

  /** Stores the steps, or none of them. */
  save(steps: readonly LineStep[]): Observable<StepsAnswer> {
    return this.sdk.post<StepsAnswer>('/api/v1/composite', { body: { all_or_none: true, operations: steps } });
  }
}
