import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { testField, testLink } from '../../../testing/list';
import { pageProviders } from '../../../testing/page-providers';
import { AddColumnComponent, type ColumnField } from './add-column.component';

describe('AddColumnComponent', () => {
  function open(taken: string[] = []) {
    const get = vi.fn((path: string) => of(path === '/api/v1/schema/account' ? { id: 'a', name: 'Account', plural_name: 'Accounts', fields: [testField('city'), testField('name')] } : []));
    TestBed.configureTestingModule({ imports: [AddColumnComponent], providers: pageProviders({ get }) });
    const fixture = TestBed.createComponent(AddColumnComponent);
    fixture.componentRef.setInput('fields', [testField('name'), testField('amount', 'currency'), testLink('account_ref', 'account')]);
    fixture.componentRef.setInput('taken', taken);
    const added: ColumnField[] = [];
    fixture.componentInstance.added.subscribe(column => added.push(column));
    fixture.detectChanges();
    const offered = () => fixture.componentInstance['options']().map(option => option.value);
    return { fixture, box: fixture.componentInstance, added, offered };
  }

  it('offers the fields that are no columns yet, and what every record has', () => {
    const { offered } = open(['name', 'created_at']);
    expect(offered()).toEqual(['account_ref', '>account_ref', 'amount', 'owner_ref', 'created_by', 'modified_at', 'modified_by']);
  });

  it('adds a field of the record type', () => {
    const { box, added } = open();
    box.take({ value: 'amount', label: 'amount' });
    expect(added).toEqual([{ name: 'amount', label: 'amount', shape: expect.objectContaining({ name: 'amount', type: 'currency' }) }]);
  });

  it('adds a field of a linked record by the way to it', () => {
    const { fixture, box, added, offered } = open();
    box.take({ value: '>account_ref', label: '' });
    fixture.detectChanges();
    expect(added).toEqual([]);
    expect(offered()).toEqual(['account_ref.city', 'account_ref.name']);
    box.take({ value: 'account_ref.city', label: 'city' });
    expect(added).toMatchObject([{ name: 'account_ref.city', label: 'account_ref \u203a city' }]);
    // Back to the fields of the record type.
    expect(offered()).toContain('amount');
  });
});
