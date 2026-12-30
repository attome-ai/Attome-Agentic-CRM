import type { FavouriteItem, FavouriteList } from '@attome/xrm/core/entity/data';

/** A list of kept pages; each part changes the item at its place. */
export function testFavourites(items: Partial<FavouriteItem>[], more: Partial<FavouriteList> = {}): FavouriteList {
  return {
    id: 'list-1', name: 'Mine', team_id: null, ...more,
    items: items.map((item, n) => ({ id: `item-${n}`, kind: 'page', entity: null, ref: `/p${n}`, label: `P${n}`, pinned: false, deleted: false, ...item })),
  };
}
