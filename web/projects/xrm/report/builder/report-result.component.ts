import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LangService, TranslatePipe, compareText } from '@attome/base';
import type { FieldSchema } from '@attome/xrm';
import { FieldText } from '@attome/xrm/core/entity/data';
import { choicesOf, conditionKind } from '@attome/xrm/core/entity/shared';
import { type ColumnField, QueryColumns, type ResultColumn, ResultTableComponent, aliasesOf } from '@attome/xrm/core/query/parts';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';
import { type Line, type ReportState, crossTable, numberOf } from './report';
import type { RunAnswer } from './reports.service';

const CHARTS = ['bar', 'line', 'area', 'donut', 'funnel'] as const;
type Chart = (typeof CHARTS)[number];
/** The charts that can show several figures beside each other. */
const OF_SEVERAL: readonly Chart[] = ['bar', 'line', 'area'];
/** There are eight colours that can be told apart. */
const MOST_COLOURS = 8;

interface Named extends Line { label: string }
interface Figures { corner: string; figure: string; rows: Named[]; columns: Named[]; at(row: string | null, column: string | null): unknown; shape: ResultColumn['shape'] }

/** What a report found: its records in a list, or its figures as a chart and a table with their totals. */
@Component({
  selector: 'xrm-report-result',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DashboardChartComponent, ResultTableComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (figures(); as found) {
      @if (found.rows.length) {
        @if (charts().length) {
          <section class="card" data-testid="report-chart">
            <div class="section-header"><h2>{{ found.figure }}</h2>
              <label class="inline-field"><span>{{ 'reportBuilder.chart' | translate }}</span>
                <select data-chart (change)="charted.emit($any($event.target).value)">
                  <option value="none">{{ 'reportBuilder.noChart' | translate }}</option>
                  @for (kind of charts(); track kind) { <option [value]="kind" [selected]="kind === drawn()">{{ 'reportBuilder.charts.' + kind | translate }}</option> }
                </select>
              </label>
            </div>
            @if (drawn(); as kind) { <attome-dashboard-chart [kind]="kind" [title]="found.figure" [categories]="chart().categories" [series]="chart().series" [interactive]="false" /> }
          </section>
        }
        <div class="table-wrap">
          <table class="keeps-first" data-testid="report-figures">
            <caption class="visually-hidden">{{ found.figure }}</caption>
            <thead><tr>
              <th scope="col">{{ found.corner }}</th>
              @for (column of found.columns; track column.key) { <th scope="col" class="num">{{ column.label }}</th> }
              <th scope="col" class="num">{{ found.columns.length ? ('reportBuilder.total' | translate) : found.figure }}</th>
            </tr></thead>
            <tbody>
              @for (row of found.rows; track row.key) {
                <tr [attr.data-row]="row.key">
                  <th scope="row" dir="auto">{{ row.label }}</th>
                  @for (column of found.columns; track column.key) { <td class="num">{{ written(found.at(row.key, column.key)) }}</td> }
                  <td class="num">{{ written(found.at(row.key, null)) }}</td>
                </tr>
              }
            </tbody>
            <tfoot><tr data-testid="report-total">
              <th scope="row">{{ 'reportBuilder.' + (state()!.figure.func === 'count' || state()!.figure.func === 'sum' ? 'total' : 'overall') | translate }}</th>
              @for (column of found.columns; track column.key) { <td class="num">{{ written(found.at(null, column.key)) }}</td> }
              <td class="num">{{ written(found.at(null, null)) }}</td>
            </tr></tfoot>
          </table>
        </div>
      } @else { <p class="muted" role="status" data-testid="report-empty">{{ 'queryBuilder.noRows' | translate }}</p> }
    } @else {
      <xrm-result-table testId="report-rows" [columns]="listed()" [rows]="rows()" [label]="'queryBuilder.result' | translate" [emptyHeading]="'queryBuilder.noRows' | translate" />
      @if (answer().next_cursor) { <p class="muted" role="status">{{ 'queryBuilder.first' | translate: { n: rows().length } }}</p> }
    }
  `,
  styles: 'attome-dashboard-chart { display: block; block-size: 18rem; margin-block-start: .75rem; }',
})
export class ReportResultComponent {
  private readonly lang = inject(LangService);
  private readonly text = inject(FieldText);
  private readonly columns = inject(QueryColumns);

  readonly answer = input.required<RunAnswer>();
  /** The report as it was when it was run; null for one the page can only run. */
  readonly state = input.required<ReportState | null>();
  /** The columns of a report the page can only run. */
  readonly plain = input<readonly ResultColumn[]>([]);
  readonly fields = input.required<readonly FieldSchema[]>();
  readonly columnOf = input.required<(name: string) => ColumnField>();
  /** The chart somebody chose; without one it is what suits the figures. */
  readonly chosen = input<string>();
  readonly charted = output<string>();

  protected readonly rows = computed(() => this.answer().items ?? (this.answer().groups ?? []).filter(group => !group.rolled_up?.length).map(({ keys, values }) => ({ ...keys, ...values })));
  protected readonly listed = computed<readonly ResultColumn[]>(() => this.state()?.columns.map(name => this.columnOf()(name)) ?? this.plain());

  protected readonly figures = computed<Figures | null>(() => {
    const state = this.state();
    const { groups } = this.answer();
    if (!state || state.layout === 'list' || !groups) return null;
    const across = state.layout === 'cross' ? state.across : null;
    const [down, ...more] = this.columns.totals(across ? [state.down, across] : [state.down], [state.figure], this.columnOf());
    const figure = more[more.length - 1];
    const table = crossTable(groups, aliasesOf([state.figure])[0], state.down.field, across?.field);
    return {
      corner: down.label, figure: figure.label, shape: figure.shape, at: table.at,
      rows: this.ordered(table.rows, down, !!state.down.bucket, key => numberOf(table.at(key, null))),
      columns: across ? this.ordered(table.columns, more[0], !!across.bucket, key => numberOf(table.at(null, key))) : [],
    };
  });

  protected readonly charts = computed<readonly Chart[]>(() => {
    const found = this.figures();
    if (!found || found.columns.length > MOST_COLOURS || !found.rows.some(row => numberOf(found.at(row.key, null)) !== null)) return [];
    return found.columns.length ? OF_SEVERAL : CHARTS.filter(kind => kind !== 'donut' || found.rows.length <= MOST_COLOURS);
  });
  /** Figures over time make a line, others are compared by bars. */
  protected readonly drawn = computed<Chart | null>(() => {
    const chosen = this.chosen();
    if (chosen === 'none') return null;
    return this.charts().find(kind => kind === chosen) ?? (this.state()?.down.bucket ? 'line' : 'bar');
  });
  protected readonly chart = computed<{ categories: ChartCategory[]; series: ChartSeries[] }>(() => {
    const found = this.figures();
    if (!found) return { categories: [], series: [] };
    const several = found.columns.length > 0;
    return {
      categories: found.rows.map(({ key, label }) => ({ trackKey: `row:${key}`, label })),
      series: (several ? found.columns : [{ key: '', label: found.figure }]).map((column, i) => ({
        trackKey: `column:${column.key}`, name: column.label, color: chartColor(i),
        points: found.rows.map(row => {
          const value = numberOf(found.at(row.key, several ? column.key : null));
          return value === null ? null : { trackKey: `${column.key}:${row.key}`, label: row.label, value, key: null };
        }),
      })),
    };
  });

  protected written(value: unknown): string { return this.text.of(value, this.figures()?.shape ?? { name: '' }) || '\u2014'; }

  /** Days and numbers in their own order, choices as they are set up, everything else from the largest figure down. */
  private ordered(lines: readonly Line[], { name, shape, say }: ResultColumn, periods: boolean, figure: (key: string) => number | null): Named[] {
    const field = this.fields().find(one => one.name === name);
    const kind = field && conditionKind(field);
    const choices = field && kind === 'choice' ? choicesOf(field).map(one => one.value) : [];
    const named = lines.map(line => ({ ...line, label: (say ? say(line.raw) : this.text.of(line.raw, shape)) || this.lang.translate('reportBuilder.empty') }));
    return named.sort((a, b) => {
      if (!a.key || !b.key) return a.key ? -1 : 1;
      if (choices.length) return choices.indexOf(a.key) - choices.indexOf(b.key);
      if (kind === 'number') return Number(a.key) - Number(b.key);
      if (periods || kind === 'day' || kind === 'moment') return a.key.localeCompare(b.key);
      return (figure(b.key) ?? -Infinity) - (figure(a.key) ?? -Infinity) || compareText(a.label, b.label);
    });
  }
}
