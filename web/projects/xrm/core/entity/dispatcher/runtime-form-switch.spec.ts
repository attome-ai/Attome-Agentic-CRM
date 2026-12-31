import { TestBed } from '@angular/core/testing';
import { SdkService } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { RuntimeFormAnswers } from '@attome/xrm/core/entity/data';
import { RuntimeFormSwitch } from './runtime-form-switch';

function make(get: ReturnType<typeof vi.fn>): RuntimeFormSwitch {
  TestBed.configureTestingModule({ providers: [{ provide: SdkService, useValue: { get } }] });
  return TestBed.inject(RuntimeFormSwitch);
}

describe('RuntimeFormSwitch (A12-T5)', () => {
  it('answers the form an entity is switched to, asking once', () => {
    const get = vi.fn().mockReturnValue(of({ form_id: 'f1', source: 'setting' }));
    const forms = make(get);
    expect(forms.formFor('deal')).toBeUndefined();
    expect(forms.formFor('deal')).toEqual({ formId: 'f1', source: 'setting' });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads an entity own published form as one a hand-written form overrides', () => {
    const forms = make(vi.fn().mockReturnValue(of({ form_id: 'f3', source: 'published' })));
    forms.formFor('asset');
    expect(forms.formFor('asset')).toEqual({ formId: 'f3', source: 'published' });
  });

  it('answers no form when the entity has none', () => {
    const forms = make(vi.fn().mockReturnValue(throwError(() => ({ status: 404 }))));
    forms.formFor('lead');
    expect(forms.formFor('lead')).toBeNull();
  });

  it('treats an answer without a form id as no form', () => {
    const forms = make(vi.fn().mockReturnValue(of({ items: [] })));
    forms.formFor('account');
    expect(forms.formFor('account')).toBeNull();
  });
});

describe('RuntimeFormAnswers (AA14-T6)', () => {
  it('asks early once, and formFor then reuses that question', () => {
    const get = vi.fn().mockReturnValue(of({ form_id: 'f2', source: 'published' }));
    TestBed.configureTestingModule({ providers: [{ provide: SdkService, useValue: { get } }] });
    const answers = TestBed.inject(RuntimeFormAnswers);
    answers.ask('deal');
    answers.ask('deal');
    expect(answers.formFor('deal')).toEqual({ formId: 'f2', source: 'published' });
    expect(TestBed.inject(RuntimeFormSwitch).formFor('deal')).toEqual({ formId: 'f2', source: 'published' });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('asks again when a form is not there any more, but once for each form', () => {
    const get = vi.fn().mockReturnValue(of({ form_id: 'f2', source: 'published' }));
    TestBed.configureTestingModule({ providers: [{ provide: SdkService, useValue: { get } }] });
    const answers = TestBed.inject(RuntimeFormAnswers);
    answers.ask('deal');
    get.mockReturnValue(of({ form_id: 'f3', source: 'published' }));
    expect(answers.gone('deal', 'f2')).toBe(true);
    answers.formFor('deal');
    expect(answers.formFor('deal')).toEqual({ formId: 'f3', source: 'published' });
    expect(answers.gone('deal', 'f2')).toBe(false);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
