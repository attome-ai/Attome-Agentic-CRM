import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import { AdminService, type AutoValueRule } from '@attome/xrm/core/admin/data';
import { renderFormat } from './number-format';

/** The fields that number a new record by themselves, with the number that comes next. Only to read: the rules ship with the app. */
@Component({
  selector: 'xrm-numbers-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    <p class="muted">{{ 'recordType.numbers.hint' | translate }}</p>
    <base-data-table [columns]="columns()" [rows]="rules()" [error]="error()" [label]="'recordType.tabs.numbers' | translate" testId="numbers"
                     [emptyHeading]="'recordType.numbers.none' | translate" (retry)="load(entity())" />
  `,
})
export class NumbersPanelComponent {
  private readonly svc = inject(AdminService);
  private readonly lang = inject(LangService);

  /** The record type's API name. */
  readonly entity = input.required<string>();
  readonly fields = input<readonly { name: string; label: string }[]>([]);

  readonly rules = signal<AutoValueRule[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly columns = computed<DataColumn<AutoValueRule>[]>(() => [
    { key: 'attribute_logicalname', label: this.lang.translate('recordType.fields.name'),
      value: rule => this.fields().find(field => field.name === rule.attribute_logicalname)?.label ?? rule.attribute_logicalname },
    { key: 'next', label: this.lang.translate('recordType.numbers.next'), value: rule => renderFormat(rule.format, rule.next_value, new Date()), kind: 'code' },
    { key: 'format', label: this.lang.translate('recordType.numbers.pattern'), kind: 'code', wideOnly: true },
    { key: 'reset_scope', label: this.lang.translate('recordType.numbers.restarts'), value: rule => this.lang.translate(`recordType.numbers.reset.${rule.reset_scope}`) },
  ]);

  constructor() {
    effect(() => {
      const entity = this.entity();
      untracked(() => this.load(entity));
    });
  }

  load(entity: string): void {
    this.error.set(null);
    this.svc.listAutoValues(entity).subscribe({
      next: rules => this.rules.set(rules),
      error: (e: ApiError) => this.error.set(this.lang.errorText(e)),
    });
  }
}
