import { Injectable, inject } from '@angular/core';
import { type ApiComponents, type Page, SdkService } from '@attome/base';
import type { Observable } from 'rxjs';

type Schemas = ApiComponents['schemas'];

/** A question the assistant could not answer: its topic in the server's words, never what somebody typed (D-452). */
export type GapTopic = Omit<Schemas['GapTopic'], 'status'> & { status: 'open' | 'addressed' | 'dismissed' };
/** What stands in one knowledge source, counted. A part is a piece of an article that search can find. */
export type CollectionCoverage = Schemas['CollectionCoverage'];
/** How far the index has come; `embedding_model` is empty when nothing is found by its meaning. */
export type IndexerStatus = Schemas['IndexerStatus'];

const ROOT = '/api/v1/admin/knowledge';

/** What the assistant can and cannot answer from the knowledge base. */
@Injectable({ providedIn: 'root' })
export class KnowledgeService {
  private readonly sdk = inject(SdkService);

  gaps(status: GapTopic['status'] | null, page: number, pageSize: number): Observable<Page<GapTopic>> {
    return this.sdk.get(`${ROOT}/gaps`, { query: { page: String(page), page_size: String(pageSize), ...(status ? { status } : {}) } });
  }

  /** `article` is what answers an answered question; every other state forgets it. */
  settle(id: string, status: GapTopic['status'], article: string | null = null): Observable<GapTopic> {
    return this.sdk.patch(`${ROOT}/gaps/${id}`, { body: { status, addressed_item_ref: article } });
  }

  coverage(page: number, pageSize: number): Observable<Page<CollectionCoverage>> {
    return this.sdk.get(`${ROOT}/coverage`, { query: { page: String(page), page_size: String(pageSize) } });
  }

  indexer(): Observable<IndexerStatus> { return this.sdk.get(`${ROOT}/coverage/indexer`); }
}
