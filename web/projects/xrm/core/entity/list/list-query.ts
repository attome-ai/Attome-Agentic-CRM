import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { ApiError, LangService, LocalFormat } from '@attome/base';
import type { EntityRecord, EntitySchema } from '@attome/xrm';
import { EntityService, listRecord } from '@attome/xrm/core/entity/data';
import { DayClock, ListCondition, asSet, filtersOf, savedFiltersOf, viewConditions } from '@attome/xrm/core/entity/shared';
import {
  AvailableView, ListRequest, QueryColumnDef, QueryExecResponse, QueryFilter, QueryService, ViewAdminService, ViewKind,
} from '@attome/xrm/core/query/data';
import { Observable, Subscription, catchError, filter, map, of } from 'rxjs';

import { ListAddress, NOTHING_ASKED, readAddress, readOrder, writeAddress, writeOrder } from './list-address';
import { ListColumn, isTechnical, listColumns } from './list-columns';

/** What the server said about the query behind a list. */
export interface ReturnedQuery {
  id: string;
  columns: QueryColumnDef[];
  /** Whether its rows are records of one type, so that every field of the type can narrow it. */
  ofOneType: boolean;
  editable: boolean;
}

/** How many records can be taken at once: ticked, or put in a file just as the list shows them. */
export const WHOLE_LIST = 2000;

/** The ways a list can be drawn, in the order they are offered. */
export const VIEW_KINDS: readonly ViewKind[] = ['list', 'kanban', 'calendar', 'timeline', 'chart', 'map'];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The view a record type has for lists inside another record: "Contacts (Related)". */
const forInside = (view: AvailableView): boolean => view.name.endsWith(' (Related)');

/**
 * What a list shows: which view, narrowed by which conditions, in which order.
 * A page has one of these for its table, its board and its calendar alike, so
 * a search or a filter stays when somebody looks at the same records another
 * way. A page keeps it in its address (`followAddress`): Back, a reload and a
 * link sent to a colleague show the same list.
 */
@Injectable()
export class ListQuery {
  private readonly router = inject(Router);
  private readonly viewService = inject(ViewAdminService);
  private readonly queries = inject(QueryService);
  private readonly entities = inject(EntityService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly destroyRef = inject(DestroyRef);

  readonly entity = signal('');
  readonly schema = signal<EntitySchema | null>(null);
  /** Whether the fields were asked for and answered, with or without success. */
  readonly described = signal(false);
  /** The views the person may use; `null` while they are read. */
  readonly views = signal<AvailableView[] | null>(null);
  /** Why there is no list at all. */
  readonly problem = signal<string | null>(null);
  /** What always narrows this list: the record whose lines it shows. */
  readonly fixed = signal<readonly QueryFilter[]>([], { equal: same });
  readonly asked = signal<ListAddress>(NOTHING_ASKED, { equal: same });
  /** How many records there are; `null` until the server says. */
  readonly total = signal<number | null>(null);
  /** The count of a very long list is near the truth, not exact. */
  readonly about = signal(false);
  readonly returned = signal<ReturnedQuery | null>(null, { equal: same });
  private readonly turn = signal(0);
  private inAddress = false;
  private opening = new Subscription();
  /** The columns somebody picked from those the view has; `null` leaves it to the view. */
  readonly columns = signal<readonly string[] | null>(null);

  readonly view = computed<AvailableView | null>(() => {
    const views = this.views() ?? [];
    const wanted = this.asked().view;
    return views.find(view => view.id === wanted) ?? (this.fixed().length ? views.find(forInside) : undefined)
      ?? views.find(view => view.is_default) ?? views.at(0) ?? null;
  });
  readonly kind = computed<ViewKind>(() => this.view()?.kind ?? 'list');
  /** The ways these records can be shown: those somebody made a view for. */
  readonly kinds = computed(() => VIEW_KINDS.filter(kind => this.views()?.some(view => view.kind === kind)));
  readonly ofThisKind = computed(() => (this.views() ?? []).filter(view => view.kind === this.kind()));

  private readonly fields = computed(() => new Map((this.schema()?.fields ?? []).map(field => [field.name, field])));
  /** The conditions in force, in words this page knows wherever it can. */
  readonly conditions = computed<readonly ListCondition[]>(() =>
    (this.asked().conditions ?? viewConditions(this.view()?.view_metadata)).map(each => asSet(each, this.fields().get(each.field))));
  readonly narrowed = computed(() => this.conditions().length > 0 || !!this.asked().tag || !!this.asked().search.trim());
  /** Everything that narrows the list, as the server takes it. */
  readonly filters = computed<readonly QueryFilter[]>(() => {
    const { tag } = this.asked();
    return [
      ...this.fixed(),
      ...this.conditions().flatMap(each => filtersOf(each, this.fields().get(each.field), this.clock())),
      ...(tag ? [{ field: 'id', op: 'tagged', value: tag }] : []),
    ];
  }, { equal: same });

  /** The order asked for, else the one the view was saved with. */
  readonly sort = computed(() => this.asked().sort ?? readOrder(this.view()?.view_metadata?.['sort']), { equal: same });

  /** Every column there is to show; the technical ones only where the view shows them. */
  readonly offered = computed<readonly ListColumn[]>(() =>
    listColumns(this.returned()?.columns ?? [], this.schema(), this.lang).filter(column => column.shown || !isTechnical(column.name)));
  readonly shown = computed<readonly ListColumn[]>(() => {
    const picked = this.columns();
    return this.offered().filter(column => (picked ? picked.includes(column.name) : column.shown));
  });

  /** What to ask the server for; `null` until the views are known. */
  readonly request = computed<ListRequest | null>(() => {
    const view = this.view();
    // What a condition means depends on its field: a day is asked for differently than a moment.
    if (!view || (!this.described() && this.conditions().length)) return null;
    const { search, page } = this.asked();
    return {
      entity: this.entity(), view: view.id, filters: this.filters(), search: search.trim(), sort: this.sort(), page, turn: this.turn(),
    };
  }, { equal: same });

  constructor() {
    this.destroyRef.onDestroy(() => this.opening.unsubscribe());
    effect(onCleanup => {
      const entity = this.entity();
      this.lang.current(); // its labels come in the reader's language
      if (!entity) return;
      // Without its fields the list still works: its columns keep the names the view gives them.
      const reading = untracked(() => this.entities.getSchema(entity).pipe(catchError(() => of(null))).subscribe(schema => {
        this.schema.set(schema);
        this.described.set(true);
      }));
      onCleanup(() => reading.unsubscribe());
    });
  }

  /** Reads the list from the page's address, and keeps it there. */
  followAddress(): void {
    this.inAddress = true;
    this.router.events.pipe(
      filter(event => event instanceof NavigationEnd),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => this.asked.set(this.address()));
  }

  /** Starts with the records of `entity`. */
  open(entity: string, view: string | null = null): void {
    if (entity !== this.entity()) {
      this.schema.set(null);
      this.described.set(false);
    }
    this.entity.set(entity);
    this.views.set(null);
    this.total.set(null);
    this.returned.set(null);
    this.columns.set(null);
    this.asked.set(this.inAddress ? this.address() : { ...NOTHING_ASKED, view });
    this.load();
  }

  /** Reads the views; also the way to try again. */
  load(): void {
    this.opening.unsubscribe();
    this.problem.set(null);
    const entity = this.entity();
    if (!entity) return;
    this.opening = this.viewService.listAvailable(entity).subscribe({
      next: found => {
        // On its own page a record type does not offer the view made for other places.
        const own = found.filter(view => !forInside(view));
        this.views.set(this.fixed().length || !own.length ? found : own);
        if (!found.length) this.problem.set(this.lang.translate('recordList.noViews'));
      },
      error: (error: ApiError) => this.problem.set(this.lang.errorText(error)),
    });
  }

  /** Takes note of what the server answered. */
  take({ metadata, data }: QueryExecResponse): void {
    this.total.set(data.total);
    this.about.set(data.total_estimated === true);
    this.returned.set({
      id: metadata.query_id, columns: data.columns, ofOneType: !!metadata.entity_logical_name, editable: metadata.can_edit_query,
    });
  }

  /** The same list again, with what changed since. */
  again(): void { this.turn.update(turn => turn + 1); }

  /** Every record the list shows, whatever page it stands on. */
  all(): Observable<EntityRecord[]> {
    const request = this.request();
    if (!request) return of([]);
    return this.queries.list({ ...request, page: 1 }, WHOLE_LIST).pipe(map(answer => answer.data.records.map(listRecord)));
  }

  /** What a view needs to know to show this again: the columns, what narrows them, and their order. */
  asSaved(): { columns: QueryColumnDef[]; metadata: Record<string, unknown> } {
    const shown = new Set(this.shown().map(column => column.name));
    const filters = this.conditions().flatMap(each => savedFiltersOf(each, this.fields().get(each.field), this.clock()));
    const sort = this.sort();
    const mobile = this.view()?.view_metadata?.['mobile'];
    return {
      columns: (this.returned()?.columns ?? []).map(column => ({ ...column, is_visible: shown.has(column.name) })),
      metadata: { ...(filters.length && { filters }), ...(sort && { sort: writeOrder(sort) }), ...(mobile ? { mobile } : {}) },
    };
  }

  /** Another view, as it was saved: its own conditions and order. `null` is the one everybody starts with. */
  choose(view: string | null): void {
    if (view === this.view()?.id) return;
    this.columns.set(null);
    this.ask({ view, conditions: null, sort: null });
  }

  /** The same records shown another way; what the person narrowed them by stays. */
  showAs(kind: ViewKind, split = false): void {
    if (kind === this.kind()) {
      if (split !== this.asked().split) this.ask({ split });
      return;
    }
    const views = (this.views() ?? []).filter(view => view.kind === kind);
    const view = views.find(each => each.is_default) ?? views.at(0);
    if (view) this.ask({ view: view.id, sort: null, split });
  }

  narrow(conditions: readonly ListCondition[]): void { this.ask({ conditions }); }

  /** Takes one of the conditions out. */
  drop(condition: ListCondition): void { this.narrow(this.conditions().filter(each => each !== condition)); }

  dropTag(): void { this.ask({ tag: null }); }

  /** Everything the view has, whatever narrowed it. */
  clear(): void { this.ask({ conditions: [], tag: null, search: '' }); }

  /** While a person types, the address changes in place, so Back does not go letter by letter. */
  search(text: string): void { this.ask({ search: text }, true); }

  sortBy(field: string): void {
    const now = this.sort();
    this.ask({ sort: { field, descending: now?.field === field && !now.descending } });
  }

  turnTo(page: number): void { this.ask({ page }); }

  /** Shows a column, or hides it again; the last one stays. */
  toggle(name: string): void {
    const now = this.shown().map(column => column.name);
    const next = now.includes(name) ? now.filter(each => each !== name) : [...now, name];
    if (next.length) this.columns.set(next);
  }

  /** The viewer's own day, for "today" and "this month". */
  clock(): DayClock {
    return { today: this.format.today(), startOf: day => this.format.at(day).toISOString() };
  }

  private address(): ListAddress {
    return readAddress(this.router.parseUrl(this.router.url).queryParamMap);
  }

  private ask(change: Partial<ListAddress>, inPlace = false): void {
    this.asked.update(now => ({ ...now, page: 1, ...change }));
    if (!this.inAddress) return;
    const tree = writeAddress(this.router.parseUrl(this.router.url), this.asked());
    void this.router.navigateByUrl(tree, { replaceUrl: inPlace });
  }
}
