import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { NewRecordComponent, OfferedTemplate, RecordTypeOption, missingAnswers } from './new-record.component';

const type = (code: string, is_default = false): RecordTypeOption => ({ code, label_en: `Type ${code}`, label_ar: null, form: null, is_default });
const TEMPLATE: OfferedTemplate = {
  id: 't1', label_en: 'Renewal', label_ar: null, children: 2,
  prompts: [{ field: 'name', label_en: 'Name', label_ar: null, required: true }, { field: 'note', label_en: 'Note', label_ar: null, required: false }],
};

describe('NewRecordComponent', () => {
  function create(types: RecordTypeOption[], templates: OfferedTemplate[], post = vi.fn((..._args: unknown[]) => of({ entity: 'deal', id: 'd9' }) as unknown)) {
    TestBed.configureTestingModule({
      imports: [NewRecordComponent],
      providers: pageProviders({ post, get: (path: string) => of({ items: path.endsWith('/record-types') ? types : templates }) }),
    });
    const fixture = TestBed.createComponent(NewRecordComponent);
    fixture.componentRef.setInput('entity', 'deal');
    fixture.componentRef.setInput('label', 'New deal');
    fixture.componentRef.setInput('main', true);
    const made: (string | null)[] = [];
    fixture.componentInstance.create.subscribe(code => made.push(code));
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const click = (selector: string) => { el.querySelector<HTMLElement>(selector)?.click(); fixture.detectChanges(); };
    return { fixture, el, made, post, click };
  }

  it('is one plain button where there is nothing to choose', () => {
    const { el, made, click } = create([], []);
    expect(el.querySelectorAll('button').length).toBe(1);
    click('[data-testid="new-record"]');
    expect(made).toEqual([null]);
  });

  it('adds the usual kind at once and lists the others beside it (A27-T4)', () => {
    const { el, made, click } = create([type('partner'), type('customer', true)], []);
    click('[data-testid="new-record"]');
    expect([...el.querySelectorAll('[data-record-type]')].map(item => item.getAttribute('data-record-type'))).toEqual(['partner']);
    click('[data-record-type="partner"]');
    expect(made).toEqual(['customer', 'partner']);
  });

  it('asks what a template needs, makes the record and opens it (B8-T3)', () => {
    const { fixture, el, post, click } = create([], [TEMPLATE]);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    click('[data-template="t1"]');
    const submit = () => { el.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true })); fixture.detectChanges(); };
    submit();
    expect(post).not.toHaveBeenCalled();
    expect(el.querySelector('.field-error')?.textContent).toContain('xrmForm.fieldError.required');
    const name = el.querySelector<HTMLInputElement>('[data-prompt="name"]')!;
    name.value = ' Acme ';
    name.dispatchEvent(new Event('input'));
    submit();
    expect(post).toHaveBeenCalledWith('/api/v1/record-templates/t1/create', { answers: { name: 'Acme' } });
    expect(navigate).toHaveBeenCalledWith(['/xrm', 'entity', 'deal', 'form'], { queryParams: { id: 'd9' } });
  });

  it('keeps the questions open when the record could not be made', () => {
    const { el } = create([], [{ ...TEMPLATE, prompts: [], children: 0 }], vi.fn(() => throwError(() => ({ kind: 'forbidden' }))));
    (el.querySelector('[data-template="t1"]') as HTMLElement).click();
    TestBed.tick();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('words for the error');
  });

  it('counts a blank answer as none', () => {
    expect(missingAnswers(TEMPLATE, { name: '  ' })).toEqual(['name']);
    expect(missingAnswers(TEMPLATE, { name: 'x' })).toEqual([]);
  });
});
