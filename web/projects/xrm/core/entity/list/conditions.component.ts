import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ComboComponent, ComboOption } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { targetOf } from '@attome/xrm/core/entity/data';
import { RecordPickerComponent } from '@attome/xrm/core/entity/pickers';
import { ListCondition, MAX_CONDITIONS, choicesOf, conditionKind, needsNoValue, newCondition, operatorsOf } from '@attome/xrm/core/entity/shared';
import { ConditionWords } from './condition-words';

interface Row { key: number; condition: ListCondition }

/**
 * Conditions on the fields of a record type, one under another: which field,
 * how it is compared, with what. `<xrm-conditions [fields]="fields()"
 * [(conditions)]="conditions" />` wherever a page narrows records.
 */
@Component({
  selector: 'xrm-conditions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, NgTemplateOutlet, RecordPickerComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @for (row of rows(); track row.key) {
      @let field = fieldOf(row);
      @let condition = row.condition;
      <fieldset data-testid="filter-condition" [attr.data-field]="condition.field">
        <legend dir="auto">{{ words.of(condition, field).name }}</legend>
        <button type="button" class="icon-btn icon-btn-small" data-remove (click)="remove(row)"
                [attr.aria-label]="'recordList.filter.remove' | translate: { field: words.of(condition, field).name }">
          <i class="las la-times" aria-hidden="true"></i>
        </button>
        @if (condition.saved || !field) {
          <p dir="auto">{{ words.of(condition, field).text }}</p>
        } @else {
          @let kind = kindOf(field);
          @if (kind === 'yes-no') {
            <div class="seg" role="group">
              @for (answer of [true, false]; track answer) {
                <button type="button" [attr.aria-pressed]="condition.value === answer" (click)="change(row, { value: answer })">
                  {{ (answer ? 'ui.yes' : 'ui.no') | translate }}
                </button>
              }
            </div>
          } @else {
            <select data-operator [attr.aria-label]="'recordList.filter.operator' | translate" (change)="compare(row, $event)">
              @for (operator of operators(field); track operator) {
                <option [value]="operator" [selected]="operator === condition.operator">{{ 'recordList.filter.op.' + operator | translate }}</option>
              }
            </select>
          }
          @if (kind !== 'yes-no' && !withoutValue(condition)) {
            @switch (kind) {
              @case ('choice') { <ng-container [ngTemplateOutlet]="picks" [ngTemplateOutletContext]="{ row, field }" /> }
              @case ('choices') { <ng-container [ngTemplateOutlet]="picks" [ngTemplateOutletContext]="{ row, field }" /> }
              @case ('record') {
                <xrm-record-picker [entity]="target(field)" [value]="$any(condition.value) ?? null" [label]="'recordList.filter.value' | translate"
                                   (valueChange)="change(row, { value: $event })" />
              }
              @default {
                <div class="values">
                  <input [type]="boxType(kind)" step="any" data-value [value]="condition.value ?? ''"
                         [attr.aria-label]="(condition.operator === 'between' ? 'recordList.filter.from' : 'recordList.filter.value') | translate"
                         (input)="change(row, { value: $any($event.target).value })" />
                  @if (condition.operator === 'between') {
                    <span aria-hidden="true">–</span>
                    <input [type]="boxType(kind)" step="any" data-value-to [value]="condition.valueTo ?? ''"
                           [attr.aria-label]="'recordList.filter.to' | translate" (input)="change(row, { valueTo: $any($event.target).value })" />
                  }
                </div>
              }
            }
          }
        }
      </fieldset>
    }
    @if (rows().length < most) {
      <!-- A fresh box after every field that was added. -->
      @for (turn of [added()]; track turn) {
        <div class="field">
          <span id="filter-add">{{ (rows().length ? 'recordList.filter.addAnother' : 'recordList.filter.add') | translate }}</span>
          <base-combo adds [options]="offered()" [label]="'recordList.filter.add' | translate" testId="filter-field"
                      [placeholder]="'recordList.filter.field' | translate" (chosen)="add($event)" />
        </div>
      }
    }
    <ng-template #picks let-row="row" let-field="field">
      <div class="picks">
        @for (choice of choices(field); track choice.value) {
          <label class="checkbox-row">
            <input type="checkbox" [value]="choice.value" [checked]="has(row, choice.value)" (change)="pick(row, choice.value)" />
            <span dir="auto">{{ choice.label }}</span>
          </label>
        }
      </div>
    </ng-template>
  `,
  styles: `
    fieldset { position: relative; display: grid; gap: .5rem; min-inline-size: 0; padding: .75rem; border: 1px solid var(--color-border); border-radius: var(--radius-card); }
    legend { float: inline-start; padding: 0; font-weight: 600; }
    fieldset > .icon-btn { position: absolute; inset-block-start: .625rem; inset-inline-end: .625rem; }
    select, .values > input { inline-size: 100%; }
    .values { display: flex; align-items: center; gap: .5rem; }
    .picks { display: grid; gap: .25rem; max-block-size: 14rem; overflow-y: auto; }
  `,
})
export class ConditionsComponent {
  private readonly lang = inject(LangService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly words = inject(ConditionWords);

  /** The fields that can be added. */
  readonly fields = input.required<readonly FieldSchema[]>();
  /** Every field there are words for, when that is more than can be added. */
  readonly known = input<readonly FieldSchema[] | null>(null);
  readonly conditions = model.required<readonly ListCondition[]>();

  readonly rows = signal<readonly Row[]>([]);
  protected readonly added = signal(0);
  protected readonly most = MAX_CONDITIONS;
  protected readonly kindOf = conditionKind;
  private nextKey = 1;
  private own: readonly ListCondition[] | null = null;

  protected readonly offered = computed<ComboOption[]>(() =>
    this.fields().map(field => ({ value: field.name, label: field.display_name || field.name })));

  constructor() {
    effect(() => {
      const given = this.conditions();
      if (given === this.own) return;
      this.own = given;
      untracked(() => this.rows.set(given.map(condition => ({ key: this.nextKey++, condition }))));
    });
  }

  protected fieldOf(row: Row): FieldSchema | undefined { return (this.known() ?? this.fields()).find(field => field.name === row.condition.field); }
  protected withoutValue(condition: ListCondition): boolean { return needsNoValue(condition.operator); }
  protected target(field: FieldSchema): string { return targetOf(field) ?? ''; }
  protected choices(field: FieldSchema) { return choicesOf(field, this.lang.current()); }
  protected boxType(kind: string): string { return kind === 'number' ? 'number' : kind === 'text' ? 'text' : 'date'; }

  /** A link to records of no known type can only be there or not. */
  protected operators(field: FieldSchema): readonly string[] {
    const all = operatorsOf(field);
    return conditionKind(field) === 'record' && !targetOf(field) ? all.filter(needsNoValue) : all;
  }

  add(option: ComboOption | null): void {
    const field = this.fields().find(each => each.name === option?.value);
    if (!field) return;
    this.hold([...this.rows(), { key: this.nextKey++, condition: { ...newCondition(field), operator: this.operators(field)[0] } }]);
    this.added.update(turn => turn + 1);
    // On to what was added: how it is compared.
    setTimeout(() => {
      const last = [...this.host.nativeElement.querySelectorAll<HTMLElement>('fieldset')].at(-1);
      last?.querySelector<HTMLElement>('select, .seg button')?.focus();
    });
  }

  remove(row: Row): void { this.hold(this.rows().filter(each => each.key !== row.key)); }

  /** Another comparison keeps the value when it still fits. */
  compare(row: Row, event: Event): void {
    const operator = (event.target as HTMLSelectElement).value;
    this.change(row, needsNoValue(operator) ? { operator, value: undefined, valueTo: undefined } : { operator });
  }

  change(row: Row, change: Partial<ListCondition>): void {
    this.hold(this.rows().map(each => (each.key === row.key ? { ...each, condition: { ...each.condition, ...change } } : each)));
  }

  protected has(row: Row, choice: string): boolean {
    const { value } = row.condition;
    return Array.isArray(value) ? value.includes(choice) : value === choice;
  }

  protected pick(row: Row, choice: string): void {
    const { value } = row.condition;
    const now = Array.isArray(value) ? value.map(String) : value ? [String(value)] : [];
    this.change(row, { value: now.includes(choice) ? now.filter(each => each !== choice) : [...now, choice] });
  }

  private hold(rows: readonly Row[]): void {
    this.rows.set(rows);
    this.own = rows.map(row => row.condition);
    this.conditions.set(this.own);
  }
}
