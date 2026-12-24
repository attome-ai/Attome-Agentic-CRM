import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat, addDays } from '@attome/base';
import { Tone, statusTone } from '@attome/base/ui';
import type { EntityRecord } from '@attome/xrm';
import { CellText, ListQuery } from '@attome/xrm/core/entity/list';
import { conditionKind } from '@attome/xrm/core/entity/shared';
import type { CalendarViewMetadata, QueryFilter } from '@attome/xrm/core/query/data';

/** The most records a calendar, a timeline or a map draws at once. */
export const DRAWN_AT_ONCE = 500;

/** A record on the days it runs, both included. */
export interface DatedRecord {
  record: EntityRecord;
  title: string;
  from: string;
  to: string;
  /** When it starts that day, if its start has a clock. */
  time: string | null;
  tone: Tone | undefined;
}

/** Which days the records of a list fall on, by the fields its view names. A moment falls on a day of the viewer's. */
@Injectable({ providedIn: 'root' })
export class RecordDays {
  private readonly format = inject(LocalFormat);
  private readonly words = inject(CellText);
  private readonly lang = inject(LangService);

  /** The fields the view places its records by; `null` when nobody said which. */
  placedBy(query: ListQuery): { start: string; end: string; colour: string | null } | null {
    const { start_field, end_field, color_field } = (query.view()?.view_metadata ?? {}) as Partial<CalendarViewMetadata>;
    return start_field ? { start: start_field, end: end_field || start_field, colour: color_field ?? null } : null;
  }

  /** What narrows a list to what goes on between two days, both included; `null` until it can be asked. */
  between(query: ListQuery, from: string, to: string): QueryFilter[] | null {
    const by = this.placedBy(query);
    if (!by || !query.described()) return null;
    const at = (field: string, day: string) => (this.hasClock(query, field) ? this.format.at(day).toISOString() : day);
    return [
      { field: by.end, op: 'gte', value: at(by.end, from) },
      { field: by.start, op: 'lt', value: at(by.start, addDays(to, 1)) },
    ];
  }

  /** The records on their days, the earliest first. One without a start has no place. */
  of(query: ListQuery, records: readonly EntityRecord[]): DatedRecord[] {
    const by = this.placedBy(query);
    const name = query.shown().at(0);
    if (!by) return [];
    const day = (field: string, value: unknown) => (this.hasClock(query, field) ? this.format.dayOf(String(value)) : String(value).slice(0, 10));
    return records.flatMap((record): DatedRecord[] => {
      const start = record.data[by.start];
      if (!start) return [];
      const from = day(by.start, start);
      const end = record.data[by.end];
      const to = end ? day(by.end, end) : from;
      return [{
        record,
        title: (name && this.words.of(record, name)) || this.lang.translate('names.unnamed'),
        from,
        to: to < from ? from : to,
        time: this.hasClock(query, by.start) ? this.format.time(String(start)) : null,
        tone: by.colour ? statusTone(String(record.data[by.colour] ?? '')) : undefined,
      }];
    }).sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  }

  private hasClock(query: ListQuery, name: string): boolean {
    const field = query.schema()?.fields.find(each => each.name === name);
    return field ? conditionKind(field) === 'moment' : name.endsWith('_at');
  }
}
