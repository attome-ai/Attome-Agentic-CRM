import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { TranslatePipe } from './translate.pipe';
import { LangService } from './lang.service';
import { ATTOME_CONFIG } from './config';
import { provideAttomeI18n } from './provide';

describe('TranslatePipe', () => {
  afterEach(() => localStorage.clear());

  function setUp() {
    TestBed.configureTestingModule({
      providers: [
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
        provideAttomeI18n(),
      ],
    });
    const lang = TestBed.inject(LangService);
    const pipe = TestBed.runInInjectionContext(() => new TranslatePipe());
    return { pipe, lang };
  }

  it('resolves the English string for a catalog key while the language is en', () => {
    const { pipe } = setUp();
    expect(pipe.transform('auth.back')).toBe('Back');
  });

  it('resolves the Arabic string once the language is switched to ar', async () => {
    const { pipe, lang } = setUp();
    await lang.set('ar');
    expect(pipe.transform('auth.back')).toBe('رجوع');
  });

  it('passes ICU params through to the catalog', () => {
    const { pipe } = setUp();
    expect(pipe.transform('resetPassword.minLength', { count: 1 })).toBe('Minimum 1 character');
    expect(pipe.transform('resetPassword.minLength', { count: 8 })).toBe('Minimum 8 characters');
  });

  it('applies the active language to ICU output', async () => {
    const { pipe, lang } = setUp();
    await lang.set('ar');
    expect(pipe.transform('resetPassword.minLength', { count: 8 })).toContain('8');
  });
});
