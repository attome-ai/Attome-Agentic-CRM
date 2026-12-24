import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { FieldText } from '@attome/xrm/core/entity/data';

/** `attome_api::approval_process::ChangedAttribute`: one field a request would change. */
export interface ChangedAttribute {
  attribute: string;
  /** What the field is called, in the reader's language. */
  label?: string | null;
  /** The field's type, such as `date`. */
  field_type?: string | null;
  from: unknown;
  to: unknown;
  /** The values in words, when they are stored as a code or an id. */
  from_text?: string | null;
  to_text?: string | null;
}

/** What a change's field is called. */
export function changeLabel(change: ChangedAttribute): string {
  if (change.label) return change.label;
  const words = change.attribute.replace(/_(?:id|ref)$/, '').replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a request would change: each field with its value now and after. */
@Component({
  selector: 'xrm-change-table',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ 'approvalRequest.attribute' | translate }}</th>
            <th scope="col">{{ 'approvalRequest.from' | translate }}</th>
            <th scope="col">{{ 'approvalRequest.to' | translate }}</th>
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.name) {
            <tr [attr.data-attribute]="row.name">
              <td>{{ row.label }}</td>
              <td class="cell-muted" data-testid="change-from" dir="auto">{{ row.from }}</td>
              <td data-testid="change-to" dir="auto"><strong>{{ row.to }}</strong></td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: ':host { display: block; min-inline-size: 0; }',
})
export class ChangeTableComponent {
  private readonly lang = inject(LangService);
  private readonly values = inject(FieldText);

  readonly changes = input.required<readonly ChangedAttribute[]>();

  readonly rows = computed(() => this.changes().map(change => ({
    name: change.attribute,
    label: changeLabel(change),
    from: this.shown(change, change.from, change.from_text),
    to: this.shown(change, change.to, change.to_text),
  })));

  private shown(change: ChangedAttribute, value: unknown, words: string | null | undefined): string {
    if (words) return words;
    if (value === null || value === undefined || value === '') return '—';
    // A record without a name here is one the reader may not open.
    if (change.field_type === 'lookup') return this.lang.translate('names.record');
    return this.values.of(value, { name: change.attribute, type: change.field_type }) || '—';
  }
}
