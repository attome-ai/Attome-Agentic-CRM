import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { SdkService } from '@attome/base';
import type { Block } from '@attome/xrm/content/view';

// Types only: the view entry's components stay out of this chunk.
export type { Block, BlockKind } from '@attome/xrm/content/view';

// ── What the server sends (`attome-content/src/model.rs`) ────────

export interface PageSummary {
  id: string;
  parent_page_id: string | null;
  content_space_id: string;
  title: string;
  url_path: string;
  /** `draft` or `published`. */
  status: string;
  updated_at: string;
}

export interface PageDetail extends PageSummary {
  blocks_draft: Block[];
  blocks_published: Block[] | null;
  published_at: string | null;
  /** `internal`: only for people who are signed in, who read it through the API (`GET /api/v1/content/internal`). */
  audience: 'public' | 'internal';
  /** A day (`YYYY-MM-DD`); `null` when nobody has to look at it again. */
  review_by: string | null;
  row_version: number;
}

export interface CreatePageBody {
  parent_page_id: string | null;
  content_space_id: string;
  title: string;
  url_path: string;
  /** One of the templates the space offers: its blocks are copied once. */
  template_id: string | null;
}

export interface UpdatePageBody {
  title?: string;
  url_path?: string;
  blocks?: Block[];
}

export interface PublishResult {
  id: string;
  /** `published`, or `pending_approval` in a space where publishing waits for one. */
  status: 'published' | 'pending_approval';
}

/** How a page is read; added up every night. */
export interface PageStats {
  views: number;
  /** How often an AI answer used it. */
  retrievals: number;
  helpfulness_up: number;
  helpfulness_down: number;
}

/** What a space is for: pages of a website or a help centre, or landing pages of campaigns. */
export type SpaceKind = 'standard' | 'marketing';

export interface ContentSpace {
  id: string;
  name: string;
  description: string | null;
  /** Publishing one of its pages waits for an approval. */
  require_approval: boolean;
  kind: SpaceKind;
  /** The host name its pages are served on, when it has one of its own. */
  domain: string | null;
  row_version: number;
}

export interface ContentTemplate {
  id: string;
  name: string;
  description: string | null;
}

const ROOT = '/api/v1/admin/content';

/** Web pages with their spaces and templates, for whoever looks after them (area Communication). */
@Injectable({ providedIn: 'root' })
export class ContentAdminService {
  private readonly sdk = inject(SdkService);

  /** Every page of a space, each with the page it stands below. */
  pages(space: string): Observable<PageSummary[]> {
    return this.sdk.getAllPages<PageSummary>(`${ROOT}/pages`, { content_space_id: space, whole: 'true' });
  }

  page(id: string): Observable<PageDetail> { return this.sdk.get<PageDetail>(`${ROOT}/pages/${id}`); }

  create(body: CreatePageBody): Observable<PageDetail> { return this.sdk.post<PageDetail>(`${ROOT}/pages`, { body }); }

  update(id: string, body: UpdatePageBody, rowVersion: number): Observable<PageDetail> {
    return this.sdk.patch<PageDetail>(`${ROOT}/pages/${id}`, { body, ifMatch: rowVersion });
  }

  remove(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/pages/${id}`); }

  publish(id: string): Observable<PublishResult> { return this.sdk.post<PublishResult>(`${ROOT}/pages/${id}/publish`, { body: {} }); }

  /** Puts a page below another one, or at the top. */
  move(id: string, below: string | null): Observable<PageDetail> {
    return this.sdk.post<PageDetail>(`${ROOT}/pages/${id}/move`, { body: { parent_page_id: below } });
  }

  related(id: string): Observable<PageSummary[]> { return this.sdk.get<PageSummary[]>(`${ROOT}/pages/${id}/related`); }

  /** Replaces the related pages, in both directions. */
  setRelated(id: string, pages: readonly string[]): Observable<PageSummary[]> {
    return this.sdk.put<PageSummary[]>(`${ROOT}/pages/${id}/related`, { body: { related_page_ids: pages } });
  }

  setReviewBy(id: string, day: string | null, rowVersion: number): Observable<PageDetail> {
    return this.sdk.patch<PageDetail>(`${ROOT}/pages/${id}/review-by`, { body: { review_by: day }, ifMatch: rowVersion });
  }

  stats(id: string): Observable<PageStats> { return this.sdk.get<PageStats>(`${ROOT}/pages/${id}/stats`); }

  // ── Spaces ───────────────────────────────────────────────────

  spaces(): Observable<ContentSpace[]> { return this.sdk.get<ContentSpace[]>(`${ROOT}/spaces`); }

  createSpace(body: { name: string; description: string | null; require_approval: boolean; kind: SpaceKind }): Observable<ContentSpace> {
    return this.sdk.post<ContentSpace>(`${ROOT}/spaces`, { body });
  }

  /** `description`: `''` clears it. */
  updateSpace(id: string, body: { name: string; description: string; require_approval: boolean }, rowVersion: number): Observable<ContentSpace> {
    return this.sdk.patch<ContentSpace>(`${ROOT}/spaces/${id}`, { body, ifMatch: rowVersion });
  }

  removeSpace(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/spaces/${id}`); }

  // ── Templates ────────────────────────────────────────────────

  templates(): Observable<ContentTemplate[]> { return this.sdk.get<ContentTemplate[]>(`${ROOT}/templates`); }

  createTemplate(body: { name: string; description: string | null; blocks: readonly Block[] }): Observable<ContentTemplate> {
    return this.sdk.post<ContentTemplate>(`${ROOT}/templates`, { body });
  }

  removeTemplate(id: string): Observable<void> { return this.sdk.delete(`${ROOT}/templates/${id}`); }

  /** The templates a new page of the space can start from, by id. */
  offered(space: string): Observable<string[]> { return this.sdk.get<string[]>(`${ROOT}/spaces/${space}/templates`); }

  setOffered(space: string, templates: readonly string[]): Observable<string[]> {
    return this.sdk.put<string[]>(`${ROOT}/spaces/${space}/templates`, { body: { template_ids: templates } });
  }
}
