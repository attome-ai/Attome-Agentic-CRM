import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ATTOME_CONFIG, LangService } from '@attome/base';
import type { EntitySchema } from '@attome/xrm';
import { EntityMetadataChangeService } from '@attome/xrm/core/admin/data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityService } from './entity.service';

/** The SDK sends, and answers, a promise turn later (Y9-T3). */
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/**
 * PERF-3 (PLATFORM-REVIEW-2026-08-24 section 4) — `getSchema` is called
 * unconditionally by `EngineFormBase.ngOnInit`, so it runs on every navigation
 * into any of the ~30 entity screens. These specs pin the cache's contract:
 * one request per entity, dropped on a metadata mutation, dropped on TTL
 * expiry, and never caching a failure.
 *
 * `httpMock.verify()` in `afterEach` is what makes the "served from cache"
 * assertions real — an unexpected second request fails the spec rather than
 * passing silently.
 */
describe('EntityService schema cache', () => {
  let service: EntityService;
  let httpMock: HttpTestingController;
  let metadataChanged: EntityMetadataChangeService;

  const API = 'http://localhost:7865';
  // M05/D-426: `getSchema` always threads the active locale as `?locale=`.
  const url = (name: string) => `${API}/api/v1/schema/${name}?locale=en-US`;

  const schema = (name: string): EntitySchema => ({ id: name, name, plural_name: name, fields: [], relationships: [] });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: API } },
        { provide: LangService, useValue: { intlLocale: () => 'en-US' } },
      ],
    });
    service = TestBed.inject(EntityService);
    httpMock = TestBed.inject(HttpTestingController);
    metadataChanged = TestBed.inject(EntityMetadataChangeService);
  });

  afterEach(() => {
    vi.useRealTimers();
    httpMock.verify();
  });

  /** Subscribes, flushes the one expected request, and returns what arrived. */
  const fetchAndFlush = async (name: string) => {
    const seen: unknown[] = [];
    service.getSchema(name).subscribe(s => seen.push(s));
    await tick();
    httpMock.expectOne(url(name)).flush(schema(name));
    await tick();
    return seen;
  };

  it('issues one request per entity and replays it to later subscribers', async () => {
    const first = await fetchAndFlush('account');

    const second: unknown[] = [];
    service.getSchema('account').subscribe(s => second.push(s));
    await tick();

    // No expectOne here on purpose: afterEach's verify() fails if a second
    // request was issued.
    expect(second).toEqual(first);
    expect(second[0]).toEqual(schema('account'));
  });

  // regression: the names of linked records came with a list and were thrown away, so a page asked for each of them again or showed none.
  it('keeps the names of linked records that a list brings', async () => {
    const seen: unknown[] = [];
    service.list('deal', { filters: [{ field: 'stage', op: 'in', value: ['open', 'won'] }], limit: 20 }).subscribe(page => seen.push(...page.data));
    await tick();
    const request = httpMock.expectOne(`${API}/api/v1/query/execute`);
    expect(request.request.body).toMatchObject({ entity: 'deal', page_size: 20, filters: [{ field: 'stage', op: 'in', value: ['open', 'won'] }] });
    request.flush({ metadata: {}, data: { records: [{ id: 'd1', name: 'Fit-out', account_ref: 'a1', row_version: 4, __lookups: { account_ref: { exists: true, is_active: true, name: 'Rawabi' } } }], total: 1 } });
    await tick();
    expect(seen).toMatchObject([{ id: 'd1', row_version: 4, lookups: { account_ref: { name: 'Rawabi' } } }]);
  });

  it('sends the steps of one save together, all or none', async () => {
    const seen: unknown[] = [];
    const steps = [
      { ref: 'why', method: 'create' as const, entity: 'forecast_adjustment', body: { reason: 'Signed' } },
      { ref: 'cell', method: 'update' as const, entity: 'forecast_cell', id: 'c1', if_match: 3, body: { adjusted_amount: 5 } },
    ];
    service.saveTogether(steps).subscribe(answer => seen.push(answer));
    await tick();
    const request = httpMock.expectOne(`${API}/api/v1/composite`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ all_or_none: true, operations: steps });
    request.flush({ results: [{ ref: 'why', status: 201 }, { ref: 'cell', status: 200 }] });
    await tick();
    expect(seen).toEqual([{ results: [{ ref: 'why', status: 201 }, { ref: 'cell', status: 200 }] }]);
  });

  it('sends steps that stand on their own under a key, so that a second try stores nothing twice', async () => {
    const steps = [{ ref: 'l0', method: 'create' as const, entity: 'order_line', body: { sku: 'A' } }];
    service.saveEach(steps, 'k-1').subscribe();
    await tick();
    const request = httpMock.expectOne(`${API}/api/v1/composite`);
    expect(request.request.body).toEqual({ all_or_none: false, operations: steps });
    expect(request.request.headers.get('x-idempotency-key')).toBe('k-1');
    request.flush({ results: [{ ref: 'l0', status: 201 }] });
    await tick();
  });

  it('writes the names that come with the product as sentences, and leaves the wording of this deployment', async () => {
    const field = (name: string, display_name: string, more = {}) => ({ id: name, name, display_name, field_type: 'text', ...more });
    const seen: EntitySchema[] = [];
    service.getSchema('price_list').subscribe(s => seen.push(s));
    await tick();
    httpMock.expectOne(url('price_list')).flush({
      ...schema('price_list'), name: 'Price List', plural_name: 'Price Lists',
      fields: [field('valid_from', 'Valid From'), field('is_active_list', 'Is Active List', { field_type: 'bool' }), field('x', 'Branch Riyadh North', { is_custom: true })],
    });
    await tick();
    expect([seen[0].name, seen[0].plural_name]).toEqual(['Price list', 'Price lists']);
    expect(seen[0].fields.map(f => f.display_name)).toEqual(['Valid from', 'Active list', 'Branch Riyadh North']);
  });

  it('caches each entity separately', async () => {
    await fetchAndFlush('account');
    await fetchAndFlush('contact');

    const cached: unknown[] = [];
    service.getSchema('account').subscribe(s => cached.push(s));
    await tick();
    expect(cached[0]).toEqual(schema('account'));
  });

  it('refetches after an admin changes entity metadata', async () => {
    await fetchAndFlush('account');

    metadataChanged.notify();

    // The entry is gone, so this must hit the backend again.
    await fetchAndFlush('account');
  });

  it('refetches an entity explicitly invalidated, and keeps the others', async () => {
    await fetchAndFlush('account');
    await fetchAndFlush('contact');

    service.invalidateSchema('account');

    await fetchAndFlush('account');

    const stillCached: unknown[] = [];
    service.getSchema('contact').subscribe(s => stillCached.push(s));
    await tick();
    expect(stillCached[0]).toEqual(schema('contact'));
  });

  it('refetches once the TTL has elapsed', async () => {
    // Only the clock is fake: the TTL reads Date.now(), and the SDK's promise
    // turns still need real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    await fetchAndFlush('account');

    vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1);

    await fetchAndFlush('account');
  });

  it('does not cache a failed request', async () => {
    let failed = false;
    service.getSchema('account').subscribe({ error: () => (failed = true) });
    await tick();
    httpMock.expectOne(url('account')).flush('nope', { status: 500, statusText: 'Server Error' });
    await tick();
    expect(failed).toBe(true);

    // A cached error would be replayed here instead of a fresh request.
    await fetchAndFlush('account');
  });
});

describe('EntityService recycle bin (A18)', () => {
  const API = 'http://localhost:7865';

  function setUp() {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: API } },
        { provide: LangService, useValue: { intlLocale: () => 'en-US' } },
      ],
    });
    return { service: TestBed.inject(EntityService), httpMock: TestBed.inject(HttpTestingController) };
  }

  it('sends the operation id and reason with a delete, and undoes the operation', async () => {
    const { service, httpMock } = setUp();
    service.delete('account', 'a1', { operationId: 'op-1', reason: ' duplicate ' }).subscribe();
    await tick();
    const del = httpMock.expectOne(r => r.url === `${API}/api/v1/account/a1` && r.params.get('reason') === 'duplicate');
    expect(del.request.method).toBe('DELETE');
    expect(del.request.headers.get('Attome-Operation-Id')).toBe('op-1');
    del.flush(null);
    await tick();

    service.restoreOperation('op-1').subscribe();
    await tick();
    const undo = httpMock.expectOne(`${API}/api/v1/bin/operations/op-1/restore`);
    expect(undo.request.method).toBe('POST');
    undo.flush({ restored: 1, failed: [] });
    await tick();
    httpMock.verify();
  });

  it('sends a plain delete without them', async () => {
    const { service, httpMock } = setUp();
    service.delete('account', 'a2').subscribe();
    await tick();
    const del = httpMock.expectOne(`${API}/api/v1/account/a2`);
    expect(del.request.headers.has('Attome-Operation-Id')).toBe(false);
    del.flush(null);
    await tick();
    httpMock.verify();
  });
});
