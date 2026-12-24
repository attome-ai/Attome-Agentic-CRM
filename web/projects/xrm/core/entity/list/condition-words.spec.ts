import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import type { ListCondition } from '@attome/xrm/core/entity/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { testChoice, testField, testLink } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { ConditionWords } from './condition-words';

const DUE = testField('due_date', 'date', { display_name: 'Due' });
const OWNER = testLink('owner_ref', 'user_account');
const ID = '0198c2a1-1f3e-7c8a-9b2d-4e5f60718293';

describe('ConditionWords', () => {
  let words: ConditionWords;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: pageProviders({}) });
    words = TestBed.inject(ConditionWords);
  });
  const says = (condition: Omit<ListCondition, 'field'>, field: FieldSchema) => words.of({ field: field.name, ...condition }, field).text;

  it('names the field, and the value in the reader\'s words', () => {
    expect(words.of({ field: 'due_date', operator: 'on', value: '2026-12-01' }, DUE)).toEqual({ name: 'Due', text: '1 Dec 2026' });
    expect(says({ operator: 'eq', value: ['closed_won', 'open'] }, testChoice('stage', ['open', 'closed_won']))).toBe('Closed won or Open');
    expect(says({ operator: 'gt', value: '10000' }, testField('amount', 'currency'))).toContain('recordList.says.gt 10,000');
    expect(says({ operator: 'eq', value: ID }, OWNER)).toBe(`name of ${ID}`);
    expect(says({ operator: 'eq', value: true }, testField('done', 'bool'))).toBe('ui.yes');
    expect(says({ operator: 'is_null' }, OWNER)).toBe('recordList.says.is_null');
  });

  // regression: a filter kept by a view showed "@me" and "@last_n_days(7)".
  it('says what a saved filter means for whoever looks', () => {
    const saved = (op: string, value: string, field: FieldSchema) => says({ saved: { field: field.name, op, value } }, field);
    expect(saved('neq', '@me', OWNER)).toBe('recordList.says.neq recordList.says.me ');
    expect(saved('gte', '@last_n_days(12)', DUE)).toBe('recordList.says.after recordList.says.daysAgo 12 12 ');
    expect(saved('lt', '@today', DUE)).toBe('recordList.says.earlier recordList.says.today ');
  });

  it('still says something about a field that is gone', () => {
    expect(words.of({ field: 'old_field', operator: 'equals', value: 'x' }, undefined)).toEqual({ name: 'Old field', text: 'x' });
  });
});
