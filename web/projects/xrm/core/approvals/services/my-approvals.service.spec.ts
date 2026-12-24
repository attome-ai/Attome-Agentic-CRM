import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ATTOME_CONFIG } from '@attome/base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MyApprovalsService } from './my-approvals.service';

/** The SDK sends after a promise turn (Y9-T3). */
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('MyApprovalsService', () => {
  const API = 'http://localhost:7865';
  const REQ = '01900000-0000-7000-8000-0000000000a1';
  let service: MyApprovalsService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: ATTOME_CONFIG, useValue: { apiUrl: API } }],
    });
    service = TestBed.inject(MyApprovalsService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('recalls with If-Match, resubmits the payload and reads recommendations', async () => {
    service.recall(REQ, 4).subscribe();
    await tick();
    const recall = http.expectOne(`${API}/api/v1/approvals/${REQ}/recall`);
    expect(recall.request.headers.get('If-Match')).toBe('"4"');
    recall.flush({});

    service.resubmit(REQ, { amount: 10 }).subscribe();
    await tick();
    const resubmit = http.expectOne(`${API}/api/v1/approvals/${REQ}/resubmit`);
    expect(resubmit.request.body).toEqual({ payload: { amount: 10 } });
    resubmit.flush({ id: 'new' });

    service.recommendations(REQ).subscribe();
    await tick();
    const recs = http.expectOne(`${API}/api/v1/approvals/${REQ}/recommendations`);
    expect(recs.request.method).toBe('GET');
    recs.flush({ items: [], total: 0, page: 1, page_size: 100 });
  });
});
