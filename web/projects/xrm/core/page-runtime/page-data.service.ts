import { Injectable, inject } from '@angular/core';
import { ApiError, Page, SdkService, apiErrorOf } from '@attome/base';
import type { EntityRecord, EntitySchema } from '@attome/xrm';
import { EntityService, entityFormRoute, entityListRoute } from '@attome/xrm/core/entity/data';
import { viewConditions } from '@attome/xrm/core/entity/shared';
import { QueryColumnDef, QueryFilter, QueryService, ViewKind } from '@attome/xrm/core/query/data';
import { Observable, catchError, map, of, switchMap, throwError } from 'rxjs';

import { PageBinding, PageDoc, bindingFilters } from './page-model';

/** One cooked artefact of the current version (`GET /api/v1/cooked/{kind}`). */
interface CookedRef { key: string; hash: string; url: string; }

/** The records a part of a page shows, and what the server says about them. */
export interface PageRows {
  /** The record type they are of; `null` when a query adds records up or mixes several types. */
  entity: string | null;
  /** How the view they come from is drawn; `null` when they come from no view. */
  kind: ViewKind | null;
  columns: QueryColumnDef[];
  records: Record<string, unknown>[];
  /** How many there are in all; `null` when the server does not say. */
  total: number | null;
  /** How many the server gives at once, when that may be fewer than asked for. */
  size?: number;
  /** Everything that narrowed them, so the list of their type can show the same ones. */
  filters: readonly QueryFilter[];
}

/** Which of a part's records to read. */
export interface RowsAsked {
  readonly page?: number;
  readonly size?: number;
  /** The field they are ordered by, the latest first. */
  readonly latest?: string | null;
}

/**
 * T3-T2: a published custom component and where its module is
 * (`GET /api/v1/model/components/{id}`); `module_url` and `integrity` are
 * null when no installed package carries the module.
 */
export interface ComponentView {
  id: string;
  name: string;
  tag: string;
  module: string;
  module_url: string | null;
  integrity: string | null;
  properties: Record<string, unknown>[];
  events: Record<string, unknown>[];
  label_en: string | null;
  label_ar: string | null;
}

/** The most records a part of a page reads at once. */
export const PAGE_ROWS = 50;

/**
 * Where a page gets what it shows, and what its events reach. The staff app
 * and a web portal each have their own.
 */
export interface PageSource {
  /** Whether a part may open the app's own pages: a record, its list, a view as a board or a map. */
  readonly inApp: boolean;
  page(id: string): Observable<PageDoc>;
  /** The caller's role names; none when they cannot be read. */
  myRoles(): Observable<string[]>;
  /** What a record type is; it fails with 403 or 404 when it is not installed or not the caller's to read. */
  schema(entity: string): Observable<EntitySchema>;
  /**
   * The records a binding names. On a record page `related_by` keeps those
   * whose lookup names `recordId`; without a record such a binding shows
   * nothing rather than every record.
   */
  rows(binding: PageBinding, recordId: string | null, asked?: RowsAsked): Observable<PageRows>;
  record(entity: string, id: string): Observable<EntityRecord>;
  component(id: string): Observable<ComponentView>;
  /** The address of a navigate event as this app writes it; `{id}` stays in it. */
  route(target: string): string;
  /** Starts the flow definition `definitionId` about a record. */
  startFlow(definitionId: string, entity: string | null, recordId: string | null): Observable<unknown>;
  /** Runs the action `actionId` with the record as its arguments. */
  runAction(actionId: string, entity: string | null, recordId: string | null): Observable<unknown>;
}

/** What a part shows that has nothing to ask for. */
export const NO_ROWS: PageRows = { entity: null, kind: null, columns: [], records: [], total: 0, filters: [] };

/** T2-T2: what a page reads and does in the staff app, under the signed-in person's own rights. */
@Injectable({ providedIn: 'root' })
export class PageDataService implements PageSource {
  private readonly sdk = inject(SdkService);
  private readonly query = inject(QueryService);
  private readonly entities = inject(EntityService);
  /** What each view shown so far was saved with. */
  private readonly saved = new Map<string, Record<string, unknown> | null>();

  readonly inApp = true;

  component(id: string): Observable<ComponentView> {
    return this.sdk.get<ComponentView>(`/api/v1/model/components/${encodeURIComponent(id)}`);
  }

  /** The published page `id`; a page not in the current version is a 404. */
  page(id: string): Observable<PageDoc> {
    return this.sdk.get<Page<CookedRef>>('/api/v1/cooked/page').pipe(
      map(list => list.items.find(i => i.key === `page:${id}`)),
      switchMap(ref => (ref
        ? this.sdk.get<PageDoc>(ref.url)
        : throwError((): ApiError => apiErrorOf(404, { error: 'not_found' }, null)))),
    );
  }

  myRoles(): Observable<string[]> {
    return this.sdk.get<{ items: string[] }>('/api/v1/me/roles').pipe(
      map(r => r.items ?? []),
      catchError(() => of([])),
    );
  }

  schema(entity: string): Observable<EntitySchema> {
    return this.entities.getSchema(entity);
  }

  /**
   * The server runs a view's query and leaves the conditions and the order it
   * was saved with to whoever shows it. The first answer names them; when
   * there are any, the records are asked for once more with them.
   */
  rows(binding: PageBinding, recordId: string | null, asked: RowsAsked = {}): Observable<PageRows> {
    const { view, query, entity, related_by } = binding;
    const source = view ? { view_id: view } : query ? { query_id: query } : entity ? { entity } : null;
    if (!source || (related_by && !recordId)) return of(NO_ROWS);
    const ask = (saved: Record<string, unknown> | null) => {
      const order = asked.latest ? `-${asked.latest}` : String(saved?.['sort'] ?? '');
      const filters = [...viewConditions(saved).flatMap(each => each.saved ?? []), ...bindingFilters(binding, recordId)];
      return this.query.execute({
        ...source,
        page: asked.page ?? 1,
        page_size: asked.size ?? PAGE_ROWS,
        include_total: true,
        filters,
        ...(order && { order_by: order.replace('-', ''), order_dir: order.startsWith('-') ? 'desc' as const : 'asc' as const }),
      }).pipe(map(({ metadata, data }) => ({ metadata, data, filters })));
    };
    const known = view ? this.saved.get(view) : null;
    return ask(known ?? null).pipe(
      switchMap(answer => {
        if (!view) return of(answer);
        const saved = answer.metadata.view_metadata ?? null;
        this.saved.set(view, saved);
        const asBefore = JSON.stringify([known?.['filters'], known?.['sort']]) === JSON.stringify([saved?.['filters'], saved?.['sort']]);
        return asBefore ? of(answer) : ask(saved);
      }),
      map(({ metadata, data, filters }) => ({
        entity: metadata.entity_logical_name ?? null,
        kind: view ? (metadata.view_kind ?? 'list') as ViewKind : null,
        columns: data.columns,
        records: data.records,
        total: data.total,
        filters,
      })),
    );
  }

  record(entity: string, id: string): Observable<EntityRecord> {
    return this.entities.get(entity, id).pipe(map(found => found as unknown as EntityRecord));
  }

  route(target: string): string {
    return target;
  }

  startFlow(definitionId: string, entity: string | null, recordId: string | null): Observable<unknown> {
    return this.sdk.get<{ logicalname: string }>(`/api/v1/workflow/definitions/${encodeURIComponent(definitionId)}`).pipe(
      switchMap(def => this.sdk.post('/api/v1/workflow/instances', {
        body: {
          definition_logicalname: def.logicalname,
          context: recordId ? { entity, record_id: recordId } : {},
          correlation_entity_id: recordId ?? undefined,
        },
      })),
    );
  }

  runAction(actionId: string, entity: string | null, recordId: string | null): Observable<unknown> {
    return this.sdk.post(`/api/v1/actions/${encodeURIComponent(actionId)}/invoke`, {
      body: { args: recordId ? { entity, id: recordId } : {} },
    });
  }
}

/** The record on its own form. */
export function recordAddress(entity: string, id: string): string {
  return `${entityFormRoute(entity).join('/')}?id=${encodeURIComponent(id)}`;
}

/** The records of a part on the list of their type, narrowed the same way; `null` for a query, which no list shows. Pure. */
export function listAddress(binding: PageBinding | undefined, rows: PageRows | null): string | null {
  if (!binding || !rows?.entity || binding.query || binding.record) return null;
  const asked = new URLSearchParams();
  if (binding.view) asked.set('view', binding.view);
  // A view brings its own conditions; an address that names conditions replaces them.
  if (rows.filters.length && (!binding.view || binding.related_by)) asked.set('filters', JSON.stringify(rows.filters));
  const query = asked.toString();
  return `${entityListRoute(rows.entity).join('/')}${query ? `?${query}` : ''}`;
}
