import { TestBed } from '@angular/core/testing';
import { TRANSLOCO_CONFIG, translocoConfig } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';
import { UserPreferencesService } from '../user-preferences.service';
import { IcuTranspiler, formatIcu } from './icu.transpiler';

describe('formatIcu', () => {
  it('fills a named argument and leaves one the caller did not pass', () => {
    expect(formatIcu('Continue with {provider}', { provider: 'Google' }, 'en')).toBe('Continue with Google');
    expect(formatIcu('Continue with {provider}', {}, 'en')).toBe('Continue with {provider}');
  });

  it('picks the plural case and shows # as the count', () => {
    const text = '{count, plural, =0 {none} one {# item} other {# items}}';
    expect(formatIcu(text, { count: 0 }, 'en')).toBe('none');
    expect(formatIcu(text, { count: 1 }, 'en')).toBe('1 item');
    expect(formatIcu(text, { count: 1200 }, 'en')).toBe('1,200 items');
  });

  it('uses the six Arabic plural forms', () => {
    const text = '{n, plural, zero {z} one {o} two {t} few {f #} many {m #} other {x #}}';
    expect([0, 1, 2].map(n => formatIcu(text, { n }, 'ar'))).toEqual(['z', 'o', 't']);
    expect(formatIcu(text, { n: 5 }, 'ar')).toMatch(/^f /);
    expect(formatIcu(text, { n: 15 }, 'ar')).toMatch(/^m /);
    expect(formatIcu(text, { n: 100 }, 'ar')).toMatch(/^x /);
  });

  it('handles select, nesting and several messages in one text', () => {
    const text = '{kind, select, task {{n, plural, one {# task} other {# tasks}}} other {things}} in {rows, plural, one {# row} other {# rows}}';
    expect(formatIcu(text, { kind: 'task', n: 2, rows: 1 }, 'en')).toBe('2 tasks in 1 row');
    expect(formatIcu(text, { kind: 'x', n: 2, rows: 3 }, 'en')).toBe('things in 3 rows');
  });

  it('keeps text that is not a message, and quoted braces', () => {
    expect(formatIcu('Send {"a": 1} here', {}, 'en')).toBe('Send {"a": 1} here');
    expect(formatIcu('an open { brace', {}, 'en')).toBe('an open { brace');
    expect(formatIcu("the '{'name'}' of {x}, don't", { x: 1 }, 'en')).toBe("the {name} of 1, don't");
  });

  it('isolates a value in right-to-left text', () => {
    expect(formatIcu('تعديل {name}', { name: 'Ada' }, 'ar')).toBe('تعديل \u2068Ada\u2069');
  });
});

describe('IcuTranspiler', () => {
  function make(): IcuTranspiler {
    TestBed.configureTestingModule({
      providers: [{
        provide: TRANSLOCO_CONFIG,
        useValue: translocoConfig({ availableLangs: ['en', 'ar'], defaultLang: 'en', fallbackLang: 'en' }),
      }],
    });
    return TestBed.runInInjectionContext(() => new IcuTranspiler());
  }

  it('formats both kinds of parameter from the first call', () => {
    const transpiler = make();
    const translate = (value: string, params: Record<string, unknown>) =>
      transpiler.transpile({ key: 'k', value, params, translation: {} });
    expect(translate('Hi {{name}}', { name: 'Ada' })).toBe('Hi Ada');
    expect(translate('{count, plural, one {# item} other {# items}}', { count: 2 })).toBe('2 items');
  });

  it('writes a count in the digits its reader chose', () => {
    const transpiler = make();
    transpiler.onLangChanged('ar');
    const files = () => transpiler.transpile({ key: 'k', value: '{count, plural, few {# ملفات} other {# ملف}}', params: { count: 5 }, translation: {} });
    expect(files()).toBe('5 ملفات');
    TestBed.inject(UserPreferencesService).setDigits('arab');
    expect(files()).toBe('٥ ملفات');
  });

  // The server's Content-Security-Policy forbids both, and a message that
  // needed them blanked the whole app.
  it('never compiles code', () => {
    const original = globalThis.Function;
    const spy = vi.fn(() => { throw new EvalError('blocked by CSP'); });
    globalThis.Function = spy as unknown as FunctionConstructor;
    try {
      expect(formatIcu('{n, plural, one {#} other {# x}}', { n: 3 }, 'en')).toBe('3 x');
    } finally {
      globalThis.Function = original;
    }
    expect(spy).not.toHaveBeenCalled();
  });
});
