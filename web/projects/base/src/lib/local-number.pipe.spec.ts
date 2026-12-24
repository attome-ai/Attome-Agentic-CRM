import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalNumberPipe } from './local-number.pipe';
import { LangService } from './lang.service';
import { ATTOME_CONFIG } from './config';
import { provideAttomeI18n } from './provide';
import { UserPreferencesService } from './user-preferences.service';

describe('LocalNumberPipe', () => {
  afterEach(() => localStorage.clear());

  function setUp() {
    TestBed.configureTestingModule({
      providers: [
        { provide: ATTOME_CONFIG, useValue: { apiUrl: 'http://localhost:7865' } },
        provideAttomeI18n(),
      ],
    });
    const lang = TestBed.inject(LangService);
    const pipe = TestBed.runInInjectionContext(() => new LocalNumberPipe());
    return { pipe, lang };
  }

  it('groups thousands while the language is en', () => {
    const { pipe } = setUp();
    expect(pipe.transform(1234)).toBe('1,234');
  });

  it('keeps Western digits in Arabic until the person chooses Arabic ones', async () => {
    const { pipe, lang } = setUp();
    await lang.set('ar');
    expect(pipe.transform(1234)).toBe('1,234');
    TestBed.inject(UserPreferencesService).setDigits('arab');
    expect(pipe.transform(1234)).toBe('١٬٢٣٤');
  });

  it('forwards Intl.NumberFormatOptions', () => {
    const { pipe } = setUp();
    expect(pipe.transform(0.5, { style: 'percent' })).toBe('50%');
  });
});
