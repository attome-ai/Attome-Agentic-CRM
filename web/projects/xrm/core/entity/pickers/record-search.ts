import { Injectable, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import type { Page } from '@attome/base';
import type { ComboOption } from '@attome/base/ui';
import type { ListFilter } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { PERSON } from '@attome/xrm/core/shipped-names';
import { Observable, map, switchMap } from 'rxjs';

/** A colleague (`GET /api/v1/people`). */
interface Colleague { id: string; name: string; email: string }

/** Finds records by their name, for everything that lets a person choose one. */
@Injectable({ providedIn: 'root' })
export class RecordSearch {
  private readonly entities = inject(EntityService);
  private readonly sdk = inject(SdkService);

  /** Records of one type whose name holds `text`, the first ones when it is empty. */
  find(entity: string, text: string, only: readonly ListFilter[] = [], limit = 20): Observable<ComboOption[]> {
    return entity === PERSON && !only.length ? this.people(text, limit) : this.records(entity, text, only, limit);
  }

  /** Everybody may look a colleague up, also without access to the accounts themselves. */
  private people(text: string, limit: number): Observable<ComboOption[]> {
    return this.sdk.get<Page<Colleague>>('/api/v1/people', { query: { page_size: String(limit), ...(text ? { search: text } : {}) } }).pipe(
      map(page => page.items.map(({ id, name, email }) => ({ value: id, label: name, note: name === email ? null : email }))),
    );
  }

  private records(entity: string, text: string, only: readonly ListFilter[], limit: number): Observable<ComboOption[]> {
    return this.entities.getSchema(entity).pipe(
      switchMap(schema => {
        const field = schema.primary_name_attribute ?? 'name';
        return this.entities.list(entity, {
          filters: [...only, ...(text ? [{ field, op: 'contains', value: text } as ListFilter] : [])],
          sorts: [{ field, dir: 'asc' }],
          limit,
        }).pipe(map(page => page.data
          .map(row => ({ value: row.id, label: String(row.data[field] ?? '').trim() }))
          .filter(option => option.label)));
      }),
    );
  }
}
