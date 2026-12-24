import { Injectable, inject } from '@angular/core';
import { type ApiComponents, type Page, SdkService } from '@attome/base';
import type { SearchHit as Hit } from '@attome/xrm/search/omni';
import { type Observable, map } from 'rxjs';

type Schemas = ApiComponents['schemas'];

export type SearchHit = Hit;
export type FacetCount = Schemas['FacetCount'];
export type ScoreParts = Schemas['ScoreParts'];
export type SearchEntitySettings = Schemas['SearchEntitySettings'];
export type SearchEntitySettingsBody = Schemas['SearchEntitySettingsBody'];
export type SearchSynonym = Schemas['SearchSynonym'];
export type SearchStopword = Schemas['SearchStopword'];
export type SearchPin = Schemas['SearchPin'];
export type SearchPinBody = Schemas['SearchPinBody'];
export type SearchQuality = Schemas['SearchQuality'];
export type SearchIndexSize = Schemas['SearchIndexSize'];
export type SearchStatus = Schemas['SearchStatus'];

/** What asking in words did beside the results (the server sends it as free JSON). */
export interface AskResult {
  status: 'parsed' | 'declined';
  filter?: { entity: string; where?: unknown } | null;
  answer?: { answer: string | null; citations?: { entity: string; record_id: string; title?: string | null }[] } | null;
}

export type SearchAnswer = Omit<Schemas['SearchResponse'], 'ask'> & { ask?: AskResult | null };

export interface SearchOptions {
  /** Read the words as a question about the records, not only as words to find. */
  ask?: boolean;
  /** Say of each result why it stands where it does; for administrators. */
  explain?: boolean;
  audience?: 'human' | 'agent';
  page?: number;
  pageSize?: number;
}

/** The lists of the search settings are short: one page holds them. */
const ALL: Record<string, string> = { page: '1', page_size: '100' };
const ADMIN = '/api/v1/admin/search';

/** Finding records, and how the search is set up (docs/search-builder.md). */
@Injectable({ providedIn: 'root' })
export class SearchPageService {
  private readonly sdk = inject(SdkService);

  find(q: string, options: SearchOptions = {}): Observable<SearchAnswer> {
    const query: Record<string, string> = { q, facets: 'true', page: String(options.page ?? 1), page_size: String(options.pageSize ?? 50) };
    if (options.ask) query['mode'] = 'ask';
    if (options.explain) query['explain'] = 'true';
    if (options.audience) query['audience'] = options.audience;
    return this.sdk.get<SearchAnswer>('/api/v1/search', { query });
  }

  /** The address a document's file opens at, good for a short time. */
  fileOf(document: string): Observable<string> {
    return this.sdk.get<{ download_url: string }>(`/api/v1/attome_document/${encodeURIComponent(document)}/files/file/download-url`)
      .pipe(map(({ download_url }) => download_url));
  }

  /** Keeps a search under a name; `tells` sends its owner a message when it finds more than before. */
  keep(name: string, words: string, tells: boolean): Observable<unknown> {
    return this.sdk.post('/api/v1/saved_search', { body: { name, query_text: words, alert_enabled: tells } });
  }

  size(): Observable<SearchIndexSize> { return this.sdk.get(`${ADMIN}/size`); }
  status(): Observable<SearchStatus> { return this.sdk.get(`${ADMIN}/status`); }
  quality(): Observable<SearchQuality> { return this.sdk.get(`${ADMIN}/quality`); }

  settingsOf(entity: string): Observable<SearchEntitySettings> {
    return this.sdk.get(`${ADMIN}/entities/${encodeURIComponent(entity)}`);
  }

  /** Replaces every search setting of a record type: what `body` leaves out goes back to its default. */
  saveSettings(entity: string, body: Required<SearchEntitySettingsBody>, rowVersion: number): Observable<SearchEntitySettings> {
    return this.sdk.put(`${ADMIN}/entities/${encodeURIComponent(entity)}`, { body }, { ifMatch: rowVersion });
  }

  synonyms(): Observable<SearchSynonym[]> { return this.list('synonyms'); }
  addSynonym(terms: readonly string[]): Observable<unknown> { return this.sdk.post(`${ADMIN}/synonyms`, { body: { terms } }); }
  removeSynonym(id: string): Observable<unknown> { return this.sdk.delete(`${ADMIN}/synonyms/${encodeURIComponent(id)}`); }

  ignored(): Observable<SearchStopword[]> { return this.list('stopwords'); }
  /** The server wants to know the word's language; its letters say so. */
  ignore(word: string): Observable<unknown> {
    return this.sdk.post(`${ADMIN}/stopwords`, { body: { word, lang: /[\u0600-\u06ff]/.test(word) ? 'ar' : 'en' } });
  }
  removeIgnored(word: string): Observable<unknown> { return this.sdk.delete(`${ADMIN}/stopwords/${encodeURIComponent(word)}`); }

  pins(): Observable<SearchPin[]> { return this.list('pins'); }
  pin(body: SearchPinBody): Observable<unknown> { return this.sdk.post(`${ADMIN}/pins`, { body }); }
  removePin(id: string): Observable<unknown> { return this.sdk.delete(`${ADMIN}/pins/${encodeURIComponent(id)}`); }

  private list<T>(what: string): Observable<T[]> {
    return this.sdk.get<Page<T>>(`${ADMIN}/${what}`, { query: ALL }).pipe(map(({ items }) => items));
  }
}
