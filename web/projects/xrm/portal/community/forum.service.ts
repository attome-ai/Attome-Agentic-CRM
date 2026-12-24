import { Injectable, inject } from '@angular/core';
import { Page, SdkService } from '@attome/base';
import { Observable, forkJoin, map } from 'rxjs';

/** A record as the portal returns it (`PortalRecord`): only the fields the
 * portal role may read are in `data`. */
export interface PortalRecord<T> {
  id: string;
  row_version: number;
  created_at?: string | null;
  updated_at?: string | null;
  data: T;
}

/** What was read of a list, and whether there is more of it. */
export interface ForumRows<T> {
  items: PortalRecord<T>[];
  more: boolean;
}

export type ModerationStatus = 'published' | 'pending' | 'approved' | 'rejected';

export interface ForumCategory {
  name?: string | null;
  name_ar?: string | null;
  description?: string | null;
  sort_order?: number | null;
  is_portal_visible?: boolean | null;
}

export interface ForumThread {
  title?: string | null;
  category_ref?: string | null;
  body?: string | null;
  status?: 'open' | 'answered' | 'closed' | null;
  is_pinned?: boolean | null;
  /** How many replies it has. */
  replies?: number | null;
  moderation_status?: ModerationStatus | null;
  author_name?: string | null;
  accepted_post_ref?: string | null;
}

export interface ForumPost {
  thread_ref?: string | null;
  body?: string | null;
  is_staff?: boolean | null;
  /** The votes for it less those against it. */
  votes?: number | null;
  moderation_status?: ModerationStatus | null;
  author_name?: string | null;
}

export interface ForumIdea {
  title?: string | null;
  category_ref?: string | null;
  description?: string | null;
  status?: 'new' | 'under_review' | 'planned' | 'in_progress' | 'done' | 'declined' | null;
  votes?: number | null;
  staff_response?: string | null;
  moderation_status?: ModerationStatus | null;
  author_name?: string | null;
}

/** How many of a list are read at a time; a portal gives at most 100. */
const PAGE = 50;

/**
 * G13-T2: the community pack's entities through one portal's record API
 * (`/{keyword}/api/v1/records/{entity}`), under the portal user's session
 * and role plan: what a portal user may read, create and set is the
 * portal's decision, so a write sends only the content fields and the
 * server stamps the rest (owner, moderation by the pack's rules).
 */
@Injectable({ providedIn: 'root' })
export class ForumService {
  private readonly sdk = inject(SdkService);

  private base(keyword: string, entity: string): string {
    return `/${encodeURIComponent(keyword)}/api/v1/records/${entity}`;
  }

  /** The newest records of a type, the first `pages` pages of them. */
  private list<T>(keyword: string, entity: string, filters: Record<string, string> = {}, pages = 1): Observable<ForumRows<T>> {
    return forkJoin(Array.from({ length: pages }, (_, at) => this.sdk.get<Page<PortalRecord<T>>>(this.base(keyword, entity), {
      query: { page: String(at + 1), page_size: String(PAGE), ...filters },
    }))).pipe(map(read => {
      const items = read.flatMap(page => page.items);
      return { items, more: items.length < (read.at(-1)?.total ?? 0) };
    }));
  }

  categories(keyword: string): Observable<PortalRecord<ForumCategory>[]> {
    return this.list<ForumCategory>(keyword, 'forum_category').pipe(map(({ items }) => items));
  }

  threads(keyword: string, category: string, pages: number): Observable<ForumRows<ForumThread>> {
    return this.list<ForumThread>(keyword, 'forum_thread', { category_ref: category }, pages);
  }

  thread(keyword: string, id: string): Observable<PortalRecord<ForumThread>> {
    return this.sdk.get<PortalRecord<ForumThread>>(`${this.base(keyword, 'forum_thread')}/${encodeURIComponent(id)}`);
  }

  posts(keyword: string, thread: string, pages: number): Observable<ForumRows<ForumPost>> {
    return this.list<ForumPost>(keyword, 'forum_post', { thread_ref: thread }, pages);
  }

  ideas(keyword: string, category: string, pages: number): Observable<ForumRows<ForumIdea>> {
    return this.list<ForumIdea>(keyword, 'forum_idea', { category_ref: category }, pages);
  }

  createThread(keyword: string, category: string, title: string, body: string): Observable<PortalRecord<ForumThread>> {
    return this.sdk.post(this.base(keyword, 'forum_thread'), { body: { category_ref: category, title, body } });
  }

  reply(keyword: string, thread: string, body: string): Observable<PortalRecord<ForumPost>> {
    return this.sdk.post(this.base(keyword, 'forum_post'), { body: { thread_ref: thread, body } });
  }

  createIdea(keyword: string, category: string, title: string, description: string): Observable<PortalRecord<ForumIdea>> {
    return this.sdk.post(this.base(keyword, 'forum_idea'), { body: { category_ref: category, title, description } });
  }

  /** One vote by the signed-in portal user: `+1` on an idea, or `+1`/`-1` on a post. */
  vote(keyword: string, target: { idea?: string; post?: string }, voter: string, value: 1 | -1): Observable<unknown> {
    const body: Record<string, unknown> = { voter_key: voter, value };
    if (target.idea) body['idea_ref'] = target.idea;
    if (target.post) body['post_ref'] = target.post;
    return this.sdk.post(this.base(keyword, 'forum_vote'), { body: body });
  }

  /** The signed-in portal user (`GET /{keyword}/api/v1/me`). */
  me(keyword: string): Observable<{ id: string }> {
    return this.sdk.get<{ id: string }>(`/${encodeURIComponent(keyword)}/api/v1/me`);
  }
}
