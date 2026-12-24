import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat } from '@attome/base';
import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { EntityService, fieldShape, targetOf } from '@attome/xrm/core/entity/data';
import { firstValueFrom } from 'rxjs';
import { type ColumnField, columnField, everyRecordColumns } from './add-column.component';
import { type BuilderAggregate, type BuilderFunc, type BuilderGroup, type DateBucket, aliasesOf } from './query-spec';
import type { ResultColumn } from './result-table.component';

const FIGURES: ReadonlySet<string | null | undefined> = new Set(['number', 'currency']);
const DAYS: ReadonlySet<string | null | undefined> = new Set(['date', 'date_time']);

/** What the columns of a query are called, and how their values read. */
@Injectable({ providedIn: 'root' })
export class QueryColumns {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly entities = inject(EntityService);

  /** What the fields of linked records are called: each path is followed through its links. */
  async linked(schema: EntitySchema, paths: readonly string[]): Promise<Map<string, ColumnField>> {
    const found = new Map<string, ColumnField>();
    for (const path of paths) {
      let [from, link] = [schema, null as { name: string; label: string } | null];
      for (const step of path.split('.')) {
        const field = from.fields.find(one => one.name === step);
        if (!field) break;
        const column = columnField(field, link);
        if (column.name === path) { found.set(path, column); break; }
        const target = targetOf(field);
        if (!target) break;
        link = { name: column.name, label: column.label };
        from = await firstValueFrom(this.entities.getSchema(target));
      }
    }
    return found;
  }

  /** A field of the record type, of a record it links to, or one that every record has. */
  of(name: string, fields: readonly FieldSchema[], linked?: ReadonlyMap<string, ColumnField>): ColumnField {
    const field = fields.find(one => one.name === name);
    return (field && columnField(field)) ?? linked?.get(name) ?? everyRecordColumns(this.lang).find(one => one.name === name)
      ?? { name, label: name.replaceAll('_', ' '), shape: { name } };
  }

  /** The columns of a table of totals: each group, then each figure. */
  totals(groups: readonly BuilderGroup[], aggregates: readonly BuilderAggregate[], of: (name: string) => ColumnField): ResultColumn[] {
    const aliases = aliasesOf(aggregates);
    return [
      ...groups.map(({ field, bucket }): ResultColumn => {
        const column = of(field);
        return bucket ? { ...column, say: value => this.period(value, bucket) } : column;
      }),
      ...aggregates.map(({ func, field }, i): ResultColumn => {
        const about = field ? of(field) : null;
        const counts = func === 'count' || func === 'count_distinct';
        const label = this.lang.translate('queryBuilder.totalOf', {
          func: this.lang.translate(`queryBuilder.funcs.${func}`), field: about?.label ?? this.lang.translate('queryBuilder.records'),
        });
        return { name: aliases[i], label, shape: counts || !about ? { name: aliases[i], type: 'number' } : about.shape };
      }),
    ];
  }

  /** Whether a field holds a day, which can be grouped by week, month and so on. */
  isDay(name: string, fields: readonly FieldSchema[]): boolean {
    const field = fields.find(one => one.name === name);
    return !!field && DAYS.has(fieldShape(field).type);
  }

  /** The fields a figure can be worked out from. */
  measurable(func: BuilderFunc, fields: readonly FieldSchema[]): readonly FieldSchema[] {
    switch (func) {
      case 'sum':
      case 'avg': return fields.filter(field => FIGURES.has(fieldShape(field).type));
      case 'min':
      case 'max': return fields.filter(field => FIGURES.has(fieldShape(field).type) || DAYS.has(fieldShape(field).type));
      default: return fields;
    }
  }

  /** The stretch of time a group stands for, by its first day. */
  private period(value: unknown, bucket: DateBucket): string {
    const day = typeof value === 'string' ? value.slice(0, 10) : '';
    if (!day) return '';
    const [year, month] = day.split('-');
    switch (bucket) {
      case 'month': return this.format.month(day);
      case 'quarter': return this.lang.translate('queryBuilder.quarterOf', { quarter: Math.ceil(Number(month) / 3), year });
      case 'year': return year;
      default: return this.format.day(day);
    }
  }
}
