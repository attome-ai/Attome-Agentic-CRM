import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import { ComboComponent, type ComboOption } from '@attome/base/ui';
import { OrderedChoiceComponent } from '@attome/xrm/canvas';
import type { DateBucket, MeasureFn } from '@attome/xrm/dashboard/data';

import { DashboardDesign } from './dashboard-design';
import { type Group, type Measure, without } from './dashboard-doc';
import { type WidgetField, countable, isAmount, isDay, isGroup } from './fields';
import { comparedFields, firstNumbers, ofAField, pairs } from './widget-kinds';

/** How a number can be worked out, in the order it is offered. */
const HOW: readonly MeasureFn[] = ['count', 'sum', 'avg', 'min', 'max', 'median', 'count_distinct'];
const STRETCHES: readonly DateBucket[] = ['day', 'week', 'month', 'quarter', 'year', 'hijri_month', 'hijri_year'];
const FEWEST_COMPARED = 2;
const MOST_COMPARED = 3;
/** What the numbers of a chart with axes stand for, by its type. */
const AXES: Readonly<Record<string, readonly string[]>> = {
  scatter_plot: ['across', 'up'], bubble_chart: ['across', 'up', 'size'], range_area_chart: ['from', 'to'], combo_chart: ['bars', 'line'],
};

/**
 * What a chart or a figure counts: records of which type, how each number is
 * worked out, and what the records are put together by.
 */
@Component({
  selector: 'xrm-widget-numbers',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, OrderedChoiceComponent, TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    <!-- A fresh box for every other choice. -->
    @for (chosen of [source()]; track chosen) {
      <div class="field"><label for="widget-type">{{ 'dashboardDesigner.recordsOf' | translate }}</label>
        <base-combo required inputId="widget-type" testId="widget-type" [options]="design.sources.typeOptions() ?? []" [loading]="!design.sources.typeOptions()"
                    [value]="source() || null" [text]="source() && design.sources.typeLabel(source())" (chosen)="countRecordsOf($event)" />
        @if (design.sources.types.error(); as words) { <span class="field-error">{{ words }}</span> }
      </div>
    }
    @if (source()) {
      @if (design.kind()?.fixed) {
        <label class="field"><span>{{ 'dashboardDesigner.valuesOf' | translate }}</span>
          <select required data-testid="widget-values" (change)="allOf($any($event.target).value)">
            <option value="" disabled [selected]="!values()">{{ 'dashboardDesigner.choose' | translate }}</option>
            @for (field of amounts(); track field.name) { <option [value]="field.name" [selected]="field.name === values()">{{ field.label }}</option> }
          </select>
        </label>
      } @else if (compares()) {
        <xrm-ordered-choice testId="widget-compared" [label]="'dashboardDesigner.compared' | translate" [adding]="'dashboardDesigner.addCompared' | translate"
                            [options]="compared().length < mostCompared ? amountOptions() : comparedOptions()" [chosen]="compared()"
                            [usual]="'dashboardDesigner.comparedHint' | translate" (changed)="compare($event)" />
      } @else {
        @for (measure of measures(); track $index; let at = $index) {
          <div class="number" role="group" [attr.data-number]="at" [attr.aria-label]="numberName(at)">
            <label class="field"><span>{{ numberName(at) }}</span>
              <select data-how (change)="setNumber(at, { aggregation: $any($event.target).value })">
                @for (how of waysOf(measure); track how) { <option [value]="how" [selected]="how === measure.aggregation">{{ 'dashboardDesigner.how.' + how | translate }}</option> }
              </select>
            </label>
            @if (ofAField(measure.aggregation)) {
              <select required data-field [attr.aria-label]="'dashboardDesigner.ofField' | translate" (change)="setNumber(at, { field: $any($event.target).value })">
                <option value="" disabled [selected]="!measure.field">{{ 'dashboardDesigner.choose' | translate }}</option>
                @for (field of fieldsFor(measure); track field.name) { <option [value]="field.name" [selected]="field.name === measure.field">{{ field.label }}</option> }
              </select>
            }
            @if (measures().length > least()) {
              <button type="button" class="btn-link" data-remove (click)="takeOut(at)">{{ 'dashboardDesigner.removeNumber' | translate }}</button>
            }
          </div>
        }
        @if (measures().length < most()) {
          <button type="button" class="btn-link add" data-testid="widget-add-number" (click)="addNumber()"><i class="las la-plus" aria-hidden="true"></i>{{ 'dashboardDesigner.addNumber' | translate }}</button>
        }
      }

      @if (design.kind()?.by; as by) {
        <label class="field"><span>{{ 'dashboardDesigner.groupBy.' + by | translate }}</span>
          <select required data-testid="widget-group" (change)="groupBy($any($event.target).value)">
            <option value="" disabled [selected]="!group()">{{ 'dashboardDesigner.choose' | translate }}</option>
            @for (field of groupable(); track field.name) { <option [value]="field.name" [selected]="field.name === group()?.field">{{ field.label }}</option> }
          </select>
        </label>
        @if (group(); as one) {
          @if (one.bucket && by !== 'day') {
            <label class="field"><span>{{ 'dashboardDesigner.onePer' | translate }}</span>
              <select data-testid="widget-stretch" (change)="setGroup({ bucket: $any($event.target).value })">
                @for (stretch of stretches; track stretch) { <option [value]="stretch" [selected]="stretch === one.bucket">{{ 'dashboardDesigner.stretch.' + stretch | translate }}</option> }
              </select>
            </label>
          }
          @if (inBands()) {
            <label class="field"><span>{{ 'dashboardDesigner.bandWidth' | translate }}</span>
              <input type="number" min="0" step="any" data-testid="widget-bands" [value]="one.bin_width ?? ''" (change)="setBands($any($event.target))" />
              <span class="hint">{{ (by === 'band' ? 'dashboardDesigner.bandHint' : 'dashboardDesigner.bandHintMay') | translate }}</span>
            </label>
          }
        }
        @if (design.kind()?.split; as split) {
          @if (group()) {
            <label class="field"><span>{{ 'dashboardDesigner.splitBy' | translate }}</span>
              <select data-testid="widget-split" [required]="split === 'must'" (change)="splitBy($any($event.target).value)">
                <option value="" [disabled]="split === 'must'" [selected]="!series()">{{ (split === 'must' ? 'dashboardDesigner.choose' : 'dashboardDesigner.notSplit') | translate }}</option>
                @for (field of splittable(); track field.name) { <option [value]="field.name" [selected]="field.name === series()">{{ field.label }}</option> }
              </select>
            </label>
          }
        }
      }
    }
  `,
  styles: `
    .number { display: grid; gap: .5rem; }
    .number > .btn-link, .add { justify-self: start; }
  `,
})
export class WidgetNumbersComponent {
  protected readonly design = inject(DashboardDesign);

  protected readonly ofAField = ofAField;
  protected readonly stretches = STRETCHES;
  protected readonly mostCompared = MOST_COMPARED;

  private readonly numbers = computed(() => this.design.widget()?.props.config.data ?? null);
  protected readonly source = computed(() => this.numbers()?.source ?? '');
  protected readonly measures = computed(() => this.numbers()?.measures ?? []);
  protected readonly group = computed(() => this.numbers()?.group ?? null);
  protected readonly series = computed(() => this.numbers()?.series ?? '');

  protected countRecordsOf(option: ComboOption | null): void {
    const [widget, kind] = [this.design.widget(), this.design.kind()];
    if (!option || !widget || !kind || option.value === this.source()) return;
    // The fields of another type are others: nothing of what was chosen by them still holds.
    this.design.change({
      config: { ...without(widget.props.config, 'data', 'drill_levels', 'drill_through'), data: { source: option.value, measures: firstNumbers(kind) } }, bindings: [],
    });
  }

  // ── The numbers ──────────────────────────────────────────────

  protected readonly least = computed(() => this.design.kind()?.numbers?.[0] ?? 1);
  protected readonly most = computed(() => this.design.kind()?.numbers?.[1] ?? 1);
  protected readonly amounts = computed(() => this.design.fields().filter(isAmount));
  protected readonly amountOptions = computed(() => this.amounts().map(({ name, label }) => ({ value: name, label })));

  protected numberName(at: number): string {
    const axis = AXES[this.design.kind()?.type ?? '']?.[at];
    return this.design.say(axis ? `axis.${axis}` : this.most() > 1 ? 'numberN' : 'number', { n: at + 1 });
  }
  /** One that is stored but not offered stays a choice. */
  protected waysOf({ aggregation }: Measure): readonly MeasureFn[] { return HOW.includes(aggregation) ? HOW : [...HOW, aggregation]; }
  protected fieldsFor({ aggregation }: Measure): WidgetField[] { return countable(aggregation, this.design.fields()); }

  protected setNumber(at: number, change: Partial<Measure>): void {
    this.setMeasures(this.measures().map((one, n) => {
      if (n !== at) return one;
      const { aggregation, field, ...rest } = { ...one, ...change };
      const suits = countable(aggregation, this.design.fields()).some(({ name }) => name === field);
      return { ...rest, aggregation, ...(suits ? { field } : {}) };
    }));
  }
  protected addNumber(): void { this.setMeasures([...this.measures(), { aggregation: 'sum' }]); }
  protected takeOut(at: number): void { this.setMeasures(this.measures().filter((_, n) => n !== at)); }

  private setMeasures(measures: Measure[]): void {
    const numbers = this.numbers();
    if (numbers) this.design.setNumbers({ ...numbers, measures });
  }

  /** The field all of a fixed set of numbers is worked out from. */
  protected readonly values = computed(() => this.measures().at(0)?.field ?? '');
  protected allOf(field: string): void { this.setMeasures((this.design.kind()?.fixed ?? []).map(aggregation => ({ aggregation, field }))); }

  // Fields that are compared come in pairs; the first one waits for the second.
  protected readonly compares = computed(() => this.design.kind()?.type === 'correlation_matrix');
  protected readonly compared = computed(() => comparedFields(this.measures()));
  protected readonly comparedOptions = computed(() => this.amountOptions().filter(({ value }) => this.compared().includes(value)));
  protected compare(fields: readonly string[]): void {
    this.setMeasures(fields.length < FEWEST_COMPARED ? fields.map((field): Measure => ({ aggregation: 'corr', field })) : pairs(fields));
  }

  // ── What they are put together by ────────────────────────────

  protected readonly groupable = computed(() => {
    const by = this.design.kind()?.by;
    return this.design.fields().filter(by === 'band' ? isAmount : by === 'field' ? isGroup : isDay);
  });
  protected readonly splittable = computed(() => this.design.fields().filter(field => isGroup(field) && field.name !== this.group()?.field));
  protected readonly inBands = computed(() => this.design.kind()?.by !== 'day' && this.groupable().some(field => field.name === this.group()?.field && isAmount(field)));

  protected groupBy(name: string): void {
    const field = this.design.fields().find(one => one.name === name);
    const by = this.design.kind()?.by;
    if (!field) return;
    const group: Group = {
      field: name,
      ...(isDay(field) ? { bucket: by === 'day' ? 'day' : this.group()?.bucket ?? 'month' } : {}),
      ...(by === 'band' ? { bin_width: this.usualBand(name) } : {}),
    };
    this.regroup(group);
  }
  protected setGroup(change: Partial<Group>): void {
    const group = this.group();
    if (group) this.regroup({ ...group, ...change });
  }

  protected setBands(box: HTMLInputElement): void {
    const [group, wide] = [this.group(), box.valueAsNumber];
    if (!group) return;
    if (wide > 0) this.regroup({ ...group, bin_width: wide });
    // A chart of bands has none without a width; another one shows each value by itself.
    else if (this.design.kind()?.by === 'band') box.value = String(group.bin_width ?? '');
    else this.regroup(without(group, 'bin_width'));
  }
  /** A guess to begin with: amounts of money are larger than other numbers. */
  private usualBand(field: string): number { return this.design.schema()?.fields.find(({ name }) => name === field)?.field_type === 'currency' ? 1000 : 10; }

  protected splitBy(series: string): void {
    const numbers = this.numbers();
    if (numbers) this.design.setNumbers(series ? { ...numbers, series } : without(numbers, 'series'));
  }

  private regroup(group: Group): void {
    const numbers = this.numbers();
    if (!numbers) return;
    const next = { ...numbers, group };
    this.design.setNumbers(next.series === group.field ? without(next, 'series') : next);
  }
}
