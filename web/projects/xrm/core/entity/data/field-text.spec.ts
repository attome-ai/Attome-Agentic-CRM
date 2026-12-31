import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { beforeEach, describe, expect, it } from 'vitest';
import { testChoice, testField, testLink } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { FieldText, fieldShape, holdsState, isLongText, richTextToPlainText, targetOf, textKind, withoutPairs } from './field-text';

const ID = '0192f0c1-0000-7000-8000-00000000000a';

describe('FieldText', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: pageProviders({}) }));

  function says(value: unknown, field: FieldSchema, row?: Record<string, unknown>): string {
    return TestBed.inject(FieldText).of(value, fieldShape(field), row).replace(/\s/g, ' ');
  }

  it.each([
    ['a choice by its label', 'closed_won', testChoice('stage', ['closed_won']), 'Closed won'],
    ['several choices', ['a', 'b_c'], testChoice('kinds', ['a', 'b_c'], true), 'A, B c'],
    ['yes', true, testField('done', 'bool'), 'ui.yes'],
    ['no, as text', 'false', testField('done', 'bool'), 'ui.no'],
    ['a record by its name', ID, testLink('account_ref', 'account'), `name of ${ID}`],
    ['a number', 1234.5, testField('score', 'number'), '1,234.5'],
    ['a day', '2027-04-01', testField('due', 'date'), '1 Apr 2027'],
    ['a time without its seconds', '09:30:00', testField('from', 'time'), '09:30'],
    ['formatted text without its marks', '<p>Fish &amp; <b>chips</b></p><p>two</p>', testField('body', 'rich_text'), 'Fish & chips two'],
    ['a place', { lat: 24.7, lng: 46.6 }, testField('site', 'geolocation'), '24.7, 46.6'],
    ['nothing', null, testField('notes'), ''],
  ])('writes %s', (_, value, field, text) => expect(says(value, field)).toBe(text));

  it('writes an amount with the currency of its row', () => {
    const amount = testField('total', 'currency');
    expect(says(1200, amount, { currency: 'SAR' })).toBe('SAR 1,200');
    expect(says(1200.5, amount, { currency: 'SAR' })).toBe('SAR 1,200.50');
    expect(says(1200, amount, { total_currency: 'KWD', currency: 'SAR' })).toBe('KWD 1,200');
  });

  it('writes the price of one with all its decimals, and a total with those of its currency', () => {
    expect(says(0.045, testField('unit_price', 'number'), { currency: 'SAR' })).toBe('SAR 0.045');
    expect(says(0.045, testField('unit_cost', 'currency', { options: { decimals: 6 } }), { currency: 'SAR' })).toBe('SAR 0.045');
    expect(says(0.045, testField('line_total', 'currency'), { currency: 'SAR' })).toBe('SAR 0.05');
  });

  // regression: a deal's amount is a plain number beside a currency, and lists showed "814,000".
  it('writes a plain number as money when it is an amount and the record names its currency', () => {
    expect(says(814000, testField('amount', 'number'), { currency: 'SAR' })).toBe('SAR 814,000');
    expect(says(814000, testField('contract_value', 'number'), { currency: 'SAR' })).toBe('SAR 814,000');
    expect(says(814000, testField('amount', 'number'))).toBe('814,000');
    expect(says(12, testField('quantity', 'number'), { currency: 'SAR' })).toBe('12');
  });

  // regression: a day the server stores as midnight in UTC was shown with a time.
  it('reads a plain day from an instant', () => {
    expect(says('2027-04-01T00:00:00Z', testField('due_date'))).toBe('1 Apr 2027');
  });

  it('names a record whose type stands in the field beside it', () => {
    const about = testField('record_id', 'text', { options: { polymorphic: { pair: 'entity_name' } } as never });
    expect(says(ID, about, { entity_name: 'account' })).toBe(`name of ${ID}`);
    expect(withoutPairs([testField('entity_name'), about, testField('subject')]).map(field => field.name)).toEqual(['record_id', 'subject']);
    expect(withoutPairs([testField('entity_name'), testField('subject')])).toHaveLength(2);
  });

  it('cuts a long text short', () => {
    expect(says('x'.repeat(200), testField('notes'))).toHaveLength(80);
  });
});

describe('what a field holds', () => {
  it('knows an address or a number by the field\'s type, else its name', () => {
    expect(textKind(testField('billing_email'))).toBe('email');
    expect(textKind(testField('mobile'))).toBe('tel');
    expect(textKind(testField('website'))).toBe('url');
    expect(textKind(testField('website', 'text', { options: { text_type: 'text' } as unknown as FieldSchema['options'] }))).toBe('text');
  });

  it('knows a long text by its room, else its name', () => {
    expect(isLongText(testField('description'))).toBe(true);
    expect(isLongText(testField('description', 'text', { max_length: 80 }))).toBe(false);
    expect(isLongText(testField('title', 'text', { max_length: 2000 }))).toBe(true);
    expect(isLongText(testField('notes_email'))).toBe(false);
  });

  it('knows a state by its name', () => {
    expect(['status', 'lead_status', 'stage'].every(name => holdsState({ name }))).toBe(true);
    expect(holdsState({ name: 'statement' })).toBe(false);
  });

  it('finds the record type an id belongs to', () => {
    const about = testField('record_id', 'text', { options: { polymorphic: { pair: 'entity_name' } } as unknown as FieldSchema['options'] });
    expect(targetOf(testLink('account_ref', 'account'))).toBe('account');
    expect(targetOf(about, { entity_name: 'lead' })).toBe('lead');
    expect(targetOf(about)).toBeNull();
    expect(targetOf(testField('assigned_to', 'lookup'))).toBe('user_account');
  });

  // U9 (D-605): formatted text is only read, never run.
  it('drops markup, keeps the text and runs nothing', () => {
    const page = globalThis as { pwned?: boolean };
    page.pwned = false;
    expect(richTextToPlainText('<p>two</p><img src=x onerror="globalThis.pwned=true">')).toBe('two');
    expect(page.pwned).toBe(false);
  });
});
