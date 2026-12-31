import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, map, Observable, shareReplay, throwError } from 'rxjs';
import { ApiComponents, LangService, ListResponse, SdkService } from '@attome/base';
import { EntityRecord, EntitySchema, FieldSchema, ListFilter, ListParams, plainName } from '@attome/xrm';
import { EntityMetadataChangeService } from '@attome/xrm/core/admin/data';
import { QueryService } from '@attome/xrm/core/query/data';
import { listRecord } from './list-record';
import type { SaveStep, StepsAnswer } from './record-steps';

/**
 * P-api-contract Phase 2 — this service's single-record calls are typed from
 * the generated OpenAPI document instead of a hand-written interface, which is
 * the plan's proof that the codegen pipeline is actually usable end to end.
 *
 * It also closed two real drifts the hand-written `EntityRecord` had: the
 * backend's response carries a `lookups` map (P-entity-contract-hardening) the
 * interface never declared, and `created_at`/`updated_at` are nullable on the
 * wire but were typed as required `string`.
 *
 * `list()` below deliberately keeps returning the hand-written `EntityRecord`:
 * it is not a `/api/v1/{entity}/{id}` response at all, it is rows from
 * `POST /api/v1/query/execute` reshaped client-side (D-036). Migrating the
 * remaining hand-written services is incremental follow-up work, not this
 * change (P-api-contract §4).
 */
export type EntityRecordResponse = ApiComponents['schemas']['EntityRecordResponse'];

/** One item of `POST /api/v1/{entity}/bulk` — `crates/engine/attome-api/src/bulk.rs::BulkRecordEnvelope`. */
export type BulkRecordEnvelope   = ApiComponents['schemas']['BulkRecordEnvelope'];
export type BulkOperationResponse = ApiComponents['schemas']['BulkOperationResponse'];
export type BulkOperationStatus   = ApiComponents['schemas']['BulkOperationStatus'];

/** B5-T1..T4: `POST /api/v1/{entity}/bulk-edit` (`attome_records::bulk_edit`). */
export type BulkEditOp = 'set' | 'clear' | 'add' | 'remove' | 'increment';
export interface BulkEditOperation { attribute: string; op: BulkEditOp; value?: unknown }
export interface BulkEditFilter { field: string; op: string; value?: unknown }
export interface BulkEditRequest {
  ids?: string[];
  filters?: BulkEditFilter[];
  operations: BulkEditOperation[];
  quiet?: boolean;
}
export interface BulkEditPreviewRecord { id: string; before: Record<string, unknown>; after: Record<string, unknown> }
export interface BulkEditPreview { matched: number; to_change: number; unchanged: number; samples: BulkEditPreviewRecord[] }
export interface BulkEditUndoItem { id: string; row_version: number; values: Record<string, unknown> }
export interface BulkEditSubmitted {
  /** The bulk operation; empty when nothing needed a change or an approval is pending. */
  id?: string | null;
  total: number;
  matched: number;
  unchanged: number;
  undo: BulkEditUndoItem[];
  approval_request_id?: string | null;
  /** The records in item order: an item result's `index` names its record. */
  record_ids?: string[];
}

/** M12 (data management) — `POST /api/v1/{entity}/export` and its status poll,
 * `crates/engine/attome-api/src/data_export.rs`. */
export type ExportEnqueueResponse = ApiComponents['schemas']['ExportEnqueueResponse'];
export type ExportStatusResponse  = ApiComponents['schemas']['ExportStatusResponse'];

/** M07/M64 (kanban) — `GET/POST /api/v1/{entity}/{id}/transition[s]`,
 * `crates/engine/attome-state/src/record_routes.rs`. The kanban board offers ONLY
 * the transitions this endpoint returns and never computes legality
 * client-side — `POST .../transition` is the sole enforcement point
 * (`attome_core::check_transition`), same as a raw `PATCH`. */
export type AvailableTransition      = ApiComponents['schemas']['AvailableTransition'];
export type TransitionRequestBody    = ApiComponents['schemas']['TransitionRequestBody'];
export type TransitionResult         = ApiComponents['schemas']['TransitionResult'];
export type PaginatedAvailableTransitions =
  ApiComponents['schemas']['PaginatedResponse_AvailableTransition'];

/** `recycle_bin::DeleteImpact` (A18-T4). */
export interface DeleteImpact {
  cascades: { entity: string; field: string; count: number }[];
  blocked_by: { entity: string; field: string; count: number }[];
  orphaned: { entity: string; field: string; count: number }[];
  hidden_dependents: boolean;
  reason_required: boolean;
}

@Injectable({ providedIn: 'root' })
export class EntityService {
  private readonly sdk   = inject(SdkService);
  private readonly query = inject(QueryService);
  private readonly lang  = inject(LangService);

  // ── Schema ────────────────────────────────────────────────────────────────

  // PERF-3 (PLATFORM-REVIEW-2026-08-24 section 4): `getSchema` used to be a bare
  // HTTP call, and `EngineFormBase.ngOnInit` calls it unconditionally on every form
  // open - so every navigation into any of the ~30 entity screens refetched
  // near-static data. Schemas only change when an admin edits metadata.
  //
  // Cache contract:
  //   - Source of truth: `GET /api/v1/schema/{logicalname}?locale=`, always.
  //   - Key: `"{entityName}::{locale}"` (M05/D-426) - a language toggle mid-
  //     session must not serve the other language's cached labels, so the
  //     active `LangService` locale is part of the cache key, not just the
  //     query string.
  //   - Invalidation: `EntityMetadataChangeService.changed$` clears the whole
  //     map the moment an admin creates/updates/deletes an entity, attribute,
  //     or metadata label in *this* browser tab.
  //   - TTL: the backstop for the edit this tab cannot observe - another tab,
  //     another operator, or a bundle applied server-side. `SCHEMA_TTL_MS`
  //     bounds how long such a change can go unseen.
  //   - Failure: a failed request is evicted before it is replayed, so an error
  //     is never cached - the next caller retries against the backend.
  //   - Cold start: empty; the first form open per entity/locale pays the request.

  /**
   * How long a cached schema is served without revalidating. Only covers
   * metadata edits this tab never saw - a local edit invalidates immediately.
   */
  private static readonly SCHEMA_TTL_MS = 5 * 60 * 1000;

  private readonly schemaCache =
    new Map<string, { at: number; schema$: Observable<EntitySchema> }>();

  constructor() {
    inject(EntityMetadataChangeService).changed$
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => this.invalidateSchema());
  }

  /** M05/D-426: the BCP-47 tag threaded to `?locale=` — `LangService.intlLocale()`
   * (e.g. `"ar-SA"`), never the bare `Lang` code, so it resolves through the same
   * requested-locale -> deployment-default -> base-name chain the backend implements. */
  private cacheKey(entityName: string): string {
    return `${entityName}::${this.lang.intlLocale()}`;
  }

  getSchema(entityName: string): Observable<EntitySchema> {
    const key = this.cacheKey(entityName);
    const hit = this.schemaCache.get(key);
    if (hit && Date.now() - hit.at < EntityService.SCHEMA_TTL_MS) {
      return hit.schema$;
    }
    const locale = this.lang.intlLocale();
    const schema$ = this.sdk
      .get<EntitySchema>(`/api/v1/schema/${entityName}`, { query: { locale } })
      .pipe(
        map(inPlainWords),
        // Evict before the error reaches `shareReplay`, so a transient failure is
        // not replayed to every later caller until the TTL expires.
        catchError((err: unknown) => {
          this.schemaCache.delete(key);
          return throwError(() => err);
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    this.schemaCache.set(key, { at: Date.now(), schema$ });
    return schema$;
  }

  /**
   * Drops cached schemas - one entity (every locale variant of it), or all of
   * them when `entityName` is omitted. Called automatically on metadata
   * mutations; exposed for a caller that knows the backend's metadata moved
   * for a reason this tab cannot see.
   */
  invalidateSchema(entityName?: string): void {
    if (entityName === undefined) {
      this.schemaCache.clear();
      return;
    }
    const prefix = `${entityName}::`;
    for (const key of this.schemaCache.keys()) {
      if (key.startsWith(prefix)) this.schemaCache.delete(key);
    }
  }

  // ── Records ───────────────────────────────────────────────────────────────

  // D-036: entity lists go through POST /api/v1/query/execute (the entity's
  // seeded default query) — the platform has no generic /api/v1/list endpoint.
  list(entityName: string, params?: ListParams): Observable<ListResponse<EntityRecord>> {
    const limit  = params?.limit  ?? 50;
    const offset = params?.offset ?? 0;
    const sort   = params?.sorts?.[0];
    return this.query.execute({
      entity:    entityName,
      page:      Math.floor(offset / limit) + 1,
      page_size: limit,
      order_by:  sort?.field ?? '',
      order_dir: sort?.dir   ?? 'asc',
      filters:   params?.filters ?? [],
      // P-stored-query-containment (D-126): query/execute's default flipped
      // to keyset/cursor mode (no total) — this view does page-number
      // pagination and needs the real count, so it must opt in explicitly
      // now instead of relying on the old default.
      include_total: true,
    }).pipe(
      map(res => ({
        data: res.data.records.map(listRecord),
        meta: { total: res.data.total ?? 0, limit, offset },
      })),
    );
  }

  get(entityName: string, id: string): Observable<EntityRecordResponse> {
    return this.sdk.get<EntityRecordResponse>(`/api/v1/${entityName}/${id}`);
  }

  /** `duplicateReason` (A15-T4): why the save goes ahead though it matches
   *  an existing record under an `allow_with_reason` duplicate rule. */
  create(
    entityName: string,
    data: Record<string, unknown>,
    options: { duplicateReason?: string; idempotencyKey?: string } = {},
  ): Observable<EntityRecordResponse> {
    return this.sdk.post<EntityRecordResponse>(`/api/v1/${entityName}`, { body: data }, options);
  }

  update(
    entityName: string,
    id: string,
    patch: Record<string, unknown>,
    rowVersion?: number,
    options: { duplicateReason?: string; mergeAttributes?: boolean; idempotencyKey?: string } = {},
  ): Observable<EntityRecordResponse> {
    return this.sdk.patch<EntityRecordResponse>(`/api/v1/${entityName}/${id}`, { body: patch, ifMatch: rowVersion }, options);
  }

  /**
   * Several saves as one, at most `MOST_STEPS`: all of them are stored or none.
   * The answer always arrives; `refusalIn` finds what was refused in it.
   */
  saveTogether(steps: readonly SaveStep[]): Observable<StepsAnswer> {
    return this.sdk.post<StepsAnswer>('/api/v1/composite', { body: { all_or_none: true, operations: steps } });
  }

  /**
   * The same steps each on its own: one that is refused leaves the others
   * stored. Sent again under the same `key`, nothing is stored twice.
   */
  saveEach(steps: readonly SaveStep[], key: string): Observable<StepsAnswer> {
    return this.sdk.post<StepsAnswer>('/api/v1/composite', { body: { all_or_none: false, operations: steps } }, { idempotencyKey: key });
  }

  /**
   * Soft-deletes a record into the recycle bin. A18: `operationId` groups
   * deletes so {@link restoreOperation} can undo them together; `reason` is
   * kept with the deletion (and required when the entity's bin setting says so).
   */
  delete(entityName: string, id: string, options: { operationId?: string; reason?: string } = {}): Observable<void> {
    const reason = options.reason?.trim();
    const query = reason ? `?reason=${encodeURIComponent(reason)}` : '';
    return this.sdk.delete(`/api/v1/${entityName}/${id}${query}`, undefined, { operationId: options.operationId });
  }

  /** A18-T4: what deleting `ids` would cascade to or be blocked by; changes nothing. */
  deleteImpact(entityName: string, ids: string[]): Observable<DeleteImpact> {
    return this.sdk.post<DeleteImpact>(`/api/v1/${entityName}/delete-impact`, { body: { ids } });
  }

  /** A18: restores every record one delete operation put in the bin. */
  restoreOperation(operationId: string): Observable<{ restored: number; failed: { entity: string; id: string; code: string }[] }> {
    return this.sdk.post(`/api/v1/bin/operations/${encodeURIComponent(operationId)}/restore`, { body: {} });
  }

  /**
   * B7-T3: copies a record through the ordinary create, with the child
   * records of each named relationship; returns the copy's id.
   */
  clone(
    entityName: string,
    id: string,
    children: readonly { entity: string; field: string }[] = [],
  ): Observable<{ id: string | null }> {
    return this.sdk.post<{ id: string | null }>(
      `/api/v1/${encodeURIComponent(entityName)}/${encodeURIComponent(id)}/clone`,
      { body: children.length ? { children } : {} },
    );
  }

  /** B7-T3: a record's child records, counted by relationship. */
  childRecords(entityName: string, id: string): Observable<{ items: { entity: string; field: string; count: number }[] }> {
    return this.sdk.get(`/api/v1/${encodeURIComponent(entityName)}/${encodeURIComponent(id)}/children`);
  }

  /** A28-T2: the values a new record of `entityName` starts with, by field. */
  newDefaults(entityName: string): Observable<Record<string, unknown>> {
    return this.sdk.get<Record<string, unknown>>(`/api/v1/${encodeURIComponent(entityName)}/new`);
  }

  /** B2-T3: one field's change history on a record, newest first. */
  fieldHistory(
    entityName: string,
    id: string,
    field: string,
  ): Observable<ApiComponents['schemas']['CursorPage_RecordHistoryChange']> {
    return this.sdk.get<ApiComponents['schemas']['CursorPage_RecordHistoryChange']>(
      `/api/v1/${encodeURIComponent(entityName)}/${encodeURIComponent(id)}/history`,
      { query: { field, page_size: '50' } },
    );
  }

  restore(entityName: string, id: string): Observable<EntityRecordResponse> {
    return this.sdk.post<EntityRecordResponse>(`/api/v1/${entityName}/${id}/restore`, { body: {} });
  }

  // ── State transitions (M07/M64 kanban) ───────────────────────────────────

  /** The transitions THIS caller may apply to THIS record right now — the
   * kanban board's drop targets, and nothing else ever decides that. */
  listTransitions(entityName: string, id: string): Observable<PaginatedAvailableTransitions> {
    return this.sdk.get<PaginatedAvailableTransitions>(`/api/v1/${entityName}/${id}/transitions`);
  }

  /** The API enforces the transition (`check_transition`) — a rejected edge
   * is a normal `422`, surfaced to the caller like any other validation
   * error, never pre-filtered away client-side beyond what `listTransitions`
   * already offered. */
  transition(
    entityName: string,
    id: string,
    body: TransitionRequestBody,
  ): Observable<TransitionResult> {
    return this.sdk.post<TransitionResult>(`/api/v1/${entityName}/${id}/transition`, { body });
  }

  hardDelete(entityName: string, id: string): Observable<void> {
    return this.sdk.delete(`/api/v1/${entityName}/${id}/hard-delete`);
  }

  // ── M:M relationships (M01 Core P3 gap, D-455) ───────────────────────────

  /** Every live record on `relationship`'s other side currently linked to
   * `id`, paginated. `relationship` names an `relationship_info`
   * row — see `EntitySchema.relationships` (`getSchema`) for the set
   * configured for `entityName`. */
  listRelated(
    entityName: string,
    id: string,
    relationship: string,
    page = 1,
    pageSize = 50,
  ): Observable<{ items: EntityRecordResponse[]; total: number; page: number; page_size: number }> {
    return this.sdk.get<{ items: EntityRecordResponse[]; total: number; page: number; page_size: number }>(
      `/api/v1/${entityName}/${id}/related/${relationship}`,
      { query: { page: String(page), page_size: String(pageSize) } },
    );
  }

  /** Idempotent (upsert-by-natural-key): linking an already-linked pair is a
   * no-op, not a conflict. Requires `update` privilege on BOTH sides. */
  linkRelated(entityName: string, id: string, relationship: string, otherId: string): Observable<void> {
    return this.sdk.post(`/api/v1/${entityName}/${id}/related/${relationship}`, { body: { id: otherId } });
  }

  /** A2-T4: makes `id`'s links on `relationship` exactly `ids`, in one transaction. */
  replaceRelated(entityName: string, id: string, relationship: string, ids: readonly string[]): Observable<void> {
    return this.sdk.put<void>(`/api/v1/${entityName}/${id}/related/${relationship}`, { body: { ids } });
  }

  /** `?id=`, not a request body — `DELETE` conventionally carries none, and
   * `SdkService.delete` has no body-sending variant (see the Rust handler's
   * own doc comment for why this endpoint took the query-param route
   * instead of growing that capability for one caller). */
  unlinkRelated(entityName: string, id: string, relationship: string, otherId: string): Observable<void> {
    return this.sdk.delete(`/api/v1/${entityName}/${id}/related/${relationship}?id=${otherId}`);
  }

  // ── Bulk operations ───────────────────────────────────────────────────────

  /**
   * Enqueues one durable bulk `update` (PROD-12). Every envelope must carry
   * `id` and `expected_row_version` — the engine's update path refuses an
   * envelope without them (`bulk.rs::validate_record_envelope`), which is why
   * the grid reads each record before calling this rather than trusting the
   * list page's rows (`query/execute` projects only the stored query's
   * columns, so `row_version` is not reliably present there). The default
   * `batch_mode` ("partial") is deliberate: it matches the per-record
   * fan-out the other selection actions already use.
   */
  bulkUpdate(entityName: string, records: BulkRecordEnvelope[]): Observable<BulkOperationResponse> {
    const body: ApiComponents['schemas']['BulkRequestBody'] = { operation: 'update', records };
    return this.sdk.post<BulkOperationResponse>(`/api/v1/${entityName}/bulk`, { body });
  }

  /** With `includeItems`, one result per item (`ok`, or a `problem` with its code). */
  bulkStatus(entityName: string, bulkOperationId: string, includeItems = false): Observable<BulkOperationStatus> {
    const url = `/api/v1/${entityName}/bulk/${bulkOperationId}`;
    return includeItems
      ? this.sdk.get<BulkOperationStatus>(url, { query: { include_items: 'true', page_size: '200' } })
      : this.sdk.get<BulkOperationStatus>(url);
  }

  /** B5-T2: what a bulk edit would change, writing nothing. */
  bulkEditPreview(entityName: string, body: BulkEditRequest): Observable<BulkEditPreview> {
    return this.sdk.post<BulkEditPreview>(`/api/v1/${entityName}/bulk-edit/preview`, { body });
  }

  /** B5-T1: runs a bulk edit; it returns the undo list to keep. */
  bulkEdit(entityName: string, body: BulkEditRequest): Observable<BulkEditSubmitted> {
    return this.sdk.post<BulkEditSubmitted>(`/api/v1/${entityName}/bulk-edit`, { body });
  }

  /** B5-T3: puts a bulk edit back; a record changed since is reported, not overwritten. */
  bulkEditUndo(entityName: string, undo: BulkEditUndoItem[], quiet = false): Observable<BulkEditSubmitted> {
    return this.sdk.post<BulkEditSubmitted>(`/api/v1/${entityName}/bulk-edit/undo`, { body: { undo, quiet } });
  }

  // ── Export (M12) ─────────────────────────────────────────────────────────

  /**
   * Enqueues a durable, permission-filtered export
   * (`attome_api::data_export`) — row and field security are always applied
   * server-side, the same as an ordinary list read (D-408). `columns` empty
   * means "every column the caller can currently read."
   */
  exportRecords(
    entityName: string,
    format:     'csv' | 'xlsx' | 'json' | 'parquet',
    columns:    readonly string[] = [],
    /** Dashboard drill-through (Phase 3.4): the drill's exact filters, so the
     * file holds the records the drawer listed. */
    filter:     ApiComponents['schemas']['ExportRequestBody']['filter'] = [],
    /** A23-T13: headers in the person's language (CSV, XLSX), and rows per
     * file part (Parquet). */
    options:    { labels?: boolean; split_rows?: number } = {},
  ): Observable<ExportEnqueueResponse> {
    const body: ApiComponents['schemas']['ExportRequestBody'] = {
      format,
      columns: [...columns],
      filter: [...(filter ?? [])],
      ...(options.labels ? { labels: true } : {}),
      ...(options.split_rows ? { split_rows: options.split_rows } : {}),
    };
    return this.sdk.post<ExportEnqueueResponse>(`/api/v1/${entityName}/export`, { body });
  }

  exportStatus(entityName: string, exportId: string): Observable<ExportStatusResponse> {
    return this.sdk.get<ExportStatusResponse>(`/api/v1/${entityName}/export/${exportId}`);
  }

  // ── Lookup search ─────────────────────────────────────────────────────────

  lookupSearch(
    entityName:   string,
    search:       string,
    displayField: string | null,
  ): Observable<ListResponse<EntityRecord>> {
    const filters: ListFilter[] = [];
    if (search.trim() && displayField) {
      filters.push({ field: displayField, op: 'contains', value: search.trim() });
    }
    return this.list(entityName, {
      filters,
      limit: 20,
      sorts: displayField ? [{ field: displayField, dir: 'asc' }] : [],
    });
  }
}

/** The names that come with the product as sentences; what was added on this deployment keeps its own wording. */
function inPlainWords(schema: EntitySchema): EntitySchema {
  return {
    ...schema,
    name: plainName(schema.name),
    plural_name: plainName(schema.plural_name),
    fields: schema.fields.map(field => (field.is_custom ? field : { ...field, display_name: plainLabel(field) })),
  };
}

/** A yes/no field is called by what it says: "Is Orderable" reads "Orderable". */
function plainLabel({ display_name, field_type }: FieldSchema): string {
  return plainName(field_type === 'bool' ? display_name.replace(/^Is (?=[A-Z])/, '') : display_name);
}
