import { Injectable, inject } from '@angular/core';
import { ApiError, SdkService } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Observable, switchMap, throwError } from 'rxjs';
import type { WorkItem } from './work-item';

/** Everything that waits, the most pressing first, and how many each source has. */
export interface WorkOverview {
  items: WorkItem[];
  counts: Record<string, number>;
}

/** One source's items, page by page. */
export interface WorkPage {
  items: WorkItem[];
  next_cursor?: string | null;
}

/** What became of one request of a joint decision: its new state, `skipped` or `failed`. */
export interface ManyDecided {
  id: string;
  status: string;
}

/** The most requests one joint decision takes. */
export const MANY_MAX = 100;

/** The work that waits for the signed-in person, and dealing with it where it stands. */
@Injectable({ providedIn: 'root' })
export class WorkService {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);

  overview(limit = 50): Observable<WorkOverview> {
    return this.sdk.get<WorkOverview>('/api/v1/my-work', { query: { limit: String(limit) } });
  }

  list(source: string, cursor?: string | null, limit = 50): Observable<WorkPage> {
    const query: Record<string, string> = { limit: String(limit) };
    if (cursor) query['cursor'] = cursor;
    return this.sdk.get<WorkPage>(`/api/v1/my-work/${encodeURIComponent(source)}`, { query });
  }

  /**
   * Approves or declines a request over the route the item itself names. An
   * approval takes the version it was listed at, so a request somebody else
   * decided meanwhile answers a conflict, and the reason that is kept with it.
   */
  decide(item: WorkItem, decision: 'approve' | 'reject', reason = ''): Observable<unknown> {
    const action = item.actions.find(a => a.key === decision);
    if (!action || action.method.toUpperCase() !== 'POST' || !action.route.startsWith('/api/v1/')) {
      const error: ApiError = { kind: 'validation', status: 0, message: '' };
      return throwError(() => error);
    }
    const comment = reason.trim();
    const body = item.provider === 'approvals'
      ? { decision, row_version: item.row_version, ...(comment ? { comment } : {}) }
      : {};
    return this.sdk.post<unknown>(action.route, { body });
  }

  /** Decides many requests the same way; each is decided on its own, so one can fail alone. */
  decideMany(items: readonly WorkItem[], decision: 'approve' | 'reject', reason = ''): Observable<{ results: ManyDecided[] }> {
    const comment = reason.trim();
    return this.sdk.post<{ results: ManyDecided[] }>('/api/v1/approvals/bulk-decide', {
      body: {
        items: items.map(item => ({ id: item.record_id, row_version: item.row_version })),
        decision,
        ...(comment ? { comment } : {}),
      },
    });
  }

  /** Marks an activity as done. The CRM app keeps a second, plain yes/no for it. */
  finish(item: WorkItem): Observable<unknown> {
    return this.entities.getSchema(item.source_entity).pipe(
      switchMap(schema => this.entities.update(item.source_entity, item.record_id, {
        status: 'completed',
        completed_at: new Date().toISOString(),
        ...(schema.fields.some(field => field.name === 'is_completed') ? { is_completed: true } : {}),
      }, item.row_version ?? undefined)),
    );
  }
}
