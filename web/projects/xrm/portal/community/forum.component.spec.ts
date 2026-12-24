import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { LangService, apiErrorOf } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { pageProviders } from '../../testing/page-providers';
import { ForumComponent, visibleItems } from './forum.component';
import type { ForumPost, PortalRecord } from './forum.service';

const rec = <T>(id: string, data: T, created_at = '2026-10-01T00:00:00Z'): PortalRecord<T> => ({ id, row_version: 1, created_at, data });
const refused = (status: number, error: string) => throwError(() => apiErrorOf(status, { error }, null));
const listed = (...items: PortalRecord<unknown>[]) => of({ items, total: items.length, page: 1, page_size: 50 });

const CATEGORIES = [
  rec('c2', { name: 'Billing', name_ar: 'الفوترة', sort_order: 2 }),
  rec('c1', { name: 'Getting started', name_ar: 'البداية', sort_order: 1 }),
  rec('c3', { name: 'Hidden', sort_order: 0, is_portal_visible: false }),
];
const THREADS = [
  rec('t1', { title: 'How do I export?', status: 'open', moderation_status: 'published', author_name: 'Huda', replies: 2 }, '2026-10-02T00:00:00Z'),
  rec('t2', { title: 'Welcome', status: 'answered', is_pinned: true, moderation_status: 'published' }, '2026-09-01T00:00:00Z'),
  rec('t3', { title: 'Spam', moderation_status: 'rejected' }),
];

/** A community in a given state, as the portal's record API answers it. */
function community(over: Record<string, () => unknown> = {}) {
  const get = vi.fn((path: string, query?: Record<string, string>): unknown => {
    const at = path.replace('/acme/api/v1/', '').replace('records/', '');
    if (over[at]) return over[at]();
    if (at === 'me') return of({ id: 'portal-user-1' });
    if (at === 'forum_category') return listed(...CATEGORIES);
    if (at === 'forum_thread') return listed(...(query?.['category_ref'] === 'c1' ? THREADS : []));
    if (at === 'forum_thread/t1') return of(rec('t1', { title: 'How do I export?', status: 'answered', body: 'Where is it?', accepted_post_ref: 'p2' }));
    if (at === 'forum_post') {
      return listed(
        rec('p1', { body: 'Try settings', author_name: 'Huda', votes: 1 }, '2026-10-02T01:00:00Z'),
        rec('p2', { body: 'Use the export button', is_staff: true, votes: 4 }, '2026-10-02T02:00:00Z'),
      );
    }
    if (at === 'forum_idea') return listed(rec('i1', { title: 'Dark mode', votes: 3, status: 'planned' }), rec('i2', { title: 'Hijri dates', votes: 9, status: 'new' }));
    return refused(404, 'not_found');
  });
  const post = vi.fn((path: string, body: Record<string, unknown>): unknown =>
    over[`new ${path.split('/').at(-1)}`]?.() ?? of(rec(path.endsWith('forum_thread') ? 't1' : 'new', { ...body, moderation_status: 'published' })));
  return { get, post };
}

async function open(url = '/community', api = community(), arabic = false) {
  TestBed.configureTestingModule({
    providers: [...pageProviders(api), provideRouter([{ path: 'community', component: ForumComponent, data: { keyword: 'acme' } }], withComponentInputBinding())],
  });
  if (arabic) (TestBed.inject(LangService) as unknown as { isRtl: () => boolean }).isRtl = () => true;
  const harness = await RouterTestingHarness.create();
  const page = await harness.navigateByUrl(url, ForumComponent);
  const root = harness.fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  await settle();
  await settle();
  const all = (id: string) => [...root.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
  return {
    ...api, page, root, settle, all, address: () => TestBed.inject(Router).url,
    ids: (id: string) => all(id).map(each => each.getAttribute('data-id')),
    press: async (id: string, at = 0) => {
      all(id)[at].click();
      await settle();
      await settle();
    },
    write: async (id: string, value: string) => {
      const field = all(id)[0] as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      await settle();
    },
  };
}

describe('visibleItems (G13-T2)', () => {
  it('leaves rejected items out', () => {
    const items: PortalRecord<ForumPost>[] = [
      rec('a', { moderation_status: 'published' }),
      rec('b', { moderation_status: 'rejected' }),
      rec('c', { moderation_status: 'pending' }),
    ];
    expect(visibleItems(items).map(i => i.id)).toEqual(['a', 'c']);
  });
});

describe('ForumComponent (G13-T2)', () => {
  it('shows the visible categories in order and opens the first, its pinned discussion first', async () => {
    const { all, get, ids, press } = await open();
    expect(all('forum-category').map(b => b.textContent?.trim())).toEqual(['Getting started', 'Billing']);
    expect(all('forum-category')[0].getAttribute('aria-current')).toBe('true');
    expect(get).toHaveBeenCalledWith('/acme/api/v1/records/forum_thread', { page: '1', page_size: '50', category_ref: 'c1' });
    expect(ids('forum-thread-row')).toEqual(['t2', 't1']);
    expect(all('forum-thread-row')[1].textContent).toContain('Huda');
    expect(all('forum-thread-row')[1].textContent).toContain('portalCommunity.replies 2 2');
    await press('forum-category', 1);
    expect(all('forum')[0].textContent).toContain('portalCommunity.noThreads');
  });

  it('opens a discussion with the accepted answer first, and sends a reply to it', async () => {
    const { address, all, ids, post, press, root, settle, write } = await open();
    root.querySelector<HTMLElement>('[data-id="t1"] button')!.click();
    await settle();
    await settle();
    expect(address()).toBe('/community?thread=t1');
    expect(ids('forum-post')).toEqual(['p2', 'p1']);
    expect(all('forum-post')[0].querySelector('[data-testid="forum-accepted"]')).not.toBeNull();
    expect(all('forum-accepted')).toHaveLength(1);
    await write('forum-reply-body', ' Thanks! ');
    await press('forum-reply');
    expect(post).toHaveBeenCalledWith('/acme/api/v1/records/forum_post', { thread_ref: 't1', body: 'Thanks!' });
    expect(all('forum-notice')[0].textContent).toContain('portalCommunity.posted');
    expect((all('forum-reply-body')[0] as HTMLTextAreaElement).value).toBe('');
  });

  it('starts a discussion with only its content, and says when a moderator looks at it first', async () => {
    const { all, address, post, press, write } = await open('/community', community({ 'new forum_thread': () => of(rec('t1', { moderation_status: 'pending' })) }));
    await press('forum-write');
    await write('forum-new-title', ' Question ');
    await write('forum-new-body', 'See www.example.com');
    await press('forum-new-send');
    expect(post).toHaveBeenCalledWith('/acme/api/v1/records/forum_thread', { category_ref: 'c1', title: 'Question', body: 'See www.example.com' });
    expect(address()).toBe('/community?thread=t1');
    expect(all('forum-new-title')).toHaveLength(0);
    expect(all('forum-notice')[0].textContent).toContain('portalCommunity.waits');
  });

  it('lists ideas by votes, and lets a person vote once for each', async () => {
    const { all, ids, post, press } = await open('/community?show=ideas');
    expect(ids('forum-idea')).toEqual(['i2', 'i1']);
    expect(all('forum-vote-idea')[0].textContent).toContain('9');
    await press('forum-vote-idea');
    expect(post).toHaveBeenCalledWith('/acme/api/v1/records/forum_vote', { idea_ref: 'i2', voter_key: 'portal-user-1', value: 1 });
    expect(all('forum-vote-idea').map(button => (button as HTMLButtonElement).disabled)).toEqual([true, false]);
  });

  it('reads further when there is more than one page of them', async () => {
    const { get, press } = await open('/community', community({ forum_thread: () => of({ items: THREADS, total: 80, page: 1, page_size: 50 }) }));
    await press('forum-more');
    expect(get).toHaveBeenCalledWith('/acme/api/v1/records/forum_thread', { page: '2', page_size: '50', category_ref: 'c1' });
  });

  it('says when a discussion is gone, and when the community has nothing yet', async () => {
    expect((await open('/community?thread=t9')).root.textContent).toContain('portalCommunity.noThread');
    TestBed.resetTestingModule();
    expect((await open('/community', community({ forum_category: () => listed() }))).root.textContent).toContain('portalCommunity.noCategories');
  });

  it('asks whoever is signed out to sign in', async () => {
    const { page, press, write } = await open('/community?thread=t1', community({ 'new forum_post': () => refused(401, 'unauthorized') }));
    const left = vi.fn();
    page.signedOut.subscribe(left);
    await write('forum-reply-body', 'Hello');
    await press('forum-reply');
    expect(left).toHaveBeenCalledOnce();
  });

  it('names the categories in Arabic for an Arabic reader', async () => {
    const { all } = await open('/community', community(), true);
    expect(all('forum-category')[0].textContent?.trim()).toBe('البداية');
  });
});
