import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { DialogService } from '@attome/base/dialog';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testFavourites } from '../../../testing/favourites';
import { pageProviders } from '../../../testing/page-providers';
import { FavouriteItem, FavouriteList, FavouritesService, RECENT_FLUSH_MS, keptAs, recordFromUrl } from './favourites.service';

const RECORD = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const ACME = { kind: 'record', entity: 'party', ref: RECORD } as const;
const FEED = { kind: 'page', entity: null, ref: '/xrm/feed' } as const;

/** A server that keeps the lists it is given, unless it is `down`. */
function setUp(...lists: FavouriteList[]) {
  const server = { lists, down: false };
  const answer = <T>(make: () => T) => (server.down ? throwError(() => ({ kind: 'internal', message: 'down' })) : of(make()));
  const store = (items: Partial<FavouriteItem>[]) => items.map((item, n) => ({ deleted: false, ...item, id: `saved-${n}` }) as FavouriteItem);
  const put = vi.fn((path: string, body: { items: Partial<FavouriteItem>[] }) => answer(() => {
    server.lists = server.lists.map(list => (path.endsWith(`/${list.id}`) ? { ...list, items: store(body.items) } : list));
    return {};
  }));
  const post = vi.fn((_path: string, _body: unknown) => answer(() => ({})));
  const get = (path: string) => answer(() => ({ items: path === '/api/v1/me/favourites' ? server.lists : [] }));
  const error = vi.fn();
  TestBed.configureTestingModule({ providers: [...pageProviders({ get, put, post }), { provide: DialogService, useValue: { error } }] });
  return { service: TestBed.inject(FavouritesService), server, put, post, error, saved: () => put.mock.lastCall?.[1].items.map(item => item.ref) };
}

/** The same, once the lists were read. */
function known(...lists: FavouriteList[]) {
  const all = setUp(...lists);
  all.service.reload();
  return all;
}

describe('the address of a favourite', () => {
  it('reads the record a form\'s address opens', () => {
    expect(recordFromUrl(`/xrm/entity/party/form?id=${RECORD}`)).toEqual({ entity: 'party', record_id: RECORD });
    expect(recordFromUrl(`/xrm/entity/party/form?tab=2&id=${RECORD}`)?.entity).toBe('party');
    expect(recordFromUrl('/xrm/entity/party/list')).toBeNull();
    expect(recordFromUrl('/xrm/entity/party/form')).toBeNull();
  });

  it('keeps a record as a record, whatever tab is open, and any other page as its address', () => {
    expect(keptAs(`/xrm/entity/party/form?id=${RECORD}&tab=notes`)).toEqual(ACME);
    expect(keptAs('/xrm/entity/party/list?view=v1')).toEqual({ kind: 'page', entity: null, ref: '/xrm/entity/party/list?view=v1' });
  });
});

describe('FavouritesService', () => {
  afterEach(() => vi.useRealTimers());

  it('offers the first nine pinned items', () => {
    const { service } = known(testFavourites(Array.from({ length: 11 }, (_, n) => ({ pinned: n !== 1 }))));
    expect(service.pinned()).toHaveLength(9);
    expect(service.pinned().slice(0, 2).map(item => item.id)).toEqual(['item-0', 'item-2']);
  });

  it('opens the pinned item with a number', () => {
    const { service } = known(testFavourites([{ pinned: true, ref: '/xrm/feed' }, { pinned: true, ref: '/xrm/my-work' }]));
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    expect(service.openPinned(2)).toBe(true);
    expect(go).toHaveBeenCalledWith('/xrm/my-work');
    expect(service.openPinned(3)).toBe(false);
  });

  it('saves a team\'s list with the team', () => {
    const shared = testFavourites([{}, {}], { id: 'team-list', team_id: 'team-9' });
    const { service, put } = known(shared);
    service.togglePin(shared, shared.items[1]);
    expect(put.mock.lastCall?.[0]).toBe('/api/v1/teams/team-9/favourites/lists/team-list');
    expect(put.mock.lastCall?.[1].items.map(item => item.pinned)).toEqual([false, true]);
  });

  it('makes a first list when something is kept and there is none', async () => {
    const { service, post } = known();
    expect(await service.toggle(ACME, null)).toBe(true);
    expect(post).toHaveBeenCalledWith('/api/v1/me/favourites/lists', expect.objectContaining({ items: [{ ...ACME, label: null, pinned: false }] }));
  });

  it('keeps a page and takes it out again', async () => {
    const { service, saved } = known(testFavourites([{ ...ACME }]));
    expect(await service.toggle(FEED, 'Feed')).toBe(true);
    expect(saved()).toEqual([RECORD, '/xrm/feed']);
    expect(service.holding(FEED)?.id).toBe('list-1');
    expect(await service.toggle(FEED, 'Feed')).toBe(false);
    expect(saved()).toEqual([RECORD]);
    expect(service.holding(FEED)).toBeNull();
  });

  // regression: two quick changes each saved the list as it was on the screen, so the second undid the first.
  it('makes one change after the other', async () => {
    const list = testFavourites([{}, {}, {}]);
    const { service, server } = known(list);
    service.togglePin(list, list.items[0]);
    service.move(list, 2, 0);
    service.remove(list, list.items[1]);
    await vi.waitFor(() => expect(server.lists[0].items).toHaveLength(2));
    expect(server.lists[0].items.map(({ ref, pinned }) => [ref, pinned])).toEqual([['/p2', false], ['/p0', true]]);
  });

  // regression: with lists that could not be read, a star made a second list beside the first one.
  it('reads the lists before it changes them, and says so when that fails', async () => {
    const { service, server, post, error, saved } = setUp(testFavourites([{ ...FEED }]));
    server.down = true;
    service.reload();
    expect([service.known(), !!service.problem(), !!service.recentProblem()]).toEqual([false, true, true]);
    expect(await service.toggle(ACME, null)).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ title: 'shell.favouritesKept' }));

    server.down = false;
    expect(await service.toggle(ACME, null)).toBe(true);
    expect(saved()).toEqual(['/xrm/feed', RECORD]);
    expect(post).not.toHaveBeenCalled();

    server.down = true;
    service.reload();
    expect(service.holding(ACME)).not.toBeNull();
  });

  it('leaves a record that turns out to be kept already where it is', async () => {
    const { service, put } = setUp(testFavourites([{ ...ACME }]));
    expect(await service.toggle(ACME, null)).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });

  it('reports the records that were opened together, after a pause, each once', () => {
    vi.useFakeTimers();
    const { service, post } = known();
    service.noteOpen('party', RECORD);
    service.noteOpen('party', RECORD);
    expect(post).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RECENT_FLUSH_MS);
    expect(post.mock.calls).toEqual([['/api/v1/me/recent', { items: [{ entity: 'party', record_id: RECORD }] }]]);
  });
});
