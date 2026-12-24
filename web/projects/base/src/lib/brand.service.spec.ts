import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BrandService } from './brand.service';
import { ATTOME_CONFIG } from './config';
import { ProductName } from './product-name';
import { SdkService } from './sdk.service';
import { ThemeService } from './theme.service';

describe('BrandService (B13-T8)', () => {
  function create(get: ReturnType<typeof vi.fn>) {
    const setBrand = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: SdkService, useValue: { get } },
        { provide: ThemeService, useValue: { setBrand } },
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://api.test' } },
      ],
    });
    return { brand: TestBed.inject(BrandService), setBrand };
  }

  it('calls the public route before sign-in and applies its colours', () => {
    const get = vi.fn().mockReturnValue(of({ variables: { '--color-primary': '#123456' }, hide_vendor_name: false }));
    const { brand, setBrand } = create(get);
    brand.loadPublic();
    expect(get).toHaveBeenCalledWith('/api/v1/branding/public');
    expect(setBrand).toHaveBeenCalledWith({ '--color-primary': '#123456' });
  });

  it('points the favicon at the published one', () => {
    const get = vi.fn().mockReturnValue(of({
      variables: {}, hide_vendor_name: false, favicon_url: '/api/v1/branding/asset?kind=favicon&v=abc', app_name: 'Acme CRM',
    }));
    const { brand } = create(get);
    brand.loadPublic();
    const link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(link?.href).toBe('http://api.test/api/v1/branding/asset?kind=favicon&v=abc');
    expect(brand.current()?.favicon_url).toContain('kind=favicon');
    expect(document.title).toBe('Acme CRM');
  });

  it('puts the company\'s name in place of ours only when it hides ours', () => {
    const get = vi.fn().mockReturnValue(of({ variables: {}, hide_vendor_name: true, app_name: 'Najd Desk' }));
    const { brand } = create(get);
    brand.loadPublic();
    expect([brand.name(), TestBed.inject(ProductName).in('Attome is locked.')]).toEqual(['Najd Desk', 'Najd Desk is locked.']);
    get.mockReturnValue(of({ variables: {}, hide_vendor_name: false, app_name: 'Najd Desk' }));
    brand.loadPublic();
    expect([brand.name(), TestBed.inject(ProductName).in('Attome is locked.')]).toEqual(['Najd Desk', 'Attome is locked.']);
  });

  it('asks for the caller\'s brand with the app, and ignores a failure', () => {
    const get = vi.fn().mockReturnValue(throwError(() => new Error('offline')));
    const { brand, setBrand } = create(get);
    brand.loadMine('sales hub');
    expect(get).toHaveBeenCalledWith('/api/v1/branding/me', { query: { app: 'sales hub' } });
    expect(setBrand).not.toHaveBeenCalled();
  });
});
