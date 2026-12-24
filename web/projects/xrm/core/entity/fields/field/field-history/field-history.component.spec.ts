import { TestBed } from '@angular/core/testing';
import type { FieldSchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { pageProviders } from '../../../../../testing/page-providers';
import { FieldHistoryComponent, controlValue, entriesFor } from './field-history.component';

const FIELD: FieldSchema = {
  id: 'f1', entity_id: 'e1', name: 'discount', display_name: 'Discount',
  field_type: 'number', options: null, sort_order: 1, is_required: false,
};

const PAGE = {
  items: [
    {
      audit_id: 'a2', changed_on: '2026-10-01T10:00:00Z', operation: 'updated', user_id: 'u1', user_display_name: 'Sara',
      fields: [
        { field_name: 'discount', display_name: 'Discount', field_type: 'number', old_value: '1000', new_value: '2500', masked: false },
        { field_name: 'name', display_name: 'Name', field_type: 'text', old_value: 'a', new_value: 'b', masked: false },
      ],
    },
    {
      audit_id: 'a1', changed_on: '2026-09-01T10:00:00Z', operation: 'updated', user_id: 'u2', user_display_name: null,
      fields: [{ field_name: 'name', display_name: 'Name', field_type: 'text', old_value: '', new_value: 'a', masked: false }],
    },
  ],
  next_cursor: null,
};

describe('the history of a field', () => {
  it('lists only its own changes, in words, and puts an old value back', () => {
    const fieldHistory = vi.fn(() => of(PAGE));
    TestBed.configureTestingModule({
      providers: [...pageProviders({ get: vi.fn(() => of({ items: [] })), post: vi.fn() }), { provide: EntityService, useValue: { fieldHistory } }],
    });
    const fixture = TestBed.createComponent(FieldHistoryComponent);
    fixture.componentRef.setInput('entityName', 'deal');
    fixture.componentRef.setInput('recordId', 'r1');
    fixture.componentRef.setInput('field', FIELD);
    fixture.detectChanges();
    const restored: unknown[] = [];
    fixture.componentInstance.restored.subscribe(value => restored.push(value));
    const el = fixture.nativeElement as HTMLElement;

    el.querySelector<HTMLButtonElement>('[data-testid="field-history-toggle"]')?.click();
    fixture.detectChanges();
    expect(fieldHistory).toHaveBeenCalledWith('deal', 'r1', 'discount');
    const entries = el.querySelectorAll('[data-testid="field-history-entry"]');
    expect(entries).toHaveLength(1);
    expect(entries[0].textContent).toContain('1,000');
    el.querySelector<HTMLButtonElement>('[data-testid="field-history-restore"]')?.click();
    expect(restored).toEqual([1000]);
  });

  it('gives an old value back in the kind the field stores', () => {
    expect(controlValue('number', '12.5')).toBe(12.5);
    expect(controlValue('bool', 'true')).toBe(true);
    expect(controlValue('date', '2026-02-18T00:00:00Z')).toBe('2026-02-18');
    expect(controlValue('text', '')).toBeNull();
    expect(entriesFor(PAGE.items as never, 'name')).toHaveLength(2);
  });
});
