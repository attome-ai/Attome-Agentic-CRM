import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { DataTableComponent, type DataColumn } from '@attome/base/ui';
import { humanise } from '@attome/xrm/core/admin/data';
import { FieldNames, FieldText, fieldShape, isDate } from '@attome/xrm/core/entity/data';
import { EntityNamePipe, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import type { ToolCallView } from '../services/chat.service';
import { barsOf, filledFields, linkedName, type Answer, type AnswerColumn, type AnswerRow } from './answer';

/** Fields a record shows here; the record itself has them all. */
const MOST_FIELDS = 12;
/** Records shown before the others are folded. */
const FIRST_RECORDS = 5;

/** What an action handed back to the assistant: a table, a small chart, a record or a list of records. */
@Component({
  selector: 'attome-ai-answer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, EntityNamePipe, RecordNameComponent, TranslatePipe],
  template: `
    @if (rows(); as result) {
      @if (bars(); as lengths) {
        <ul class="bars" data-testid="answer-bars" [attr.aria-label]="'aiChat.answer.rows' | translate">
          @for (row of result.rows; track $index) {
            <li>
              <span dir="auto">{{ text(result.columns[0], row) }}</span>
              <progress max="100" [value]="lengths[$index]" aria-hidden="true"></progress>
              <span class="num">{{ text(result.columns[1], row) }}</span>
            </li>
          }
        </ul>
      } @else {
        <base-data-table [label]="'aiChat.answer.rows' | translate" [columns]="columns()" [rows]="result.rows" [searchable]="false" [pageSize]="10"
                         [emptyHeading]="'aiChat.answer.noRows' | translate" testId="answer-rows" />
      }
    }
    @if (record(); as one) {
      <section class="card" data-testid="answer-record" [attr.data-record]="one.id">
        @if (typeOf(one.id); as type) {
          <h3><xrm-record-name [entity]="type" [id]="one.id" link /></h3>
          <p class="hint">{{ type | entityName }}</p>
        }
        <dl class="facts">
          @for (fact of facts(); track fact.name) {
            <dt>{{ fact.label }}</dt>
            <dd dir="auto">{{ fact.text }}</dd>
          }
        </dl>
      </section>
    }
    @if (found(); as all) {
      <ul class="row-list" data-testid="answer-found">
        @for (one of all.first; track one.id) {
          <li><span class="row-text"><xrm-record-name [entity]="one.entity" [id]="one.id" [name]="one.title" link /><span class="row-note" dir="auto">{{ one.entity | entityName }}@if (one.note) {&ngsp;· {{ one.note }}}</span></span></li>
        }
      </ul>
      @if (all.others) { <p class="hint">{{ 'ui.more' | translate: { n: all.others } }}</p> }
    }
  `,
  styles: `
    :host { display: grid; gap: .5rem; min-inline-size: 0; }
    .bars { display: grid; grid-template-columns: minmax(4rem, 10rem) minmax(0, 1fr) max-content; gap: .375rem .75rem; margin: 0; padding: 0; list-style: none; }
    .bars > li { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; overflow-wrap: anywhere; }
    .hint { margin: 0; }
    .facts { margin-block-start: .75rem; }
    .row-list { border: 1px solid var(--color-line); border-radius: var(--radius-card); background: var(--color-surface); }
  `,
})
export class AnswerComponent {
  private readonly lang = inject(LangService);
  private readonly words = inject(FieldText);
  private readonly fields = inject(FieldNames);

  readonly answer = input.required<Answer>();
  /** The actions of the same turn: they say of which type a record is. */
  readonly calls = input<readonly Pick<ToolCallView, 'arguments'>[]>([]);

  protected readonly rows = computed(() => { const one = this.answer(); return one.kind === 'rows' ? one : null; });
  protected readonly record = computed(() => { const one = this.answer(); return one.kind === 'record' ? one : null; });
  protected readonly found = computed(() => {
    const one = this.answer();
    if (one.kind !== 'found') return null;
    return { first: one.records.slice(0, FIRST_RECORDS), others: Math.max(0, one.records.length - FIRST_RECORDS) };
  });
  protected readonly bars = computed(() => { const one = this.rows(); return one && barsOf(one.columns, one.rows); });

  protected readonly columns = computed<DataColumn<AnswerRow>[]>(() => {
    const result = this.rows();
    if (!result) return [];
    return result.columns.map((column, at) => {
      const figure = column.type === 'currency' || column.type === 'number';
      return {
        key: column.name,
        label: this.heading(column, result.entity),
        kind: figure ? 'number' : 'text',
        value: row => {
          const stored = row[column.name];
          return figure && stored !== null && stored !== '' ? Number(stored) : isDate(stored) ? stored : this.text(column, row);
        },
        written: row => this.text(column, row),
        link: row => (at === 0 && result.entity ? address(result.entity, row['id']) : column.target ? address(column.target, row[column.name]) : null),
      } satisfies DataColumn<AnswerRow>;
    });
  });

  protected readonly facts = computed(() => {
    const one = this.record();
    if (!one) return [];
    const type = this.typeOf(one.id);
    return filledFields(one.row).slice(0, MOST_FIELDS)
      .map(name => ({ name, label: this.fields.of(type, name), text: this.valueOf(one.row, name, type) }))
      .filter(({ text }) => text);
  });

  /** The type of the record with this id, as the action that read it named it. */
  protected typeOf(id: string): string {
    const args = this.calls().map(call => call.arguments as { entity?: unknown; record_id?: unknown } | null);
    const entity = args.find(one => one?.record_id === id)?.entity;
    return typeof entity === 'string' ? entity : '';
  }

  protected text({ name, type, target }: AnswerColumn, row: AnswerRow): string {
    return this.valueOf(row, name, this.rows()?.entity ?? '', { type, target });
  }

  private valueOf(row: AnswerRow, name: string, entity: string, told: { type: string; target: string | null } = { type: '', target: null }): string {
    const linked = linkedName(row, name);
    if (linked) return linked;
    const field = entity ? this.fields.field(entity, name) : undefined;
    const known = field ? fieldShape(field) : { name };
    const type = told.type && told.type !== 'text' ? told.type : known.type ?? told.type;
    return this.words.of(row[name], { ...known, type, target: told.target ?? known.target }, row);
  }

  /** A heading somebody wrote; one made from the column's own name gives way to the field's label. */
  private heading({ name, label }: AnswerColumn, entity: string | null): string {
    if (label && label !== name && label !== name.replaceAll('_', ' ')) return label;
    return entity ? this.fields.of(entity, name) : humanise(name);
  }
}

function address(entity: string, id: unknown): string | null {
  return typeof id === 'string' && id ? `/xrm/entity/${entity}/form?id=${id}` : null;
}
