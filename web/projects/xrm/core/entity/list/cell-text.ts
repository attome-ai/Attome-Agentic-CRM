import { Injectable, inject } from '@angular/core';
import { LangService, inOneCalendar } from '@attome/base';
import { stateText } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { FieldText, isDate } from '@attome/xrm/core/entity/data';
import type { ListColumn } from './list-columns';

/** What a cell says. A link's name comes with the row, so a list of fifty asks for no names. */
@Injectable({ providedIn: 'root' })
export class CellText {
  private readonly values = inject(FieldText);
  private readonly lang = inject(LangService);

  of(record: EntityRecord, column: ListColumn): string {
    const value = record.data[column.name];
    const named = record.lookups?.[column.name]?.name;
    if (named) return named;
    // A query over several types has no field that says what its states are called.
    if (column.face === 'state' && !column.shape.labels && typeof value === 'string') return stateText(this.lang, value);
    return this.values.of(value, column.shape, record.data);
  }

  /** The same for a table, where many stand under one another: a day in one calendar. The cell's title says it in both. */
  brief(record: EntityRecord, column: ListColumn): string {
    const text = this.of(record, column);
    return isDate(record.data[column.name]) ? inOneCalendar(text) : text;
  }
}
