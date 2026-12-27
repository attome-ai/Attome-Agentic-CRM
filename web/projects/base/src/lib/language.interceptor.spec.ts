import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ATTOME_CONFIG } from './config';
import { LangService } from './lang.service';
import { languageInterceptor } from './language.interceptor';
import { provideAttomeI18n } from './provide';

describe('languageInterceptor', () => {
  const API = 'http://api.test';
  let http: HttpClient;
  let sent: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([languageInterceptor])), provideHttpClientTesting(), provideAttomeI18n(),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: API } },
      ],
    });
    http = TestBed.inject(HttpClient);
    sent = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { sent.verify(); localStorage.clear(); });

  /** The language one request to `url` names. */
  function named(url: string, headers: Record<string, string> = {}): string | null {
    http.get(url, { headers }).subscribe();
    const request = sent.expectOne(url);
    request.flush({});
    return request.request.headers.get('Accept-Language');
  }

  it('names the language the reader chose, also after another choice', async () => {
    expect(named(`${API}/api/v1/quote`)).toBe('en');
    await TestBed.inject(LangService).set('ar');
    expect(named(`${API}/api/v1/quote`)).toBe('ar');
  });

  it('leaves a request to somewhere else, or one that names a language, as it is', () => {
    expect(named('http://files.test/upload')).toBeNull();
    expect(named(`${API}/api/v1/quote`, { 'Accept-Language': 'ar' })).toBe('ar');
  });
});
