import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { CurrencyService } from '@attome/base';
import { NativeService } from '@attome/base/native';
import { type ScanResult, ScanService } from '@attome/base/scan';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { NEVER, Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../../testing/page-providers';
import { XRM_FIELD_POLICY, type FieldLockState, type FieldRuleMessage, type XrmFieldPolicy } from '../../../rules/field-policy';
import { FileUploadService } from '../../../shared/field/file-upload.service';
import { FieldSuggestionService } from '../field-suggestion.service';
import { ReadTextService } from '../read-text.service';
import { FieldInputComponent } from './field-input.component';

const CURRENCY = {
  currencies: signal([{ code: 'SAR', decimals: 2, symbol: 'SAR', name: 'Saudi riyal', is_base: true }]),
  baseCurrency: signal('SAR'),
  info: (code?: string | null) => ({ code: code ?? 'SAR', decimals: 2, symbol: 'SAR', name: 'Saudi riyal' }),
  decimals: () => 2,
  format: (n: number, code?: string | null) => `${n.toFixed(2)} ${code ?? 'SAR'}`,
};

function field(name: string, field_type: FieldSchema['field_type'], more: Partial<FieldSchema> = {}): FieldSchema {
  return { id: name, entity_id: 'e1', name, display_name: name, field_type, options: null, sort_order: 0, is_required: false, ...more };
}

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, FieldInputComponent],
  template: '<form [formGroup]="form"><attome-field-input [field]="field" [entityName]="entity" [recordId]="id()" /></form>',
})
class HostComponent {
  field!: FieldSchema;
  entity: string | null = 'contact';
  readonly id = signal<string | null>('rec-1');
  form = new FormGroup<Record<string, FormControl>>({});
}

// What the enclosing record form says about the field.
const lock = signal<FieldLockState | null>(null);
const messages = signal<readonly FieldRuleMessage[]>([]);
const refused = signal<string | null>(null);
const requiredLocked = signal(false);
const record = signal<Record<string, unknown>>({});
const policy: XrmFieldPolicy = {
  lock: () => lock(),
  ruleErrors: () => messages(),
  serverError: () => refused(),
  requiredLocked: () => requiredLocked(),
  value: name => record()[name],
  record: () => record(),
};

const suggest = vi.fn();
const available = vi.fn();
const read = vi.fn();
const startCamera = vi.fn();

beforeEach(() => {
  lock.set(null);
  messages.set([]);
  refused.set(null);
  requiredLocked.set(false);
  record.set({});
  suggest.mockReset();
  available.mockReset().mockReturnValue(of(true));
  read.mockReset();
  startCamera.mockReset().mockReturnValue(NEVER);
  TestBed.configureTestingModule({
    providers: [
      ...pageProviders({ get: vi.fn((path: string) => of(path === '/api/v1/sidebar' ? [] : { items: [] })), post: vi.fn() }),
      { provide: EntityService, useValue: { fieldHistory: () => of({ items: [] }) } },
      { provide: FileUploadService, useValue: { getDownloadUrl: () => NEVER, listVersions: () => NEVER } },
      { provide: FieldSuggestionService, useValue: { suggest } },
      { provide: ReadTextService, useValue: { available, read } },
      { provide: ScanService, useValue: { startCamera } },
      { provide: CurrencyService, useValue: CURRENCY },
      { provide: XRM_FIELD_POLICY, useValue: policy },
    ],
  });
});

function draw(schema: FieldSchema, value: unknown = null, others: Record<string, unknown> = {}, id: string | null = 'rec-1') {
  const fixture = TestBed.createComponent(HostComponent);
  const host = fixture.componentInstance;
  host.field = schema;
  host.id.set(id);
  record.set({ [schema.name]: value, ...others });
  for (const [name, held] of Object.entries(record())) host.form.addControl(name, new FormControl(held));
  fixture.detectChanges();
  const input = fixture.debugElement.query(By.directive(FieldInputComponent)).componentInstance as FieldInputComponent;
  const el = fixture.nativeElement as HTMLElement;
  const part = <T extends HTMLElement = HTMLElement>(testId: string) => el.querySelector<T>(`[data-testid="${testId}"]`);
  /** Goes on to another record of the same type, on the same page. */
  const open = (other: string) => {
    host.id.set(other);
    fixture.detectChanges();
  };
  return { fixture, input, el, part, open, form: host.form };
}

describe('a value that is not accepted', () => {
  // regression: "Email is required" stood above "Enter an email address" while there was something in the box.
  it('says once why, and marks the box', () => {
    const { fixture, el, form } = draw(field('email', 'text', { is_required: true }), 'nobody');
    const box = el.querySelector<HTMLInputElement>('#email')!;
    const said = () => [...el.querySelectorAll('.field-error')].map(line => line.textContent?.trim());
    const type = (value: string) => {
      box.value = value;
      for (const event of ['input', 'blur']) box.dispatchEvent(new Event(event));
      fixture.detectChanges();
    };
    form.controls['email'].addValidators([Validators.required, Validators.email]);
    type('somebody');
    expect([said(), box.getAttribute('aria-invalid')]).toEqual([['xrmForm.check.format.email'], 'true']);
    type('');
    expect(said()).toEqual([expect.stringContaining('fieldInput.isRequired')]);
    type('somebody@example.com');
    expect([said(), box.getAttribute('aria-invalid')]).toEqual([[], null]);
  });

  // regression: after "Save", an empty date and time, link or list of choices looked like the fields that are fine.
  const many = Array.from({ length: 40 }, (_, i) => `c${i}`);
  it.each<[string, FieldSchema['field_type'], unknown, string | null]>([
    ['a text', 'text', null, 'input'], ['a long text', 'text', null, 'textarea'], ['a number', 'number', null, 'input'], ['an amount', 'currency', null, 'input'],
    ['a day', 'date', null, 'input'], ['a moment', 'date_time', null, 'input'], ['a time', 'time', null, 'input'], ['a place', 'geolocation', null, 'input'],
    ['a document', 'json', null, 'textarea'], ['a choice', 'choice', { choices: ['a', 'b'] }, 'select'], ['a choice of many', 'choice', { choices: many }, 'input'],
    ['several choices', 'choice', { choices: ['a', 'b'], multi: true }, null], ['a link', 'lookup', { target_entity_name: 'account' }, 'input'],
    ['a link to one of several types', 'text', { polymorphic: { pair: 'about_entity', targets: ['account'] } }, 'input'],
    ['a formatted text', 'rich_text', null, '.rte-surface'], ['a file', 'file', null, null], ['a picture', 'image', null, null],
  ])('is marked and said for %s that is missing', (kind, type, options, box) => {
    const { fixture, el, form } = draw(field('about', type, { is_required: true, options: options as never, max_length: kind === 'a long text' ? 4000 : null }));
    const wrapper = el.querySelector('.xf-field')!;
    form.controls['about'].addValidators(Validators.required);
    form.controls['about'].updateValueAndValidity();
    fixture.detectChanges();
    expect([wrapper.hasAttribute('data-invalid'), el.querySelector('.field-error')], 'nothing before somebody tries to save').toEqual([false, null]);
    form.markAllAsTouched();
    fixture.detectChanges();
    expect(wrapper.hasAttribute('data-invalid')).toBe(true);
    expect(el.querySelector('.field-error')?.textContent?.trim()).toBe('fieldInput.isRequired about');
    if (box) expect(el.querySelector(`${box}#about`)?.getAttribute('aria-invalid')).toBe('true');
  });

  it('is read out with the box, and so is what helps to fill it in', () => {
    const { fixture, el, form } = draw(field('email', 'text'), 'nobody');
    const box = () => el.querySelector('#email')!.getAttribute('aria-describedby');
    expect(box()).toBeNull();
    form.controls['email'].addValidators(Validators.email);
    form.controls['email'].updateValueAndValidity();
    form.markAllAsTouched();
    fixture.detectChanges();
    expect(el.querySelector(`#${box()}`)?.textContent?.trim()).toBe('xrmForm.check.format.email');
  });

  it('is also what the server refuses', () => {
    refused.set('Taken by another account');
    const { el } = draw(field('email', 'text'), 'somebody@example.com');
    expect(el.querySelector('#email')?.getAttribute('aria-invalid')).toBe('true');
  });

  // regression: "10x" in an amount was marked, and the record was saved with the old amount.
  it('is an amount that is no number', () => {
    const { fixture, el, form } = draw(field('price', 'currency'), 10);
    const box = el.querySelector<HTMLInputElement>('#price')!;
    box.value = '10x';
    box.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(form.invalid).toBe(true);
    expect(el.querySelector('[data-testid="field-check-error"]')?.textContent?.trim()).toBe('xrmLines.noNumber');
  });
});

// regression: what was no JSON was left out without a word, and the record said "Saved".
describe('a document that is no JSON', () => {
  const settings = field('settings', 'json');
  function open() {
    const drawn = draw(settings, { a: 1 });
    const box = drawn.el.querySelector<HTMLTextAreaElement>('textarea#settings')!;
    const on = (event: string) => { box.dispatchEvent(new Event(event)); drawn.fixture.detectChanges(); };
    return {
      ...drawn, box,
      type: (text: string) => { box.value = text; on('input'); },
      leave: () => on('blur'),
      said: () => drawn.part('field-check-error')?.textContent?.trim() ?? null,
    };
  }

  it('stays in the box, holds up the save, and is said once somebody has left it', () => {
    const { form, box, type, leave, said } = open();
    expect(box.value).toBe('{\n  "a": 1\n}');
    type('{"a": 2');
    expect([form.valid, form.dirty, said()]).toEqual([false, true, null]);
    leave();
    expect([box.value, box.getAttribute('aria-invalid'), said()]).toEqual(['{"a": 2', 'true', 'fieldInput.jsonInvalid']);
    type('{"a": 2}');
    expect([form.valid, form.value['settings'], said()]).toEqual([true, { a: 2 }, null]);
    leave();
    expect(box.value).toBe('{\n  "a": 2\n}');
  });

  it('makes way for the stored one when the changes are given up', () => {
    const { fixture, form, box, type } = open();
    type('{');
    form.reset({ settings: { a: 1 } });
    fixture.detectChanges();
    expect([form.valid, box.value]).toEqual([true, '{\n  "a": 1\n}']);
  });
});

describe('a place', () => {
  const place = field('site', 'geolocation');

  it('is where the device says it is', async () => {
    const position = vi.spyOn(TestBed.inject(NativeService), 'getPosition').mockResolvedValue({ latitude: 24.7136, longitude: 46.6753, accuracy: 5 });
    const { fixture, form, part } = draw(place);
    part('geo-check-in')?.click();
    fixture.detectChanges();
    expect(part('geo-check-in')?.hasAttribute('disabled')).toBe(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect([form.value['site'], part('geo-check-in')?.hasAttribute('disabled')]).toEqual(['24.713600,46.675300', false]);
    position.mockResolvedValue(null);
    part('geo-check-in')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect([form.value['site'], fixture.nativeElement.textContent.includes('fieldInput.checkInFailed')]).toEqual(['24.713600,46.675300', true]);
  });

  // regression: it was written into the record that was open by then.
  it('is not written into another record', async () => {
    let say: (position: { latitude: number; longitude: number }) => void = () => undefined;
    vi.spyOn(TestBed.inject(NativeService), 'getPosition').mockReturnValue(new Promise(resolve => { say = resolve as typeof say; }));
    const { fixture, form, part, open } = draw(place);
    part('geo-check-in')?.click();
    open('rec-2');
    say({ latitude: 1, longitude: 2 });
    await fixture.whenStable();
    expect(form.value['site']).toBeNull();
  });
});

describe('a text field', () => {
  const kind = (schema: FieldSchema) => draw(schema).input.textType();

  it('is an email, phone or web address when its settings, or else its name, say so', () => {
    expect(kind(field('phone', 'text', { options: { text_type: 'email' } as never }))).toBe('email');
    expect(kind(field('contact_email', 'text'))).toBe('email');
    expect(kind(field('phone', 'text'))).toBe('tel');
    expect(kind(field('website', 'text'))).toBe('url');
    expect(kind(field('title', 'text'))).toBe('text');
  });

  // regression: a description of 4,000 characters had a box of one line.
  it('has several lines when it holds a long text', () => {
    expect(draw(field('notes', 'text', { max_length: 4000 })).el.querySelector('textarea')?.maxLength).toBe(4000);
    expect(draw(field('title', 'text', { max_length: 200 })).el.querySelector('textarea')).toBeNull();
  });

  it('keeps an encrypted value covered until it is asked for', () => {
    const { input } = draw(field('national_id', 'text', { options: { encryption: { mode: 'randomised' } } as never }));
    expect(input.textType()).toBe('password');
    input.toggleReveal();
    expect(input.textType()).toBe('text');
  });
});

describe('the other fields', () => {
  it('show a calculated value to read, never a box', () => {
    const { el } = draw(field('total', 'formula', { options: { expression: 'quantity * unit_price', result_type: 'number' } as never }), 1234.5);
    expect(el.querySelector('.xf-value')?.textContent).toContain('1,234.5');
    expect(el.querySelector('input')).toBeNull();
    // regression: the formula itself stood under the field.
    expect(el.textContent).toContain('fieldInput.formulaHint');
    expect(el.textContent).not.toContain('unit_price');
  });

  it('take an amount with its currency', () => {
    const { el, form } = draw(field('budget', 'currency'), 25000);
    const box = el.querySelector<HTMLInputElement>('.money-field input');
    expect(box?.value).toBe('25,000.00');
    expect(el.querySelector('.money-field')?.textContent).toContain('SAR');
    if (!box) return;
    box.dispatchEvent(new Event('focus'));
    box.value = '1,500.5';
    box.dispatchEvent(new Event('input'));
    expect(form.value['budget']).toBe(1500.5);
  });

  // regression: eighteen record types had people type the three letters of a currency.
  it('choose a currency from the list of them, the company\'s own first', () => {
    const sar = CURRENCY.currencies();
    CURRENCY.currencies.set([{ ...sar[0], code: 'AED', is_base: false }, { ...sar[0], code: 'KWD', is_base: false }, ...sar]);
    const { fixture, el, form } = draw(field('currency', 'text'), 'KWD');
    const box = el.querySelector<HTMLInputElement>('base-combo input')!;
    expect(box.value).toBe('KWD, Kuwaiti Dinar');
    box.click();
    fixture.detectChanges();
    expect([...document.querySelectorAll<HTMLElement>('[role="option"]')].map(option => option.dataset['value'])).toEqual(['SAR', 'AED', 'KWD']);
    document.querySelector<HTMLElement>('[role="option"][data-value="SAR"]')!.click();
    expect(form.value['currency']).toBe('SAR');
    CURRENCY.currencies.set(sar);
  });

  it('show an amount in the record\'s currency when it has none of its own', () => {
    const { el } = draw(field('unit_price', 'currency'), 10, { currency: 'KWD' });
    expect(el.querySelector('.money-code')?.textContent).toBe('KWD');
  });

  it('look a long list of choices through, and show a short one', () => {
    const choices = (n: number) => ({ options: { choices: Array.from({ length: n }, (_, i) => `c${i}`), multi: false } as never });
    expect(draw(field('kind', 'choice', choices(4))).el.querySelectorAll('select option')).toHaveLength(5);
    expect(draw(field('country', 'choice', choices(40))).el.querySelector('base-combo')).not.toBeNull();
  });

  it('find a linked record by its name and lead to it', () => {
    const id = '01990000-0000-7000-8000-000000000001';
    const { el } = draw(field('account_ref', 'lookup', { options: { target_entity_name: 'account' } as never }), id);
    expect(el.querySelector('xrm-record-picker')).not.toBeNull();
    expect(el.querySelector('a.icon-btn')?.getAttribute('href')).toBe(`/xrm/entity/account/form?id=${id}`);
  });

  it('find what a record is about in one box, and set both of its fields', () => {
    const { input, el, form } = draw(
      field('regarding_id', 'text', { options: { polymorphic: { pair: 'regarding_entity', targets: ['account'] } } as never }), null, { regarding_entity: null });
    expect(el.querySelector('xrm-any-record-picker')).not.toBeNull();
    input.onPolyPicked({ entity: 'account', id: 'a1' });
    expect(form.value).toEqual({ regarding_id: 'a1', regarding_entity: 'account' });
    expect(form.dirty).toBe(true);
  });

  it('have their own control for a formatted text, a picture and a file', () => {
    expect(draw(field('body', 'rich_text'), '<p>x</p>').el.querySelector('.rte-surface')?.innerHTML).toBe('<p>x</p>');
    expect(draw(field('photo', 'image')).el.querySelector('xrm-image-upload')).not.toBeNull();
    expect(draw(field('resume', 'file')).el.querySelector('xrm-attachment')).not.toBeNull();
  });
});

describe('a field this person may not change', () => {
  it('keeps its box when nothing locks it, and is gone when a rule hides it', () => {
    expect(draw(field('amount', 'number'), 5).el.querySelector('input[type="number"]')).not.toBeNull();
    lock.set({ effect: 'hidden', ruleName: 'Closed deals' });
    const { el } = draw(field('amount', 'number'), 5);
    expect(el.querySelector('.xf-field')).toBeNull();
    expect(el.querySelector<HTMLElement>('attome-field-input')?.style.display).toBe('none');
  });

  it('shows its value as text and names the rule that locks it', () => {
    lock.set({ effect: 'disabled', ruleName: 'Closed deals' });
    const { el, fixture } = draw(field('amount', 'number'), 5000);
    expect(el.querySelector('input')).toBeNull();
    expect(el.querySelector('.xf-value')?.textContent?.trim()).toBe('5,000');
    expect(el.querySelector('.xf-value')?.getAttribute('aria-describedby')).toBe('amount-lock');
    expect(el.querySelector('#amount-lock')?.textContent).toContain('fieldPolicy.lockedBy Closed deals');
    lock.set(null);
    fixture.detectChanges();
    expect(el.querySelector('input[type="number"]')).not.toBeNull();
  });

  // regression: a field the server fills, or that a role may only read, looked like one to type in.
  it('says it can only be viewed when that is about the person, and says nothing when the whole record is so', () => {
    lock.set({ effect: 'disabled', ruleName: null });
    expect(draw(field('amount', 'number'), 5).el.querySelector('#amount-lock')?.textContent).toContain('fieldPolicy.viewOnly');
    lock.set({ effect: 'disabled', ruleName: null, whole: true });
    const { el } = draw(field('amount', 'number'), 5);
    expect(el.querySelector('.xf-value')?.textContent?.trim()).toBe('5');
    expect(el.querySelector('.xf-lock-note')).toBeNull();
  });

  it('shows what the rules and the server say about it', () => {
    lock.set({ effect: 'disabled', ruleName: 'R' });
    messages.set([{ message: 'Too large', severity: 'error', ruleName: 'R' }]);
    refused.set('This amount is locked.');
    requiredLocked.set(true);
    const { el, part } = draw(field('amount', 'number', { is_required: true }));
    expect(el.querySelector('.xf-rule-message')?.textContent).toContain('Too large');
    expect(part('field-server-error')?.textContent).toContain('This amount is locked.');
    expect(el.textContent).toContain('fieldPolicy.requiredLocked');
  });
});

// regression: a field with instructions for the assistant had no way to ask it.
describe('a suggestion from the assistant', () => {
  const summary = field('summary', 'text', { options: { ai: { prompt: 'Sum up the deal', mode: 'on_demand' } } as never });

  it('is put in the field, unsaved, with a note to check it', () => {
    const answer = new Subject<string | null>();
    suggest.mockReturnValue(answer);
    const { part, form, fixture } = draw(summary, 'old');
    part<HTMLButtonElement>('field-suggest')?.click();
    expect(suggest).toHaveBeenCalledWith('contact', 'rec-1', 'summary');
    answer.next('A two-year cleaning contract.');
    fixture.detectChanges();
    expect(form.value['summary']).toBe('A two-year cleaning contract.');
    expect(form.dirty).toBe(true);
    expect(part('field-suggest-note')?.textContent).toContain('fieldInput.suggested');
  });

  it('leaves the field alone when there is none, and is not offered before the record exists', () => {
    suggest.mockReturnValue(of(null));
    const { part, form, fixture } = draw(summary, 'old');
    part<HTMLButtonElement>('field-suggest')?.click();
    fixture.detectChanges();
    expect(form.value['summary']).toBe('old');
    expect(part('field-suggest-note')?.textContent).toContain('fieldInput.suggestNothing');
    expect(draw(summary, 'old', {}, null).part('field-suggest')).toBeNull();
  });

  /** Asks for one; `come` is its answer. */
  function ask() {
    const answer = new Subject<string | null>();
    suggest.mockReturnValue(answer);
    const drawn = draw(summary, 'old');
    drawn.part('field-suggest')?.click();
    const come = (text: string) => { answer.next(text); drawn.fixture.detectChanges(); };
    return { ...drawn, answer, come, control: drawn.form.controls['summary'] };
  }

  // regression: what was typed while the assistant was thinking was gone for good.
  it.each([['what was typed meanwhile', 'typed', true], ['the stored value, unchanged', 'old', false]])('gives way to %s when it is taken back', (_, value, changed) => {
    const { part, fixture, control, come } = ask();
    if (changed) {
      control.setValue(value);
      control.markAsDirty();
    }
    come('A two-year cleaning contract.');
    part('field-suggest-undo')?.click();
    fixture.detectChanges();
    expect([control.value, control.dirty, part('field-suggest-note')]).toEqual([value, changed, null]);
  });

  it('is called one until somebody changes or saves it', () => {
    const { part, fixture, control, come } = ask();
    come('A two-year cleaning contract.');
    control.setValue('A three-year cleaning contract.');
    fixture.detectChanges();
    expect(part('field-suggest-note')).toBeNull();
    control.setValue('A two-year cleaning contract.');
    fixture.detectChanges();
    expect(part('field-suggest-note')).not.toBeNull();
    control.markAsPristine();
    fixture.detectChanges();
    expect(part('field-suggest-note')).toBeNull();
  });

  // regression: an answer that took its time was written into the next record, or into one that was only being read by then.
  it('is not taken for another record, nor for one that is only being read by then', () => {
    const other = ask();
    other.open('rec-2');
    expect([other.answer.observed, other.part('field-suggest')?.hasAttribute('disabled')]).toEqual([false, false]);
    const saved = ask();
    lock.set({ effect: 'disabled', ruleName: null, whole: true });
    saved.fixture.detectChanges();
    expect(saved.answer.observed).toBe(false);
  });
});

describe('scanning a code', () => {
  const label = (scan: Record<string, unknown> = {}) => field('label', 'text', { options: { scan: { enabled: true, ...scan } } as never });
  function open(schema: FieldSchema, others: Record<string, unknown> = {}) {
    const camera = new Subject<ScanResult>();
    startCamera.mockReturnValue(camera);
    const drawn = draw(schema, '', others);
    drawn.part('scan-button')?.click();
    drawn.fixture.detectChanges();
    const see = (rawValue: string, format: ScanResult['format'] = 'code_128') => { camera.next({ rawValue, format }); drawn.fixture.detectChanges(); };
    return { ...drawn, camera, see };
  }

  // regression: the camera was started before there was a picture to show it in, and stayed off.
  it('opens the camera under the field, and closes it when the button is pressed again', () => {
    const { fixture, el, part, camera } = open(label());
    expect(startCamera).toHaveBeenCalledWith(el.querySelector('video'), { continuous: false });
    expect(part('scan-button')?.getAttribute('aria-expanded')).toBe('true');
    part('scan-button')?.click();
    fixture.detectChanges();
    expect([startCamera.mock.calls.length, camera.observed, part('scan-panel')]).toEqual([1, false, null]);
  });

  it('fills the field with the code, and closes the camera', () => {
    const { form, part, camera, see } = open(label());
    see('  A-17 ');
    expect([form.value['label'], form.dirty, part('scan-panel'), camera.observed]).toEqual(['A-17', true, null, false]);
  });

  it('fills the batch and the day of expiry from a GS1 code', () => {
    const { form, see } = open(label({ gs1_batch_attribute: 'batch', gs1_expiry_attribute: 'expires' }), { batch: null, expires: null });
    see(']d201062810000000141727013110LOT-9', 'data_matrix');
    expect(form.value).toEqual({ label: '06281000000014', batch: 'LOT-9', expires: '2027-01-31' });
  });

  it('refuses a barcode that was read wrong, and leaves the field alone', () => {
    const { form, part, see } = open(label());
    see('6281000000018', 'ean_13');
    expect([form.value['label'], part('scan-error')?.textContent?.trim()]).toEqual(['', 'fieldInput.scan.badCheckDigit']);
  });

  it('turns the camera off once the record is saved', () => {
    const { fixture, camera } = open(label());
    lock.set({ effect: 'disabled', ruleName: null, whole: true });
    fixture.detectChanges();
    expect(camera.observed).toBe(false);
  });
});

// B16-T14: when there is no code to scan, the panel can read the text in view.
describe('reading a text with the camera', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => undefined } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,QUJD');
  });

  function openPanel() {
    const drawn = draw(field('label', 'text', { options: { scan: { enabled: true } } as never }), '');
    drawn.part<HTMLButtonElement>('scan-button')?.click();
    drawn.fixture.detectChanges();
    const video = drawn.el.querySelector('video');
    if (video) Object.defineProperties(video, { videoWidth: { value: 1280 }, videoHeight: { value: 720 } });
    return drawn;
  }

  it('sends the picture only when asked, and fills the field with the text', () => {
    read.mockReturnValue(of({ text: '  INV-2026-0042  ', model: 'm' }));
    const { fixture, part, form } = openPanel();
    expect(read).not.toHaveBeenCalled();
    part<HTMLButtonElement>('read-text')?.click();
    fixture.detectChanges();
    expect(read).toHaveBeenCalledWith('QUJD', 'image/jpeg');
    expect(form.value['label']).toBe('INV-2026-0042');
    expect(part('scan-panel')).toBeNull();
  });

  it('is not offered where reading text is off', () => {
    available.mockReturnValue(of(false));
    expect(openPanel().part('read-text')).toBeNull();
  });

  // regression: the camera was closed with "Cancel", and the text still replaced what stood in the field.
  it('ends with the camera', () => {
    const answer = new Subject<{ text: string; model: string }>();
    read.mockReturnValue(answer);
    const { fixture, part, input } = openPanel();
    part('read-text')?.click();
    fixture.detectChanges();
    expect(part('read-text')?.hasAttribute('disabled')).toBe(true);
    [...part('scan-panel')!.querySelectorAll('button')].at(-1)?.click();
    fixture.detectChanges();
    expect([answer.observed, input.readingText(), part('scan-panel')]).toEqual([false, false, null]);
  });

  it('says so when it fails, and leaves the field alone', () => {
    read.mockReturnValue(throwError(() => ({ status: 503 })));
    const { fixture, part, form } = openPanel();
    part<HTMLButtonElement>('read-text')?.click();
    fixture.detectChanges();
    expect(form.value['label']).toBe('');
    expect(part('scan-error')?.textContent).toContain('fieldInput.scan.readTextFailed');
  });
});
