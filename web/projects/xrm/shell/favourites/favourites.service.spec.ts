import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testFavourites } from '../../testing/favourites';
import { pageProviders } from '../../testing/page-providers';
import { FavouriteList, FavouritesService, RECENT_FLUSH_MS, moved, recordFromUrl } from './favourites.service';

const RECORD = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

function setUp(...lists: FavouriteList[]) {
  const put = vi.fn((_path: string, _body: { items: { ref: string; pinned: boolean }[] }) => of({}));
  const post = vi.fn((_path: string, _body: unknown) => of({}));
  const get = (path: string) => of({ items: path === '/api/v1/me/favourites' ? lists : [] });
  TestBed.configureTestingModule({ providers: pageProviders({ get, put, post }) });
  const service = TestBed.inject(FavouritesService);
  service.reload();
  return { service, put, post };
}

describe('favourites helpers', () => {
  it('reads the record a form\'s address opens', () => {
    expect(recordFromUrl(`/xrm/entity/party/form?id=${RECORD}`)).toEqual({ entity: 'party', record_id: RECORD });
    expect(recordFromUrl(`/xrm/entity/party/form?tab=2&id=${RECORD}`)?.entity).toBe('party');
    expect(recordFromUrl('/xrm/entity/party/list')).toBeNull();
    expect(recordFromUrl('/xrm/entity/party/form')).toBeNull();
  });

  it('moves one item and keeps the rest in order', () => {
    expect(moved(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moved(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moved(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });
});

describe('FavouritesService', () => {
  afterEach(() => vi.useRealTimers());

  it('offers the first nine pinned items', () => {
    const { service } = setUp(testFavourites(Array.from({ length: 11 }, (_, n) => ({ pinned: n !== 1 }))));
    expect(service.pinned()).toHaveLength(9);
    expect(service.pinned().slice(0, 2).map(item => item.id)).toEqual(['item-0', 'item-2']);
  });

  it('opens the pinned item with a number', () => {
    const { service } = setUp(testFavourites([{ pinned: true, ref: '/xrm/feed' }, { pinned: true, ref: '/xrm/my-work' }]));
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    expect(service.openPinned(2)).toBe(true);
    expect(go).toHaveBeenCalledWith('/xrm/my-work');
    expect(service.openPinned(3)).toBe(false);
  });

  it('saves a team\'s list with the team', () => {
    const shared = testFavourites([{}, {}], { id: 'team-list', team_id: 'team-9' });
    const { service, put } = setUp(shared);
    service.togglePin(shared, shared.items[1]);
    expect(put.mock.lastCall?.[0]).toBe('/api/v1/teams/team-9/favourites/lists/team-list');
    expect(put.mock.lastCall?.[1].items.map(item => item.pinned)).toEqual([false, true]);
  });

  it('makes a first list when a record is starred and there is none', () => {
    const { service, post } = setUp();
    service.toggleRecord('party', RECORD, 'Acme');
    expect(post).toHaveBeenCalledWith('/api/v1/me/favourites/lists',
      expect.objectContaining({ items: [{ kind: 'record', entity: 'party', ref: RECORD, label: 'Acme', pinned: false }] }));
  });

  it('takes a starred record out again', () => {
    const { service, put } = setUp(testFavourites([{ kind: 'record', entity: 'party', ref: RECORD }, { ref: '/xrm/feed' }]));
    service.toggleRecord('party', RECORD, 'Acme');
    expect(put.mock.lastCall?.[1].items.map(item => item.ref)).toEqual(['/xrm/feed']);
  });

  it('reports the records that were opened together, after a pause, each once', () => {
    vi.useFakeTimers();
    const { service, post } = setUp();
    service.noteOpen('party', RECORD);
    service.noteOpen('party', RECORD);
    expect(post).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RECENT_FLUSH_MS);
    expect(post.mock.calls).toEqual([['/api/v1/me/recent', { items: [{ entity: 'party', record_id: RECORD }] }]]);
  });
});
