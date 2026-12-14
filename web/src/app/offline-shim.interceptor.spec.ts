import { HttpClient, HttpResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KEEP_SCHEMA_DELAY_MS, offlineModule, offlineShimInterceptor } from './offline-shim.interceptor';

const keepSchema = vi.fn();
/** The answers kept: `keepSchema` also sees each request's Sent event, as it always has. */
const kept = () => keepSchema.mock.calls.filter(([, event]) => event instanceof HttpResponse).length;
vi.spyOn(offlineModule, 'load').mockResolvedValue(
  { keepSchema, answerOffline: vi.fn() } as unknown as Awaited<ReturnType<typeof offlineModule.load>>,
);

describe('offlineShimInterceptor (AA14-T6)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps schema answers only once the delay has passed, then at once', async () => {
    vi.useFakeTimers();
    // The delay alone decides when; an idle callback would only add to it.
    vi.stubGlobal('requestIdleCallback', undefined);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptors([offlineShimInterceptor])), provideHttpClientTesting()],
    });
    const http = TestBed.inject(HttpClient);
    const backend = TestBed.inject(HttpTestingController);

    http.get('/api/v1/schema/account').subscribe();
    http.get('/api/v1/schema/contact').subscribe();
    backend.expectOne('/api/v1/schema/account').flush({});
    backend.expectOne('/api/v1/schema/contact').flush({});
    await vi.advanceTimersByTimeAsync(KEEP_SCHEMA_DELAY_MS - 1);
    expect(keepSchema).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(kept()).toBe(2));

    http.get('/api/v1/schema/lead').subscribe();
    backend.expectOne('/api/v1/schema/lead').flush({});
    expect(kept()).toBe(3);
  });

  it('passes a record request through untouched', () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptors([offlineShimInterceptor])), provideHttpClientTesting()],
    });
    let body: unknown;
    TestBed.inject(HttpClient).get('/api/v1/account/1').subscribe(b => (body = b));
    TestBed.inject(HttpTestingController).expectOne('/api/v1/account/1').flush({ id: '1' });
    expect(body).toEqual({ id: '1' });
  });
});
