import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { ApiError, LangService, SdkService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { Observable, filter, firstValueFrom, of, tap } from 'rxjs';

/** One kept item: a record, a view or a page (B9-T2). */
export interface FavouriteItem {
  id: string;
  kind: 'record' | 'view' | 'page';
  entity: string | null;
  ref: string;
  label: string | null;
  pinned: boolean;
  /** A record deleted since it was kept. */
  deleted: boolean;
}

/** What is kept: a record under its type and id, a view the same way, a page under its address. */
export type Kept = Pick<FavouriteItem, 'kind' | 'entity' | 'ref'>;

/** A person's own list (`team_id` null) or a team's. */
export interface FavouriteList {
  id: string;
  name: string;
  team_id: string | null;
  items: FavouriteItem[];
}

/** A record the person opened lately. */
export interface RecentItem {
  entity: string;
  record_id: string;
  label: string | null;
  opened_at: string;
  deleted: boolean;
}

/** An item as saved: what the list endpoints take. */
type FavouriteItemInput = Omit<FavouriteItem, 'id' | 'deleted'>;

interface Page<T> { items: T[] }

/** How long opens wait to go out together. */
export const RECENT_FLUSH_MS = 5_000;
/** The most opens the API takes at once. */
const RECENT_BATCH = 50;
/** Pinned items a list may hold: the Ctrl+1..9 shortcuts. */
export const MAX_PINNED_FAVOURITES = 9;
/** The longest name the API takes. */
const LABEL_MAX = 200;
/** The name of the list a starred record goes to when the person has none. */
const DEFAULT_LIST_NAME = 'Favourites';

const RECORD_URL = /^\/xrm\/entity\/([a-z][a-z0-9_]{0,62})\/form\?(?:.*&)?id=([0-9a-f-]{36})(?:&|$)/i;

/** The record a form's address opens, if any. */
export function recordFromUrl(url: string): { entity: string; record_id: string } | null {
  const match = RECORD_URL.exec(url);
  return match ? { entity: match[1], record_id: match[2].toLowerCase() } : null;
}

/** What the page at `url` is kept as: the record when it is a record's page. */
export function keptAs(url: string): Kept {
  const record = recordFromUrl(url);
  return record ? { kind: 'record', entity: record.entity, ref: record.record_id } : { kind: 'page', entity: null, ref: url };
}

const same = (a: Kept, b: Kept): boolean => a.kind === b.kind && a.entity === b.entity && a.ref === b.ref;

/** An item back in the shape the list endpoints take. */
const toInput = ({ kind, entity, ref, label, pinned }: FavouriteItemInput): FavouriteItemInput => ({ kind, entity, ref, label, pinned });

/** `items` with the one at `from` moved to `to`. */
function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/**
 * Recent records and favourites for the signed-in person (B9-T3): the lists,
 * the opens reported in batches, the pinned items behind Ctrl+1..9, and
 * opening any of them. Every change saves the whole list, as the API takes it.
 */
@Injectable({ providedIn: 'root' })
export class FavouritesService {
  private readonly sdk = inject(SdkService);
  private readonly router = inject(Router);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly destroyRef = inject(DestroyRef);

  /** Null until they were read; what was read stays when they cannot be read again. */
  private readonly read = signal<FavouriteList[] | null>(null);
  private readonly opened = signal<RecentItem[] | null>(null);
  readonly lists = computed(() => this.read() ?? []);
  readonly recent = computed(() => this.opened() ?? []);
  readonly known = computed(() => !!this.read());
  readonly recentKnown = computed(() => !!this.opened());
  /** Why the lists, or the recent records, could not be read or cleared. */
  readonly problem = signal<string | null>(null);
  readonly recentProblem = signal<string | null>(null);

  /** Pinned items, own lists first, in list order; the first nine. */
  readonly pinned = computed(() =>
    this.lists()
      .flatMap(list => list.items.filter(item => item.pinned && !item.deleted))
      .slice(0, MAX_PINNED_FAVOURITES));

  private pending: { entity: string; record_id: string }[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private tracking = false;
  /** The change under way; the next one waits for it. */
  private last: Promise<unknown> | null = null;

  /** Loads the lists and recents, and starts noting record opens. */
  start(): void {
    this.reload();
    if (this.tracking) return;
    this.tracking = true;
    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe(e => {
        const opened = recordFromUrl((e as NavigationEnd).urlAfterRedirects);
        if (opened) this.noteOpen(opened.entity, opened.record_id);
      });
  }

  reload(): void {
    this.readLists().subscribe({ error: () => undefined });
    this.loadRecent();
  }

  private readLists(): Observable<unknown> {
    this.problem.set(null);
    return this.sdk.get<Page<FavouriteList>>('/api/v1/me/favourites').pipe(tap({
      next: page => this.read.set(page.items),
      error: (e: ApiError) => this.problem.set(this.lang.errorText(e)),
    }));
  }

  loadRecent(): void {
    this.recentProblem.set(null);
    this.sdk.get<Page<RecentItem>>('/api/v1/me/recent', { query: { limit: '20' } }).subscribe({
      next: page => this.opened.set(page.items),
      error: (e: ApiError) => this.recentProblem.set(this.lang.errorText(e)),
    });
  }

  /** Notes one open; they go out together a few seconds later. */
  noteOpen(entity: string, recordId: string): void {
    this.pending = this.pending.filter(o => !(o.entity === entity && o.record_id === recordId));
    this.pending.push({ entity, record_id: recordId });
    if (this.pending.length >= RECENT_BATCH) {
      this.flush();
      return;
    }
    this.flushTimer ??= setTimeout(() => this.flush(), RECENT_FLUSH_MS);
  }

  /** Sends the noted opens now. */
  private flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const items = this.pending.slice(-RECENT_BATCH);
    this.pending = [];
    if (!items.length) return;
    this.sdk.post<void>('/api/v1/me/recent', { body: { items } }).subscribe({
      next: () => this.loadRecent(),
      error: () => undefined,
    });
  }

  clearRecent(): void {
    this.pending = [];
    this.recentProblem.set(null);
    this.sdk.delete('/api/v1/me/recent').subscribe({ next: () => this.opened.set([]), error: (e: ApiError) => this.recentProblem.set(this.lang.errorText(e)) });
  }

  /** The first own list that holds it, if any. */
  holding(what: Kept): FavouriteList | null {
    return this.lists().find(list => !list.team_id && list.items.some(item => same(item, what))) ?? null;
  }

  /**
   * Keeps something in the person's first own list, made when there is none,
   * or takes it out again. True once it is kept, false once it is gone, null
   * when that was refused, which was said.
   */
  async toggle(what: Kept, label: string | null): Promise<boolean | null> {
    const keep = !this.holding(what);
    const done = await this.change(() => {
      const list = this.holding(what);
      // A star that looked empty only because the lists were unknown is not taken away.
      if (keep === !!list) return null;
      if (list) return this.put(list, list.items.filter(item => !same(item, what)));
      const added: FavouriteItemInput = { kind: what.kind, entity: what.entity, ref: what.ref, label: label?.slice(0, LABEL_MAX) ?? null, pinned: false };
      const own = this.lists().find(one => !one.team_id);
      return own ? this.put(own, [...own.items, added])
        : this.sdk.post('/api/v1/me/favourites/lists', { body: { name: DEFAULT_LIST_NAME, items: [added] } });
    });
    return done ? keep : null;
  }

  move(list: FavouriteList, from: number, to: number): void {
    const item = list.items[from];
    this.rewrite(list, items => moved(items, items.findIndex(one => same(one, item)), to));
  }

  togglePin(list: FavouriteList, item: FavouriteItem): void {
    this.rewrite(list, items => items.map(one => (same(one, item) ? { ...one, pinned: !item.pinned } : one)));
  }

  remove(list: FavouriteList, item: FavouriteItem): void {
    this.rewrite(list, items => items.filter(one => !same(one, item)));
  }

  /** Changes one list as it is by then: saving gives every item a new id, so an item is known by what it keeps. */
  private rewrite(list: FavouriteList, change: (items: readonly FavouriteItem[]) => FavouriteItem[]): void {
    void this.change(() => {
      const now = this.lists().find(one => one.id === list.id);
      return now ? this.put(now, change(now.items)) : null;
    });
  }

  private put(list: FavouriteList, items: readonly FavouriteItemInput[]): Observable<unknown> {
    const path = list.team_id
      ? `/api/v1/teams/${list.team_id}/favourites/lists/${list.id}`
      : `/api/v1/me/favourites/lists/${list.id}`;
    return this.sdk.put(path, { body: { name: list.name, items: items.map(toInput) } });
  }

  /**
   * One change after the other, each made of the lists as they are by then, so
   * that none undoes the one before it and none makes a second list beside
   * one that could not be read. A refusal is said.
   */
  private change(write: () => Observable<unknown> | null): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      try {
        if (!this.known()) await firstValueFrom(this.readLists());
        await firstValueFrom(write() ?? of(null));
        return true;
      } catch (error) {
        void this.dialogs.error({ title: this.lang.translate('shell.favouritesKept'), message: this.lang.errorText(error as ApiError) });
        return false;
      } finally {
        if (this.known()) await firstValueFrom(this.readLists()).catch(() => undefined);
      }
    };
    const mine = this.last ? this.last.then(run) : run();
    this.last = mine;
    void mine.then(() => { if (this.last === mine) this.last = null; });
    return mine;
  }

  /** Opens a kept item: a record's form, a view's list, or a page. */
  open(item: Kept): void {
    if (item.kind === 'record' && item.entity) {
      void this.router.navigate(['/xrm', 'entity', item.entity, 'form'], { queryParams: { id: item.ref } });
    } else if (item.kind === 'view' && item.entity) {
      void this.router.navigate(['/xrm', 'entity', item.entity, 'list'], { queryParams: { view: item.ref } });
    } else if (item.kind === 'page') {
      void this.router.navigateByUrl(item.ref);
    }
  }

  /** Ctrl+N: opens the Nth pinned item (1-based); false when there is none. */
  openPinned(n: number): boolean {
    const item = this.pinned()[n - 1];
    if (!item) return false;
    this.open(item);
    return true;
  }
}
