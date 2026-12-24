import { ChangeDetectionStrategy, Component, computed, inject, input, model, output, signal } from '@angular/core';
import { LangService, TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import type { FieldSchema } from '@attome/xrm';
import { ConditionsComponent } from '@attome/xrm/core/entity/list';
import { conditionFields } from '@attome/xrm/core/entity/shared';
import { AddColumnComponent, BUILDER_FUNCS, type BuilderFunc, type ColumnField, DATE_BUCKETS, type DateBucket, QueryColumns } from '@attome/xrm/core/query/parts';
import { LAYOUTS, type ReportState, type Way, newQuestion, waysOf } from './report';

/** The groups of a report, and what each is called. */
const GROUPS = ['down', 'across'] as const;

/** What a report shows and which records it counts; every change shows in its result. */
@Component({
  selector: 'xrm-report-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddColumnComponent, ComboComponent, ConditionsComponent, TranslatePipe],
  template: `
    <section class="card field-stack">
      <h2>{{ 'reportBuilder.showAs' | translate }}</h2>
      <div class="seg" role="group" [attr.aria-label]="'reportBuilder.showAs' | translate">
        @for (one of layouts; track one) { <button type="button" [attr.data-layout]="one" [attr.aria-pressed]="state().layout === one" (click)="change({ layout: one })">{{ 'reportBuilder.layouts.' + one | translate }}</button> }
      </div>
      @if (state().layout === 'list') {
        @if (state().columns.length) {
          <ul class="chip-list" data-testid="report-columns">
            @for (name of state().columns; track name) {
              @let label = columnOf()(name).label;
              <li class="chip" [attr.data-column]="name"><span dir="auto">{{ label }}</span>
                <button type="button" class="chip-remove" [attr.aria-label]="'queryBuilder.takeOut' | translate: { name: label }" (click)="dropColumn(name)"><i class="las la-times" aria-hidden="true"></i></button></li>
            }
          </ul>
        }
        <xrm-add-column [fields]="fields()" [taken]="state().columns" (added)="addColumn($event)" />
      } @else {
        <div class="field"><label for="report-figure">{{ 'reportBuilder.figure' | translate }}</label>
          <select id="report-figure" (change)="measure($any($event.target).value)">
            @for (func of funcs; track func) { <option [value]="func" [selected]="func === state().figure.func">{{ 'reportBuilder.figures.' + func | translate }}</option> }
          </select>
          @if (state().figure.func !== 'count') {
            <select data-figure-field [attr.aria-label]="'reportBuilder.figureOf' | translate" (change)="change({ figure: { func: state().figure.func, field: $any($event.target).value } })">
              <option value="">{{ 'recordList.filter.add' | translate }}</option>
              @for (field of measurable(); track field.name) { <option [value]="field.name" [selected]="field.name === state().figure.field">{{ field.display_name || field.name }}</option> }
            </select>
          }
        </div>
        @for (group of groups; track group) {
          @if (group === 'down' || state().layout === 'cross') {
            <div class="field"><label [for]="'report-' + group">{{ 'reportBuilder.' + group | translate }}</label>
              <select [id]="'report-' + group" (change)="groupBy(group, $any($event.target).value)">
                <option value="">{{ 'recordList.filter.add' | translate }}</option>
                @for (field of usable(); track field.name) { <option [value]="field.name" [selected]="field.name === state()[group].field">{{ field.display_name || field.name }}</option> }
              </select>
              @if (isDay(state()[group].field)) {
                <select [attr.data-bucket]="group" [attr.aria-label]="'reportBuilder.by' | translate" (change)="by(group, $any($event.target).value)">
                  @for (bucket of buckets; track bucket) { <option [value]="bucket" [selected]="bucket === state()[group].bucket">{{ 'reportBuilder.buckets.' + bucket | translate }}</option> }
                </select>
              }
            </div>
          }
        }
      }
    </section>

    <section class="card field-stack">
      <h2>{{ 'queryBuilder.conditions' | translate }}</h2>
      <xrm-conditions [fields]="usable()" [known]="fields()" [conditions]="state().conditions" (conditionsChange)="change({ conditions: $event })" />
      @if (state().extraWhere) { <p class="muted">{{ 'queryBuilder.extraWhere' | translate }}</p> }
    </section>

    <section class="card field-stack" data-testid="report-questions">
      <h2>{{ 'reportBuilder.questions' | translate }}</h2>
      <p class="hint">{{ 'reportBuilder.questionsText' | translate }}</p>
      @if (state().questions.length) {
        <ul class="row-list">
          @for (one of state().questions; track one.name; let at = $index) {
            @let label = columnOf()(one.field).label;
            <li [attr.data-asked]="one.name">
              <span class="row-text">{{ label }}</span>
              <select [attr.aria-label]="'reportBuilder.askedAs' | translate: { field: label }" (change)="askAs(at, $any($event.target).value)">
                @for (way of waysFor(one.field); track way) { <option [value]="way" [selected]="way === one.way">{{ 'reportBuilder.ways.' + way | translate }}</option> }
              </select>
              <button type="button" class="icon-btn icon-btn-small" [attr.aria-label]="'reportBuilder.dropQuestion' | translate: { field: label }" (click)="dropQuestion(at)"><i class="las la-times" aria-hidden="true"></i></button>
            </li>
          }
        </ul>
      }
      <!-- A fresh box after every question that was added. -->
      @for (turn of [asked()]; track turn) {
        <base-combo adds testId="add-question" [options]="askable()" [label]="'reportBuilder.addQuestion' | translate" [placeholder]="'recordList.filter.field' | translate" (chosen)="ask($event)" />
      }
    </section>
  `,
  styles: `
    .seg { justify-self: start; }
    .field > select + select { margin-block-start: .25rem; }
    li > select { inline-size: auto; }
  `,
})
export class ReportSettingsComponent {
  private readonly lang = inject(LangService);
  private readonly columns = inject(QueryColumns);

  readonly state = model.required<ReportState>();
  readonly fields = input.required<readonly FieldSchema[]>();
  /** What a column is called; the page knows those of linked records as well. */
  readonly columnOf = input.required<(name: string) => ColumnField>();
  /** A column was added that belongs to a linked record. */
  readonly linked = output<ColumnField>();

  protected readonly layouts = LAYOUTS;
  protected readonly funcs = BUILDER_FUNCS;
  protected readonly buckets = DATE_BUCKETS;
  protected readonly groups = GROUPS;
  protected readonly asked = signal(0);
  protected readonly usable = computed(() => conditionFields(this.fields(), null, this.lang.intlLocale()));
  protected readonly measurable = computed(() => this.columns.measurable(this.state().figure.func, this.usable()));
  protected readonly askable = computed<ComboOption[]>(() => this.usable().filter(field => waysOf(field).length).map(field => ({ value: field.name, label: field.display_name || field.name })));

  protected change(change: Partial<ReportState>): void { this.state.set({ ...this.state(), ...change }); }

  protected addColumn(column: ColumnField): void {
    if (column.name.includes('.')) this.linked.emit(column);
    this.change({ columns: [...this.state().columns, column.name] });
  }
  protected dropColumn(name: string): void { this.change({ columns: this.state().columns.filter(one => one !== name) }); }

  /** Another figure keeps its field as long as it can be worked out from it. */
  protected measure(func: BuilderFunc): void {
    const { field } = this.state().figure;
    this.change({ figure: { func, field: func !== 'count' && this.columns.measurable(func, this.usable()).some(one => one.name === field) ? field : '' } });
  }

  /** Days are added up by month at first: one row for each day says little. */
  protected groupBy(which: (typeof GROUPS)[number], field: string): void { this.change({ [which]: { field, bucket: this.isDay(field) ? 'month' : '' } }); }
  protected by(which: (typeof GROUPS)[number], bucket: DateBucket): void { this.change({ [which]: { ...this.state()[which], bucket } }); }
  protected isDay(name: string): boolean { return this.columns.isDay(name, this.fields()); }

  protected waysFor(name: string): readonly Way[] { const field = this.fields().find(one => one.name === name); return field ? waysOf(field) : []; }
  protected ask(option: ComboOption | null): void {
    const field = this.fields().find(one => one.name === option?.value);
    if (!field) return;
    this.change({ questions: [...this.state().questions, newQuestion(field, this.state().questions)] });
    this.asked.update(turn => turn + 1);
  }
  protected askAs(at: number, way: Way): void {
    this.change({ questions: this.state().questions.map((one, i) => (i === at ? { ...one, way } : one)) });
  }
  protected dropQuestion(at: number): void { this.change({ questions: this.state().questions.filter((_, i) => i !== at) }); }
}
