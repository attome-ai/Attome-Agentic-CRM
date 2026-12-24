import { TestBed } from '@angular/core/testing';
import type { EntityRecord, EntitySchema } from '@attome/xrm';
import { EntityService } from '@attome/xrm/core/entity/data';
import type { ListColumn } from '@attome/xrm/core/entity/list';
import { expect } from 'vitest';
import { EditableGridComponent } from '../core/entity/list/editable-grid.component';
import { pageProviders } from './page-providers';

export function gridRow(id: string, row_version: number, data: Record<string, unknown>): EntityRecord {
  return { id, entity_id: 'e1', data, created_at: '', updated_at: '', row_version };
}

/** The table people change rows in, with `entities` as the server. */
export function openGrid(columns: ListColumn[], records: EntityRecord[], entities: object, schema: EntitySchema | null = null) {
  TestBed.configureTestingModule({
    imports: [EditableGridComponent], providers: [...pageProviders({}), { provide: EntityService, useValue: entities }],
  });
  const fixture = TestBed.createComponent(EditableGridComponent);
  fixture.componentRef.setInput('entityName', 'account');
  fixture.componentRef.setInput('columns', columns);
  fixture.componentRef.setInput('records', records);
  fixture.componentRef.setInput('schema', schema);
  fixture.detectChanges();
  const grid = fixture.componentInstance;
  const el = fixture.nativeElement as HTMLElement;
  /** Writes `text` into a cell, as somebody typing does. */
  const edit = (row: number, column: number, text: string) => {
    grid.select(row, column);
    grid.startEdit();
    grid.draft.set(text);
    expect(grid.commit()).toBe(true);
  };
  const press = (key: string, more: KeyboardEventInit = {}) => {
    el.querySelector('table.grid')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
    fixture.detectChanges();
  };
  return { fixture, grid, el, edit, press };
}
