import { TestBed } from '@angular/core/testing';
import { LangService } from '@attome/base';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { EntityService } from './entity.service';
import { FieldNames } from './field-names';

describe('FieldNames', () => {
  function setUp(getSchema: () => unknown) {
    const asked = vi.fn(getSchema);
    TestBed.configureTestingModule({
      providers: [
        { provide: EntityService, useValue: { getSchema: asked } },
        { provide: LangService, useValue: { current: () => 'en' } },
      ],
    });
    return { names: TestBed.inject(FieldNames), asked };
  }

  it('names a field as its record type does, and asks once', async () => {
    const { names, asked } = setUp(() => of({ fields: [{ name: 'vat_number', display_name: 'Tax number' }] }));
    expect(names.of('account', 'vat_number')).toBe('Vat number');
    await Promise.resolve();
    expect(names.of('account', 'vat_number')).toBe('Tax number');
    expect(names.of('account', 'gone_field')).toBe('Gone field');
    expect(asked).toHaveBeenCalledOnce();
  });

  it('names the choices of a field by their labels, in the order it offers them', async () => {
    const { names } = setUp(() => of({ fields: [{ name: 'status', display_name: 'Status', options: { choices: ['in_progress', 'done'], option_labels: { done: 'Finished' } } }] }));
    expect(names.choices('task', 'status')).toBeNull();
    await Promise.resolve();
    expect(names.choices('task', 'status')).toEqual(['in_progress', 'done']);
    expect(names.choice('task', 'status', 'done')).toBe('Finished');
    expect(names.choice('task', 'status', 'in_progress')).toBe('In progress');
    expect(names.choices('task', 'gone_field')).toBeNull();
  });

  it('writes the API name in words when the record type cannot be read', async () => {
    const { names } = setUp(() => throwError(() => ({ kind: 'forbidden' })));
    names.of('secret', 'first_name');
    await Promise.resolve();
    expect(names.of('secret', 'first_name')).toBe('First name');
  });
});
