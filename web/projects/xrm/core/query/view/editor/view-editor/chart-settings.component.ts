import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { TranslatePipe } from '@attome/base';
import {
  CHART_AGGREGATIONS, CHART_DATE_BUCKETS, CHART_MAX_SERIES, CHART_SORTS, CHART_TYPES, type ChartDraft, type ChartSeriesDraft, emptySeries,
} from './chart-metadata';

const SWITCHES = ['stacked', 'otherBucket', 'cumulative', 'percentOfTotal', 'showLegend'] as const;

/** What a chart shows: its categories, its figures, and how they are drawn. Every column is chosen by its name. */
@Component({
  selector: 'xrm-chart-settings',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  host: { class: 'field-stack' },
  template: `
    @let chart = draft();
    <div class="form-row-3">
      <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.type' | translate }}</span>
        <select data-setting="chartType" (change)="set({ chartType: $any($event.target).value })">
          @for (type of types; track type) { <option [value]="type" [selected]="type === chart.chartType">{{ 'queryAdmin.viewKind.chartType.' + type | translate }}</option> }
        </select>
      </label>
      <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.xField' | translate }}</span>
        <select data-setting="xField" (change)="set({ xField: $any($event.target).value })">
          <option value="">{{ 'recordList.filter.add' | translate }}</option>
          @for (column of offered(chart.xField); track column.name) { <option [value]="column.name" [selected]="column.name === chart.xField">{{ column.label }}</option> }
        </select>
      </label>
      <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.xBucket' | translate }}</span>
        <select data-setting="xBucket" (change)="set({ xBucket: $any($event.target).value })">
          <option value="">{{ 'queryAdmin.viewKind.chartSettings.none' | translate }}</option>
          @for (bucket of buckets; track bucket) { <option [value]="bucket" [selected]="bucket === chart.xBucket">{{ 'queryAdmin.viewKind.chartBucket.' + bucket | translate }}</option> }
        </select>
      </label>
      <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.groupBy' | translate }}</span>
        <select data-setting="groupByField" (change)="set({ groupByField: $any($event.target).value })">
          <option value="">{{ 'queryAdmin.viewKind.chartSettings.none' | translate }}</option>
          @for (column of offered(chart.groupByField); track column.name) { <option [value]="column.name" [selected]="column.name === chart.groupByField">{{ column.label }}</option> }
        </select>
      </label>
      <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.sort' | translate }}</span>
        <select data-setting="sort" (change)="set({ sort: $any($event.target).value })">
          <option value="">{{ 'queryAdmin.viewKind.chartSettings.usual' | translate }}</option>
          @for (sort of sorts; track sort) { <option [value]="sort" [selected]="sort === chart.sort">{{ 'queryAdmin.viewKind.chartSort.' + sort | translate }}</option> }
        </select>
      </label>
    </div>

    <div class="section-header"><h3>{{ 'queryAdmin.viewKind.chartSettings.series' | translate }}</h3><span class="muted">{{ 'queryAdmin.viewKind.chartSettings.seriesHelp' | translate }}</span></div>
    @for (series of chart.series; track $index; let i = $index) {
      <fieldset data-series>
        <legend>{{ 'queryAdmin.viewKind.chartSettings.seriesN' | translate: { n: i + 1 } }}</legend>
        <div class="form-row-3">
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.aggregation' | translate }}</span>
            <select (change)="setSeries(i, { aggregation: $any($event.target).value })">
              @for (way of aggregations; track way) { <option [value]="way" [selected]="way === series.aggregation">{{ 'queryAdmin.viewKind.chartAggregation.' + way | translate }}</option> }
            </select>
          </label>
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.seriesField' | translate }}</span>
            <select required data-series-field (change)="chooseColumn(i, $any($event.target).value)">
              <option value="">{{ 'recordList.filter.add' | translate }}</option>
              @for (column of offered(series.field); track column.name) { <option [value]="column.name" [selected]="column.name === series.field">{{ column.label }}</option> }
            </select>
          </label>
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.label' | translate }}</span>
            <input type="text" required dir="auto" data-series-label [value]="series.label" (input)="setSeries(i, { label: $any($event.target).value })" /></label>
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.labelAr' | translate }}</span>
            <input type="text" dir="rtl" [value]="series.labelAr" (input)="setSeries(i, { labelAr: $any($event.target).value })" /></label>
        </div>
        <div class="btn-row">
          <label class="checkbox-row"><input type="checkbox" role="switch" [checked]="!!series.color" (change)="setSeries(i, { color: $any($event.target).checked ? FIRST_COLOUR : '' })" />
            <span>{{ 'queryAdmin.viewKind.chartSettings.ownColor' | translate }}</span></label>
          @if (series.color) {
            <input type="color" [attr.aria-label]="'queryAdmin.viewKind.chartSettings.color' | translate" [value]="series.color" (input)="setSeries(i, { color: $any($event.target).value })" />
          }
          <button type="button" class="btn-text danger" (click)="remove(i)">{{ 'queryAdmin.viewKind.chartSettings.removeSeries' | translate }}</button>
        </div>
      </fieldset>
    }
    @if (chart.series.length < most) {
      <div><button type="button" class="btn btn-sm" data-testid="add-series" (click)="add()"><i class="las la-plus" aria-hidden="true"></i>{{ 'queryAdmin.viewKind.chartSettings.addSeries' | translate }}</button></div>
    }

    <details [open]="tuned()">
      <summary>{{ 'queryAdmin.viewKind.chartSettings.more' | translate }}</summary>
      <div class="field-stack more">
        <div class="form-row-3">
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.limit' | translate }}</span>
            <input type="number" min="1" max="366" step="1" [value]="chart.limit" (input)="set({ limit: $any($event.target).value })" />
            <span class="hint">{{ 'queryAdmin.viewKind.chartSettings.limitHelp' | translate }}</span></label>
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.movingAverage' | translate }}</span>
            <input type="number" min="2" max="90" step="1" [value]="chart.movingAverage" (input)="set({ movingAverage: $any($event.target).value })" />
            <span class="hint">{{ 'queryAdmin.viewKind.chartSettings.movingAverageHelp' | translate }}</span></label>
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.threshold' | translate }}</span>
            <input type="number" step="any" [value]="chart.thresholdValue" (input)="set({ thresholdValue: $any($event.target).value })" /></label>
          <label class="field"><span>{{ 'queryAdmin.viewKind.chartSettings.thresholdLabel' | translate }}</span>
            <input type="text" dir="auto" [value]="chart.thresholdLabel" (input)="set({ thresholdLabel: $any($event.target).value })" /></label>
        </div>
        @for (name of switches; track name) {
          <label class="checkbox-row"><input type="checkbox" role="switch" [checked]="chart[name]" (change)="turn(name, $any($event.target).checked)" />
            <span>{{ 'queryAdmin.viewKind.chartSettings.' + name | translate }}</span></label>
        }
      </div>
    </details>
  `,
  styles: '.more { margin-block-start: .75rem; }',
})
export class ChartSettingsComponent {
  readonly draft = model.required<ChartDraft>();
  /** What the query returns, by name. */
  readonly columns = input.required<readonly { name: string; label: string }[]>();

  protected readonly types = CHART_TYPES;
  protected readonly aggregations = CHART_AGGREGATIONS;
  protected readonly buckets = CHART_DATE_BUCKETS;
  protected readonly sorts = CHART_SORTS;
  protected readonly switches = SWITCHES;
  protected readonly most = CHART_MAX_SERIES;
  protected readonly FIRST_COLOUR = '#7c3aed';

  /** Whether one of the settings under "more" differs from the usual. */
  protected readonly tuned = computed(() => {
    const { limit, movingAverage, thresholdValue, stacked, otherBucket, cumulative, percentOfTotal, showLegend } = this.draft();
    return !!limit || !!movingAverage || !!thresholdValue || stacked || otherBucket || cumulative || percentOfTotal || !showLegend;
  });

  /** The columns to choose from; one that is chosen but no longer returned stays among them. */
  protected offered(chosen: string): readonly { name: string; label: string }[] {
    return !chosen || this.columns().some(column => column.name === chosen) ? this.columns() : [...this.columns(), { name: chosen, label: chosen }];
  }

  protected set(change: Partial<ChartDraft>): void { this.draft.update(draft => ({ ...draft, ...change })); }

  protected turn(name: (typeof SWITCHES)[number], on: boolean): void { this.set({ [name]: on }); }

  protected setSeries(at: number, change: Partial<ChartSeriesDraft>): void {
    this.set({ series: this.draft().series.map((series, i) => (i === at ? { ...series, ...change } : series)) });
  }

  /** A figure is called after its column until somebody names it. */
  protected chooseColumn(at: number, field: string): void {
    const { label } = this.draft().series[at];
    const name = (column: string) => this.columns().find(one => one.name === column)?.label ?? '';
    const named = label.trim() && label !== name(this.draft().series[at].field);
    this.setSeries(at, { field, ...(named ? {} : { label: name(field) }) });
  }

  protected add(): void { this.set({ series: [...this.draft().series, emptySeries()] }); }
  protected remove(at: number): void { this.set({ series: this.draft().series.filter((_, i) => i !== at) }); }
}
