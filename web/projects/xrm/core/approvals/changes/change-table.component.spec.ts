import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { pageProviders } from '../../../testing/page-providers';
import { ChangeTableComponent, ChangedAttribute, changeLabel } from './change-table.component';

describe('ChangeTableComponent', () => {
  const rows = (changes: ChangedAttribute[]) => {
    TestBed.configureTestingModule({ imports: [ChangeTableComponent], providers: pageProviders({}) });
    const fixture = TestBed.createComponent(ChangeTableComponent);
    fixture.componentRef.setInput('changes', changes);
    fixture.detectChanges();
    return [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')]
      .map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent?.trim()));
  };

  it('writes each value the way a person reads it', () => {
    expect(rows([
      { attribute: 'due_date', label: 'Due date', field_type: 'date', from: null, to: '2026-12-21' },
      { attribute: 'stage', label: 'Stage', field_type: 'choice', from: 'closed_won', to: 'new', to_text: 'Brand new' },
      { attribute: 'limit', field_type: 'number', from: 50000, to: 120000 },
    ])).toEqual([
      ['Due date', '—', '21 Dec 2026'],
      ['Stage', 'Closed won', 'Brand new'],
      ['Limit', '50,000', '120,000'],
    ]);
  });

  // negative: an id is never shown for a record the reader may not open.
  it('does not show the id of a record without a name', () => {
    const id = '01a20a74-3fe9-7446-bfeb-0000000000a1';
    expect(rows([{ attribute: 'account_ref', label: 'Customer', field_type: 'lookup', from: id, to: id, to_text: 'Al Noor' }]))
      .toEqual([['Customer', 'names.record', 'Al Noor']]);
  });

  it('writes a field without a label out', () => {
    expect(changeLabel({ attribute: 'credit_limit', from: 1, to: 2 })).toBe('Credit limit');
    expect(changeLabel({ attribute: 'account_ref', from: 1, to: 2 })).toBe('Account');
  });
});
