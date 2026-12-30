import { TestBed } from '@angular/core/testing';
import type { FavouriteList, RecentItem } from '@attome/xrm/core/entity/data';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testFavourites } from '../../testing/favourites';
import { menuProviders } from '../../testing/menu';
import { FavouritesPageComponent } from './favourites-page.component';

describe('FavouritesPageComponent', () => {
  function create(lists: FavouriteList[], recent: Partial<RecentItem>[] = []) {
    const put = vi.fn((_path: string, _body: { items: { ref: string }[] }) => of({}));
    const get = (path: string) => of({ items: path === '/api/v1/me/favourites' ? lists : recent });
    TestBed.configureTestingModule({ imports: [FavouritesPageComponent], providers: menuProviders(undefined, { get, put }) });
    const fixture = TestBed.createComponent(FavouritesPageComponent);
    TestBed.tick();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return {
      put, el, saved: () => put.mock.lastCall?.[1].items.map(item => item.ref),
      rows: () => [...el.querySelectorAll<HTMLElement>('li')], texts: () => [...el.querySelectorAll('li .open')].map(row => row.textContent?.replace(/\s+/g, ' ').trim()),
    };
  }

  it('names what is kept, with the keys of the pinned ones', () => {
    const { texts } = create(
      [testFavourites([{ label: 'Feed', pinned: true }, { kind: 'record', entity: 'account', label: null }, { label: 'Old', deleted: true }])],
      [{ entity: 'account', record_id: 'a1', label: 'Najd Cooling' }, { entity: 'account', record_id: 'a2', label: null }],
    );
    expect(texts()).toEqual(['FeedCtrl+1', 'Accounts', 'Oldshell.deletedRecord', 'Najd CoolingAccounts', 'Accounts']);
  });

  it('keeps the new order when an item is dragged', () => {
    const { rows, saved } = create([testFavourites([{}, {}, {}])]);
    rows()[0].dispatchEvent(new Event('dragstart'));
    rows()[2].dispatchEvent(new Event('drop', { cancelable: true }));
    expect(saved()).toEqual(['/p1', '/p2', '/p0']);
  });

  it('moves an item with the keyboard, as far as the list goes', () => {
    const { rows, put, saved } = create([testFavourites([{}, {}])]);
    const press = (row: number, key: string) =>
      rows()[row].querySelector('.open')!.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, cancelable: true }));
    press(0, 'ArrowUp');
    expect(put).not.toHaveBeenCalled();
    press(0, 'ArrowDown');
    expect(saved()).toEqual(['/p1', '/p0']);
  });

  it('says how to keep something when nothing is kept', () => {
    expect(create([]).el.textContent).toContain('shell.noFavourites');
  });

  it('does not say that nothing is kept when it could not ask', () => {
    const get = () => throwError(() => ({ kind: 'internal', message: 'down' }));
    TestBed.configureTestingModule({ imports: [FavouritesPageComponent], providers: menuProviders(undefined, { get }) });
    const fixture = TestBed.createComponent(FavouritesPageComponent);
    TestBed.tick();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('[data-testid="message-error"]')).toHaveLength(2);
    expect(el.querySelector('[data-testid="message-empty"]')).toBeNull();
  });
});
