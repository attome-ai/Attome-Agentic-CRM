import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signal } from '@angular/core';
import { AuthService } from './auth.service';
import { CurrencyService, amountStep, formatAmount, sanitiseCurrencies, usualDecimals } from './currency.service';
import { ATTOME_CONFIG } from './config';

/** A19-T5: currencies come from the server; amounts are never converted here. */
describe('CurrencyService', () => {
  let httpMock: HttpTestingController;
  const isLoggedIn = signal(true);

  function service(): CurrencyService {
    const created = TestBed.inject(CurrencyService);
    TestBed.tick();
    return created;
  }

  beforeEach(() => {
    isLoggedIn.set(true);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
        { provide: AuthService, useValue: { isLoggedIn } },
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpMock.verify());

  it('loads the currencies and the base currency from the server', () => {
    const currencies = service();
    httpMock.expectOne('http://localhost:7865/api/v1/currencies').flush({
      items: [
        { code: 'KWD', decimals: 3, symbol: 'د.ك', name: 'Kuwaiti Dinar', is_base: false },
        { code: 'SAR', decimals: 2, symbol: '﷼', name: 'Saudi Riyal', is_base: true },
      ],
      total: 2, page: 1, page_size: 2,
    });
    expect(currencies.baseCurrency()).toBe('SAR');
    expect(currencies.decimals('KWD')).toBe(3);
    expect(currencies.info('kwd').symbol).toBe('د.ك');
    expect(currencies.info('XYZ')).toEqual({ code: 'XYZ', decimals: 2, symbol: 'XYZ', name: 'XYZ' });
    expect(currencies.info(null).code).toBe('SAR');
  });

  it('keeps the built-in list when the server cannot be read', () => {
    const currencies = service();
    httpMock.expectOne('http://localhost:7865/api/v1/currencies')
      .flush('no', { status: 500, statusText: 'Server Error' });
    expect(currencies.decimals('BHD')).toBe(3);
    expect(currencies.baseCurrency()).toBe('USD');
  });

  // regression: a visitor of a payment link was sent to the sign-in page.
  it('asks nothing while nobody is signed in, and once afterwards', () => {
    isLoggedIn.set(false);
    const currencies = service();
    httpMock.expectNone('http://localhost:7865/api/v1/currencies');
    expect(currencies.decimals('OMR')).toBe(3);
    isLoggedIn.set(true);
    TestBed.tick();
    httpMock.expectOne('http://localhost:7865/api/v1/currencies').flush({ items: [] });
  });

  it('knows the usual decimals of a currency it was not told about', () => {
    expect(['KWD', 'OMR', 'JOD', 'IQD', 'TND', 'JPY', 'SAR'].map(usualDecimals)).toEqual([3, 3, 3, 3, 3, 0, 2]);
    expect(usualDecimals('?')).toBe(2);
  });

  it('shows an amount with its currency decimals', () => {
    expect(formatAmount(1250.5, 3)).toContain('250.500');
    expect(formatAmount(1250, 0)).not.toContain('.');
    expect(amountStep(3)).toBe('0.001');
    expect(amountStep(0)).toBe('1');
  });

  it('drops malformed currency rows', () => {
    expect(sanitiseCurrencies('x')).toBeNull();
    expect(sanitiseCurrencies([{ code: 'US', decimals: 2 }, { code: 'EUR', decimals: 9 }])).toBeNull();
    expect(sanitiseCurrencies([{ code: 'eur', decimals: 2 }])).toEqual([
      { code: 'EUR', decimals: 2, symbol: 'EUR', name: 'EUR', is_base: false },
    ]);
  });
});
