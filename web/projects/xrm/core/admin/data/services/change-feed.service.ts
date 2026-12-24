import { inject, Injectable } from '@angular/core';
import { SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

/** Where a change comes from, in the order `changes_admin::ChangeKind` lists them. */
export const CHANGE_KINDS = ['metadata', 'changeset', 'query', 'workflow', 'dashboard', 'content', 'modules', 'security', 'ai', 'settings'] as const;
export type ChangeKind = typeof CHANGE_KINDS[number];

/** One change in parts (`changes_admin::ChangeFeedEntry`); the page puts them into words. */
export interface ChangeFeedEntry {
  kind: ChangeKind;
  occurred_at: string;
  /** The account that made it; absent when its source does not record one. */
  actor_id?: string | null;
  /** What it changed, by its own name. */
  name?: string | null;
  /** The record type `reference` belongs to, for a change read from the audit trail. */
  entity?: string | null;
  /** What was done: the event's name, or its operation. */
  action: string;
  version?: number | null;
  changes?: number | null;
  /** The id of what was changed. */
  reference: string;
}

/** `next_cursor` is absent on the last page, and `total` on every page but the first. */
export interface ChangeFeedPage { items: ChangeFeedEntry[]; next_cursor?: string | null; total?: number | null }

export interface ChangeFeedFilter {
  kind?: ChangeKind;
  /** A moment; 30 days before `to` without one. */
  from?: string;
  /** A moment; now without one. */
  to?: string;
}

/** `GET /api/v1/admin/changes`: every change to how this system is set up, newest first, page by page. */
@Injectable({ providedIn: 'root' })
export class ChangeFeedService {
  private readonly sdk = inject(SdkService);

  /** `cursor` is the `next_cursor` of the page before; none for the first page. */
  listChanges(filter: ChangeFeedFilter, cursor?: string, pageSize = 50): Observable<ChangeFeedPage> {
    const query: Record<string, string> = { page_size: String(pageSize) };
    if (cursor) query['cursor'] = cursor;
    if (filter.kind) query['kind'] = filter.kind;
    if (filter.from) query['from'] = filter.from;
    if (filter.to) query['to'] = filter.to;
    return this.sdk.get<ChangeFeedPage>('/api/v1/admin/changes', { query });
  }
}
