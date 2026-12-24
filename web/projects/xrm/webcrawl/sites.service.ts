import { Injectable, computed, inject } from '@angular/core';
import { SdkService } from '@attome/base';
import { AccessService } from '@attome/xrm/core/access/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { type Observable, map } from 'rxjs';

export type SiteStatus = 'pending' | 'crawling' | 'completed' | 'failed';
export type HowOften = 'manual' | 'daily' | 'weekly';

/** What somebody decides about a site. */
export interface SiteSettings {
  /** How many links deep it is read. */
  max_depth: number;
  /** Paths to read, and paths to skip: one per line, `*` for anything. */
  include_patterns: string;
  exclude_patterns: string;
  /** `ar`, `en`; none keeps every language. */
  languages: string[];
  import_mode: 'review' | 'automatic';
  /** Changes are told, nothing is taken in. */
  watch_only: boolean;
  schedule: HowOften;
  sitemap_url: string | null;
  /** The one host of the own network it may reach. */
  allow_host: string;
  /** The connected system whose sign-in it uses, by name. */
  credential_ref: string | null;
}

/** A website whose pages are read into the knowledge base (docs/web-crawling.md). */
export interface Site extends SiteSettings {
  id: string;
  url: string;
  status: SiteStatus;
  /** Why the last crawl failed, or what a completed one left undone: a code, a number after a colon. */
  last_error: string | null;
  last_crawled_at: string | null;
  pages_found: number;
  pages_imported: number;
  to_review: number;
  /** The person whose rights a crawl has: whoever saved the settings last. */
  acts_as: string;
  /** The version of the settings; a crawl leaves it alone. */
  row_version: number;
}

export interface SitePage {
  id: string;
  url_path: string;
  title: string | null;
  size_bytes: number | null;
  status: 'pending' | 'crawled' | 'failed' | 'document';
  fault: string | null;
  has_text: boolean;
  /** Where a linked file is on its way in. */
  file_status: string | null;
  /** How many crawls in a row did not find it. */
  missing_count: number;
  /** The page with the same text that was taken in instead. */
  alias_of: string | null;
  imported_data_item_ref: string | null;
  item_state: string | null;
  language: string | null;
}

/** The lines two texts do not share. */
export interface TextChanges { added: string[]; removed: string[] }

export interface PageText {
  id: string;
  url_path: string;
  title: string | null;
  language: string | null;
  text: string;
  /** The page holds more than `text`. */
  cut: boolean;
  /** The knowledge item it became, when the reader may see it. */
  item: (TextChanges & { id: string; title: string | null }) | null;
}

/** A published item whose page says something else since. */
export interface SiteChange { page_id: string; url_path: string; item_id: string; title: string | null; changed_at: string }

export interface Crawl {
  id: string;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'completed' | 'failed';
  pages_found: number;
  items_imported: number;
  items_updated: number;
  items_flagged: number;
  error: string | null;
}

export interface CrawlStatus { enabled: boolean; max_pages: number; max_depth: number }
export interface TakenIn { imported_count: number; updated_count: number; aliased_count: number }

/** Websites read into the knowledge base (docs/web-crawling.md). */
@Injectable({ providedIn: 'root' })
export class SitesService {
  private readonly sdk = inject(SdkService);

  /** Whether this installation reads websites at all, and how far. */
  status(): Observable<CrawlStatus> { return this.sdk.get('/api/v1/webcrawl/status'); }

  all(): Observable<Site[]> { return this.sdk.getAllPages('/api/v1/webcrawl/targets'); }
  get(id: string): Observable<Site> { return this.sdk.get(this.path(id)); }

  /** Adds a site, which is read at once; one that is here already takes the settings. */
  add(url: string, settings: Partial<SiteSettings>): Observable<Site> { return this.sdk.post('/api/v1/webcrawl/targets', { body: { url, ...settings } }); }

  save(id: string, settings: Partial<SiteSettings>, version: number): Observable<Site> { return this.sdk.patch(this.path(id), { body: settings, ifMatch: version }); }
  read(id: string): Observable<Site> { return this.sdk.post(this.path(id, '/recrawl')); }
  remove(id: string): Observable<void> { return this.sdk.delete(this.path(id)); }

  pages(id: string): Observable<SitePage[]> { return this.sdk.get(this.path(id, '/pages')); }
  page(id: string, page: string): Observable<PageText> { return this.sdk.get(this.path(id, `/pages/${encodeURIComponent(page)}`)); }

  /** Takes pages into the knowledge base, or the new text of those that are in it. */
  take(id: string, page_ids: readonly string[], publish: boolean): Observable<TakenIn> { return this.sdk.post(this.path(id, '/import'), { body: { page_ids, publish } }); }

  /** The oldest change first. */
  changes(id: string): Observable<SiteChange[]> { return this.sdk.getAllPages(this.path(id, '/changes')); }
  /** Our text stays, until the page changes once more. */
  keep(id: string, page: string): Observable<void> { return this.sdk.post(this.path(id, `/changes/${encodeURIComponent(page)}/keep`)); }

  /** The latest first. */
  crawls(id: string, page: number, page_size: number): Observable<{ items: Crawl[]; total: number }> { return this.sdk.get(this.path(id, '/runs'), { query: { page, page_size } }); }

  /** Paths to read and to skip, worked out from the pages found so far. */
  suggest(target_id: string): Observable<Pick<SiteSettings, 'include_patterns' | 'exclude_patterns'> | null> {
    return this.sdk.post<{ result?: Pick<SiteSettings, 'include_patterns' | 'exclude_patterns'> | null }>('/api/v1/actions/webcrawl.propose_scope/invoke', { body: { args: { target_id } } })
      .pipe(map(answer => answer.result ?? null));
  }

  /** The names of the connected systems, one of which can lend a site its sign-in. */
  systems(): Observable<string[]> {
    return this.sdk.getAllPages<{ name?: string | null }>('/api/v1/integration_system').pipe(map(all => all.flatMap(({ name }) => name ?? []).sort((a, b) => a.localeCompare(b))));
  }

  private path(id: string, part = ''): string { return `/api/v1/webcrawl/targets/${encodeURIComponent(id)}${part}`; }
}

/** What the signed-in person may do with sites; the server checks it again. Call it while a component is made. */
export function siteRights() {
  const access = inject(AccessService);
  const known = answerTo(() => 1, () => access.ready().pipe(map(() => true)));
  const may = (key: string): boolean => !!known.value() && access.hasPrivilege(key);
  /** Decides what a site may reach: a host of the own network, a sign-in. */
  const connects = computed(() => may('admin.integrations'));
  const manages = computed(() => connects() || may('knowledge_data_source.update'));
  const takesIn = computed(() => manages() && may('knowledge_data_item.create'));
  return { connects, manages, takesIn };
}
