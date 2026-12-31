import { HttpClient, HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import type { EntitySchema } from '@attome/xrm';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { columnsKey, offlineDataInterceptor, offlineRoute, schemaKey, viewsKey } from './offline-data.interceptor';
import { OFFLINE_STORE, OfflineQueueService } from './offline-queue.service';
import { MemoryBackend, OfflineStore } from './offline-store';
import { PROFILE_KEY } from './state-machine';

/** Visits must have a reason when the outcome is `lost`. */
const SCHEMA: EntitySchema = {
  id: 'e1', name: 'Visit', plural_name: 'Visits', relationships: [],
  fields: [
    { id: 'f1', entity_id: 'e1', name: 'outcome', display_name: 'Outcome', field_type: 'text', options: null, sort_order: 0, is_required: false },
    { id: 'f2', entity_id: 'e1', name: 'reason', display_name: 'Reason', field_type: 'text', options: null, sort_order: 1, is_required: false },
  ],
  business_rules: [{
    name: 'reason_when_lost', display_name: 'A lost visit needs a reason',
    condition: { all: [{ field: 'outcome', op: 'eq', value: 'lost' }, { field: 'reason', op: 'is_empty' }] } as never,
    policies: [{ type: 'error', field: 'reason', message: 'Say why it was lost' }],
  }],
};

/** A list answer, as far as these tests read it. */
interface Listed {
  data: { columns: { name: string }[]; records: unknown[] };
}

describe('offline data path (B18-T8)', () => {
  let http: HttpClient;
  let store: OfflineStore;
  let online = true;

  beforeEach(async () => {
    online = true;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([offlineDataInterceptor])),
        provideHttpClientTesting(),
        { provide: OFFLINE_STORE, useFactory: () => new OfflineStore(new MemoryBackend()) },
        { provide: LangService, useValue: { translate: (k: string) => k } },
      ],
    });
    http = TestBed.inject(HttpClient);
    store = TestBed.inject(OFFLINE_STORE);
    await store.put('meta', PROFILE_KEY, {
      bundle_version: '1', max_days_offline: 7,
      entities: [{ entity: 'visit', state_model: null, autonumber_fields: ['visit_no'] }],
    });
    await store.put('meta', schemaKey('visit'), SCHEMA);
    await store.putRecord('visit', 'v1', { id: 'v1', row_version: 3, outcome: 'won', reason: null });
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('reads the routes it serves', () => {
    expect(offlineRoute('GET', '/api/v1/visit/v1', null)).toEqual({ kind: 'get', entity: 'visit', id: 'v1' });
    expect(offlineRoute('POST', '/api/v1/query/execute', { entity: 'visit' })).toEqual({ kind: 'list', entity: 'visit' });
    expect(offlineRoute('POST', '/api/v1/auth/login', {})).toBeNull();
    expect(offlineRoute('GET', '/health', null)).toBeNull();
  });

  it('offline, a route the device does not hold fails as the network did', async () => {
    online = false;
    const failed = await firstValueFrom(http.get('/api/v1/admin/entities')).catch((e: HttpErrorResponse) => e);
    expect((failed as HttpErrorResponse).status).toBe(0);
  });

  it('offline get served from store', async () => {
    online = false;
    const record = await firstValueFrom(http.get<{ id: string; data: Record<string, unknown>; row_version: number }>('/api/v1/visit/v1'));
    expect(record.id).toBe('v1');
    expect(record.row_version).toBe(3);
    expect(record.data['outcome']).toBe('won');
    const list = await firstValueFrom(http.post<{ data: { records: unknown[]; total: number } }>(
      '/api/v1/query/execute', { entity: 'visit', page: 1, page_size: 50, filters: [{ field: 'outcome', op: 'eq', value: 'won' }] }));
    expect(list.data.total).toBe(1);
    const missing = await firstValueFrom(http.get('/api/v1/visit/nope')).catch((e: HttpErrorResponse) => e);
    expect((missing as HttpErrorResponse).status).toBe(404);
    expect((missing as HttpErrorResponse).error.error).toBe('not_on_device');
    // The pages look for an answer's words under its code.
    expect((missing as HttpErrorResponse).error.message).toBe('errors.not_on_device');
  });

  it('offline create runs rules', async () => {
    online = false;
    const refused = await firstValueFrom(http.post('/api/v1/visit', { outcome: 'lost' })).catch((e: HttpErrorResponse) => e);
    expect((refused as HttpErrorResponse).status).toBe(422);
    expect((refused as HttpErrorResponse).error.error).toBe('validation_error');
    expect((refused as HttpErrorResponse).error.details).toEqual([{ field: 'reason', code: 'rule_violation', message: 'Say why it was lost' }]);
    expect(await TestBed.inject(OfflineQueueService).size()).toBe(0);

    const made = await firstValueFrom(http.post<{ id: string }>('/api/v1/visit', { outcome: 'lost', reason: 'price' }));
    const queued = await TestBed.inject(OfflineQueueService).pending();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ kind: 'create', entity: 'visit', id: made.id, changed: { outcome: 'lost', reason: 'price' } });
  });

  it('offline scan enqueues instead of posting', async () => {
    online = false;
    expect(offlineRoute('POST', '/api/v1/visit/bulk', { operation: 'create', records: [] }))
      .toEqual({ kind: 'bulk_create', entity: 'visit' });
    expect(offlineRoute('POST', '/api/v1/visit/bulk', { operation: 'delete', records: [] })).toBeNull();
    // B16-T14: continuous scanning writes a bulk create; offline, each scan is queued.
    const answer = await firstValueFrom(http.post<{ status: string; total: number }>('/api/v1/visit/bulk', {
      operation: 'create',
      records: [{ data: { outcome: 'won', reason: 'SKU-1' } }, { data: { outcome: 'won', reason: 'SKU-2' } }],
    }));
    expect(answer).toMatchObject({ status: 'queued_offline', total: 2 });
    const queued = await TestBed.inject(OfflineQueueService).pending();
    expect(queued.map(op => [op.kind, op.changed?.['reason']])).toEqual([['create', 'SKU-1'], ['create', 'SKU-2']]);
    // A scan that fails a rule refuses the batch before anything is queued.
    const refused = await firstValueFrom(http.post('/api/v1/visit/bulk', {
      operation: 'create', records: [{ data: { outcome: 'won' } }, { data: { outcome: 'lost' } }],
    })).catch((e: HttpErrorResponse) => e);
    expect((refused as HttpErrorResponse).status).toBe(422);
    expect(await TestBed.inject(OfflineQueueService).size()).toBe(2);
  });

  it('pending number label', async () => {
    online = false;
    const made = await firstValueFrom(http.post<{ id: string; data: Record<string, unknown> }>('/api/v1/visit', { outcome: 'won' }));
    expect(made.data['visit_no']).toBe('offline.pendingNumber');
    // The queued create carries only what the person entered.
    const [op] = await TestBed.inject(OfflineQueueService).pending();
    expect(op.changed).toEqual({ outcome: 'won' });
  });

  it('online it passes through and keeps the schema', async () => {
    const answer = firstValueFrom(http.get('/api/v1/schema/visit'));
    TestBed.inject(HttpTestingController).expectOne('/api/v1/schema/visit').flush({ ...SCHEMA, name: 'Visit v2' });
    await answer;
    // The store encrypts on write (WebCrypto), so the copy lands a little later.
    let kept: EntitySchema | null = null;
    for (let i = 0; i < 50 && kept?.name !== 'Visit v2'; i++) {
      await new Promise(r => setTimeout(r, 10));
      kept = await store.get<EntitySchema>('meta', schemaKey('visit'));
    }
    expect(kept?.name).toBe('Visit v2');
  });

  it('keeps the views of a list online and answers them offline, so the list still loads (B18-T14)', async () => {
    expect(offlineRoute('GET', '/api/v1/views?entity=visit', null)).toEqual({ kind: 'views', entity: 'visit' });
    expect(offlineRoute('GET', '/api/v1/views', null)).toBeNull();
    const views = [{ id: 'v-all', name: 'All visits', is_default: true }];
    const answer = firstValueFrom(http.get('/api/v1/views?entity=visit'));
    TestBed.inject(HttpTestingController).expectOne('/api/v1/views?entity=visit').flush(views);
    await answer;
    let kept: unknown = null;
    for (let i = 0; i < 50 && !kept; i++) {
      await new Promise(r => setTimeout(r, 10));
      kept = await store.get('meta', viewsKey('visit'));
    }
    expect(kept).toEqual(views);

    online = false;
    expect(await firstValueFrom(http.get('/api/v1/views?entity=visit'))).toEqual(views);
    await expect(firstValueFrom(http.get('/api/v1/views?entity=other'))).rejects.toMatchObject({ status: 404 });
  });

  it('a list offline has the columns it had online, else its schema fields (B18-T14)', async () => {
    // Never listed online: the schema's fields, so a phone card has a title.
    online = false;
    const fromSchema = await firstValueFrom(http.post<Listed>('/api/v1/query/execute', { entity: 'visit', view_id: 'v-all' }));
    expect(fromSchema.data.columns.map(c => c.name)).toEqual(SCHEMA.fields.map(f => f.name));

    // Listed online: that view's columns are kept and used.
    online = true;
    const columns = [{ name: 'outcome', display_name: 'Outcome', data_type: 'text', is_clickable: true, is_searchable: true, is_sortable: true, is_visible: true, route_template: '' }];
    const answer = firstValueFrom(http.post('/api/v1/query/execute', { entity: 'visit', view_id: 'v-all' }));
    TestBed.inject(HttpTestingController).expectOne('/api/v1/query/execute').flush({ data: { columns, records: [] }, metadata: {} });
    await answer;
    let kept: unknown = null;
    for (let i = 0; i < 50 && !kept; i++) {
      await new Promise(r => setTimeout(r, 10));
      kept = await store.get('meta', columnsKey('visit', 'v-all'));
    }
    expect(kept).toEqual(columns);
    online = false;
    const listed = await firstValueFrom(http.post<Listed>('/api/v1/query/execute', { entity: 'visit', view_id: 'v-all' }));
    expect(listed.data.columns).toEqual(columns);
    expect(listed.data.records).toHaveLength(1);
  });
});
