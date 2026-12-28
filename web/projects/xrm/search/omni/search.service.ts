import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { SdkService } from '@attome/base';
import type { ApiComponents } from '@attome/base';

/** `GET /api/v1/search`'s response, straight from the generated contract. */
export type SearchResponse = ApiComponents['schemas']['SearchResponse'];
export type SearchHit = ApiComponents['schemas']['SearchHit'];
/** The text a hit was found by, or a part of it (`SearchPassageComponent` shows it). */
export type SearchPassage = ApiComponents['schemas']['SearchPassage'];

/** How long typing pauses before a search is sent. */
export const DEBOUNCE_MS = 200;
/** Below this, a query matches most of the records and costs a round trip to say so. */
export const MIN_QUERY_LENGTH = 2;

/**
 * Hits for one entity, in the order the backend ranked them.
 *
 * Grouping is presentational only — it never reorders across groups by name.
 * Sorting groups alphabetically would demote the single best hit below an
 * unrelated group whose entity happens to start with "a", which is the one
 * thing a typeahead must never do.
 */
export interface HitGroup {
  entity: string;
  hits: SearchHit[];
  /** Rank of this group's best hit in the flat list. Drives group order. */
  bestRank: number;
}

/** The typed client for the search endpoint (TODO-026). */
@Injectable({ providedIn: 'root' })
export class SearchService {
  private readonly sdk = inject(SdkService);

  search(q: string, opts?: { pageSize?: number; audience?: 'human' | 'agent' }): Observable<SearchResponse> {
    const params: Record<string, string> = { q };
    if (opts?.pageSize) params['page_size'] = String(opts.pageSize);
    if (opts?.audience) params['audience'] = opts.audience;
    return this.sdk.get<SearchResponse>('/api/v1/search', { query: params });
  }
}

/** Groups hits by entity, preserving backend rank order within and between groups. */
export function groupHits(hits: readonly SearchHit[]): HitGroup[] {
  const groups = new Map<string, HitGroup>();
  hits.forEach((hit, rank) => {
    const existing = groups.get(hit.entity_logicalname);
    if (existing) existing.hits.push(hit);
    else groups.set(hit.entity_logicalname, { entity: hit.entity_logicalname, hits: [hit], bestRank: rank });
  });
  return [...groups.values()].sort((a, b) => a.bestRank - b.bestRank);
}
