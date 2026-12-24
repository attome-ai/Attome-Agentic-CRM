import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { FieldText, type FieldShape } from '@attome/xrm/core/entity/data';

/** A column of a query's result: what it is called, and what its values are. */
export interface ResultColumn {
  name: string;
  label: string;
  shape: FieldShape;
  /** Says a value in words of its own, such as the month a group stands for. */
  say?: (value: unknown) => string;
}
interface ResultRow { at: number; values: Readonly<Record<string, unknown>> }

/** The rows a query gives, with every value the way a person reads it. */
@Component({
  selector: 'xrm-result-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent],
  template: `<base-data-table [columns]="shown()" [rows]="kept()" rowKey="at" [searchable]="false" [label]="label()" [emptyHeading]="emptyHeading()" [testId]="testId()" />`,
  styles: ':host { display: contents; }',
})
export class ResultTableComponent {
  private readonly text = inject(FieldText);

  readonly label = input.required<string>();
  readonly columns = input.required<readonly ResultColumn[]>();
  readonly rows = input.required<readonly Readonly<Record<string, unknown>>[]>();
  readonly emptyHeading = input('');
  readonly testId = input('');

  protected readonly kept = computed<ResultRow[]>(() => this.rows().map((values, at) => ({ at, values })));
  protected readonly shown = computed<DataColumn<ResultRow>[]>(() => this.columns().map(({ name, label, shape, say }) => ({
    key: name, label, sortable: false,
    kind: shape.type === 'number' || shape.type === 'currency' ? 'number' : 'text',
    value: row => (say ? say(row.values[name]) : this.text.of(row.values[name], shape, row.values)),
  })));
}
