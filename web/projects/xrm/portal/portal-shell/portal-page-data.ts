import { Injectable, inject } from '@angular/core';
import { LangService, apiErrorOf } from '@attome/base';
import type { EntityRecord, EntitySchema, FieldSchema, LookupMeta } from '@attome/xrm';
import {
  type ComponentView, NO_ROWS, PAGE_ROWS, type PageBinding, type PageDoc, type PageRows, type PageSource, type RowsAsked,
} from '@attome/xrm/core/page-runtime';
import type { QueryColumnDef } from '@attome/xrm/core/query/data';
import { Observable, catchError, forkJoin, map, of, shareReplay, switchMap, tap, throwError } from 'rxjs';

import { type PortalEntityView, type PortalField, type PortalRecord, PortalSiteService } from './portal-site.service';

/** The most records a portal's list gives at once (`PORTAL_MAX_PAGE_SIZE`). */
const MOST = 100;
/** The most linked records asked for one by one, beside their type's newest. */
const SINGLY = 10;
/** Kinds a page of a portal has no way to show. */
const UNSEEN: ReadonlySet<string> = new Set(['file', 'image', 'json', 'geolocation']);

/**
 * D1-T2's binding filters as the portal record API takes them: equality
 * only, one query parameter per field. Any other condition has no portal
 * form, so a binding with one cannot be shown (`null`). Pure.
 */
export function portalFilters(binding: PageBinding, recordId: string | null): Record<string, string> | null {
  const out: Record<string, string> = {};
  if (binding.related_by) {
    if (!recordId) return null;
    out[binding.related_by] = recordId;
  }
  for (const c of binding.where ?? []) {
    if (c.op !== 'eq' || Array.isArray(c.value)) return null;
    out[c.field] = String(c.value);
  }
  return out;
}

/** The name of a field or a type nobody gave a label. Pure. */
export function inWords(name: string): string {
  const words = name.replace(/_(?:ref|id)$/, '').replaceAll('_', ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Whether a person of the portal gets something from seeing this field. */
function isSeen(field: PortalField, all: readonly PortalField[]): boolean {
  if (field.readable === false || UNSEEN.has(field.field_type)) return false;
  // A link to a type this person may not read is an id nobody can name.
  if (field.field_type === 'lookup') return !!field.lookup_entity;
  // An amount is written with its currency.
  return !all.some(each => each.field_type === 'currency' && `${each.name}_currency` === field.name);
}

/** What the portal says of a record type, as the parts of a page read it. Pure. */
export function schemaOf(view: PortalEntityView): EntitySchema {
  const label = view.label || inWords(view.entity);
  return {
    id: view.entity,
    name: label,
    plural_name: label,
    relationships: [],
    primary_name_attribute: view.primary_name ?? undefined,
    fields: view.fields.filter(field => isSeen(field, view.fields)).map((field, at): FieldSchema => ({
      id: field.name,
      entity_id: view.entity,
      name: field.name,
      display_name: field.label || inWords(field.name),
      field_type: field.field_type as FieldSchema['field_type'],
      options: field.field_type === 'lookup' ? null : field.options as FieldSchema['options'],
      sort_order: at,
      is_required: field.required,
      max_length: field.max_length,
      is_read_only: !field.writable,
    })),
  };
}

/** The columns of a type's list. Their headings are the schema's, so they follow the reader's language. */
function columnsOf(view: PortalEntityView): QueryColumnDef[] {
  const ordered = new Set(view.fields.filter(field => field.filterable).map(field => field.name));
  const column = (name: string, data_type: string, is_visible = true): QueryColumnDef => ({
    name, display_name: name, data_type, is_visible, is_sortable: ordered.has(name), is_searchable: false, is_clickable: false, route_template: '',
  });
  return [...schemaOf(view).fields.map(field => column(field.name, field.field_type)), column('created_at', 'date_time', false)];
}

/**
 * G12-T1: where a page inside the portal gets what it shows, standing in for
 * `PageDataService` (provided by the page host): pages by name, records and
 * what their fields are called through the portal's own API, no staff roles,
 * and no flows or actions (a portal user starts neither).
 */
@Injectable()
export class PortalPageData implements PageSource {
  private readonly site = inject(PortalSiteService);
  private readonly lang = inject(LangService);

  /** Asked for once while the page is open: a portal's budget of reads is small. */
  private readonly views = new Map<string, Observable<PortalEntityView>>();
  private readonly newest = new Map<string, Observable<PortalRecord[]>>();
  /** What the records seen so far are called, by id. */
  private readonly names = new Map<string, string>();

  readonly inApp = false;

  private keyword(): string {
    return this.site.keyword() ?? '';
  }

  page(name: string): Observable<PageDoc> {
    return this.site.page(this.keyword(), name).pipe(map(p => p.doc));
  }

  myRoles(): Observable<string[]> {
    return of([]);
  }

  /** What the portal says of a record type, in the reader's language. */
  view(entity: string): Observable<PortalEntityView> {
    return once(this.views, `${this.lang.current()}:${entity}`, () => this.site.describe(this.keyword(), entity));
  }

  schema(entity: string): Observable<EntitySchema> {
    return this.view(entity).pipe(map(schemaOf));
  }

  rows(binding: PageBinding, recordId: string | null, asked: RowsAsked = {}): Observable<PageRows> {
    const { entity } = binding;
    const filters = entity ? portalFilters(binding, recordId) : null;
    if (!entity || !filters) return of(NO_ROWS);
    return this.view(entity).pipe(switchMap(view => {
      const ordered = asked.latest && view.fields.some(field => field.name === asked.latest && field.filterable);
      return this.site.records(this.keyword(), entity, {
        page: String(asked.page ?? 1),
        page_size: String(asked.size ?? PAGE_ROWS),
        ...(ordered && { order_by: asked.latest!, order: 'desc' }),
        ...filters,
      }).pipe(switchMap(page => this.withNames(view, page.items).pipe(map((records): PageRows => ({
        entity,
        kind: null,
        columns: columnsOf(view),
        records: records.map(({ id, data, lookups, created_at }) => ({ ...data, id, created_at, __lookups: lookups })),
        total: page.total,
        size: page.page_size,
        filters: [],
      })))));
    }));
  }

  record(entity: string, id: string): Observable<EntityRecord> {
    return this.view(entity).pipe(
      switchMap(view => this.site.record(this.keyword(), entity, id).pipe(switchMap(found => this.withNames(view, [found])))),
      map(([found]) => found),
    );
  }

  /** The records a link may name, by what they are called. */
  choices(entity: string): Observable<{ id: string; name: string }[]> {
    return this.known(entity).pipe(map(records => records.map(({ id }) => ({ id, name: this.names.get(id) || id }))));
  }

  route(target: string): string {
    return target.replace(/^\/p\/-(?=\/|$)/, `/p/${encodeURIComponent(this.keyword())}`);
  }

  /** A portal serves no custom components of its own. */
  component(): Observable<ComponentView> {
    return throwError(() => apiErrorOf(404, { error: 'not_found' }, null));
  }

  startFlow(): Observable<unknown> {
    return throwError(() => apiErrorOf(403, { error: 'forbidden' }, null));
  }

  runAction(): Observable<unknown> {
    return this.startFlow();
  }

  /** The records with what their links are called, as far as the portal lets this person read that. */
  private withNames(view: PortalEntityView, records: readonly PortalRecord[]): Observable<EntityRecord[]> {
    const links = view.fields.filter(field => field.lookup_entity && field.readable !== false);
    const wanted = new Map<string, Set<string>>();
    for (const { name, lookup_entity } of links) {
      const ids = wanted.get(lookup_entity!) ?? new Set<string>();
      for (const { data } of records) if (typeof data[name] === 'string') ids.add(data[name]);
      if (ids.size) wanted.set(lookup_entity!, ids);
    }
    const learnt = [...wanted].map(([entity, ids]) => this.learn(entity, [...ids]));
    return (learnt.length ? forkJoin(learnt) : of([])).pipe(map(() => records.map((record): EntityRecord => ({
      id: record.id,
      entity_id: view.entity,
      data: record.data,
      lookups: Object.fromEntries(links.flatMap(({ name }): [string, LookupMeta][] => {
        const called = this.names.get(String(record.data[name] ?? ''));
        return called ? [[name, { exists: true, is_active: true, name: called }]] : [];
      })),
      created_at: record.created_at ?? '',
      updated_at: record.updated_at ?? record.created_at ?? '',
      row_version: record.row_version,
    }))));
  }

  /** Finds out what the records `ids` are called. One this person may not read keeps no name. */
  private learn(entity: string, ids: readonly string[]): Observable<unknown> {
    const missing = () => ids.filter(id => !this.names.has(id));
    if (!missing().length) return of(null);
    return this.known(entity).pipe(
      switchMap(() => {
        const left = missing().slice(0, SINGLY);
        return left.length ? forkJoin(left.map(id => this.view(entity).pipe(
          switchMap(view => this.site.record(this.keyword(), entity, id).pipe(tap(one => this.remember(view, one)))),
          catchError(() => of(null)),
        ))) : of(null);
      }),
      catchError(() => of(null)),
    );
  }

  /** A type's newest records, their names remembered. */
  private known(entity: string): Observable<PortalRecord[]> {
    return once(this.newest, entity, () => this.view(entity).pipe(switchMap(view =>
      this.site.records(this.keyword(), entity, { page: '1', page_size: String(MOST) }).pipe(
        map(page => page.items),
        tap(records => records.forEach(record => this.remember(view, record))),
      ))));
  }

  private remember({ primary_name }: PortalEntityView, { id, data }: PortalRecord): void {
    const name = primary_name ? data[primary_name] : data['name'] ?? data['title'];
    this.names.set(id, typeof name === 'string' || typeof name === 'number' ? String(name) : '');
  }
}

/** The answer to a question asked before, or its first answer; one that failed is asked again next time. */
function once<T>(asked: Map<string, Observable<T>>, key: string, ask: () => Observable<T>): Observable<T> {
  const before = asked.get(key);
  if (before) return before;
  const answer = ask().pipe(
    catchError((error: unknown) => {
      asked.delete(key);
      return throwError(() => error);
    }),
    shareReplay({ bufferSize: 1, refCount: false }),
  );
  asked.set(key, answer);
  return answer;
}
