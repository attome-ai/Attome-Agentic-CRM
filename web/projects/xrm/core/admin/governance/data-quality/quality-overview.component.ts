import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { LocalFormat, TranslatePipe, addDays } from '@attome/base';
import { CellDirective, type DataColumn, DataTableComponent, MessageComponent, StatusComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';

import { DIMENSIONS, DataQualityService, type Dimension, PARTS, type QualityScore, STANDARD } from './data-quality.service';
import { QualityWords } from './quality-words';

/** How far back the line goes. */
const DAYS = 90;

interface TypeRow {
  entity: string;
  scores: Partial<Record<Dimension, QualityScore>>;
  /** The overall score it should reach. */
  wanted: number;
  below: boolean;
  /** When the newest of its scores was worked out. */
  measured: string;
}

/**
 * The scores: of all record types with the weakest first, or of one type
 * with what each part means and its line over the last three months.
 */
@Component({
  selector: 'xrm-quality-overview',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CellDirective, DashboardChartComponent, DataTableComponent, MessageComponent, NgTemplateOutlet, StatusComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (figures().length) {
      <div class="figures" role="group" [attr.aria-label]="'dataQuality.tab.overview' | translate">
        @for (one of figures(); track one.key) {
          @if (type()) {
            <button type="button" class="figure" [attr.data-figure]="one.key" [attr.aria-pressed]="one.key === chosen()" [disabled]="!one.measured" (click)="chosen.set(one.key)">
              <ng-container [ngTemplateOutlet]="figure" [ngTemplateOutletContext]="{ $implicit: one }" /></button>
          } @else {
            <div class="figure" [attr.data-figure]="one.key"><ng-container [ngTemplateOutlet]="figure" [ngTemplateOutletContext]="{ $implicit: one }" /></div>
          }
        }
      </div>
    }
    @if (type(); as name) {
      @if (rows()?.length) {
        <article class="card" data-trend>
          <h2>{{ 'dataQuality.trend' | translate: { part: words.dimension(chosen()) } }}</h2>
          @if (history.problem()) { <base-message kind="error" [text]="history.error()" (retry)="reload()" /> }
          @else if (line(); as drawn) {
            <attome-dashboard-chart kind="line" unit="percent" [title]="words.dimension(chosen())" [categories]="drawn.categories" [series]="drawn.series"
                                    [threshold]="chosen() === 'overall' ? rows()![0].wanted : null" />
          } @else if (history.value()) { <p class="muted">{{ 'dataQuality.trendLater' | translate }}</p> }
          @else { <base-message kind="loading" [rows]="4" /> }
        </article>
      } @else if (scores.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
      @else if (!rows()) { <base-message kind="loading" /> }
      @else { <div class="card"><base-message kind="empty" icon="las la-chart-line" [heading]="'dataQuality.noneOf' | translate: { type: words.type(name) }" [text]="'dataQuality.noneText' | translate" /></div> }
    } @else {
      <base-data-table testId="quality-scores" rowKey="entity" sort="overall" [columns]="columns()" [rows]="rows()" [error]="scores.error()" (retry)="reload()"
                       [label]="'dataQuality.tab.overview' | translate" [emptyHeading]="'dataQuality.none' | translate" [emptyText]="'dataQuality.noneText' | translate">
        <ng-template [baseCell]="rows()" column="overall" let-row>
          <span class="cell-body">
            @if (row.below) { <base-status tone="warning" [label]="overall(row)" /> } @else { <span>{{ overall(row) }}</span> }
            <span class="cell-muted">{{ 'dataQuality.wanted' | translate: { score: words.score(row.wanted) } }}</span>
          </span>
        </ng-template>
      </base-data-table>
    }
    <ng-template #figure let-one>
      <span class="figure-name">{{ one.name }}</span><span class="figure-value">{{ one.value }}</span><span class="figure-note">{{ one.note }}</span>
    </ng-template>
  `,
  styles: 'attome-dashboard-chart { display: block; block-size: 16rem; }',
})
export class QualityOverviewComponent {
  private readonly service = inject(DataQualityService);
  private readonly format = inject(LocalFormat);
  protected readonly words = inject(QualityWords);

  /** The only record type to show; all of them without one. */
  readonly type = input.required<string | null>();

  private readonly turn = signal(0);
  protected readonly scores = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () => this.service.scores(this.type()));
  protected readonly targets = answerTo(() => `${this.type() ?? ''} ${this.turn()}`, () => this.service.targets(this.type()));
  /** The part whose line is drawn. */
  protected readonly chosen = linkedSignal<string | null, Dimension>({ source: this.type, computation: () => 'overall' });
  protected readonly history = answerTo(
    () => { const [type, part, turn] = [this.type(), this.chosen(), this.turn()]; return type ? `${type} ${part} ${turn}` : null; },
    () => this.service.history(this.type()!, this.chosen(), DAYS));

  protected readonly rows = computed<TypeRow[] | null>(() => {
    const type = this.type();
    const scores = this.scores.value()?.filter(score => !type || score.entity_logicalname === type);
    // Without the targets a type would seem to reach the standard one; without its scores, to have none.
    if (!scores || (!scores.length && this.scores.loading()) || (!this.targets.value() && !this.targets.problem())) return null;
    const wanted = new Map((this.targets.value() ?? []).map(target => [target.entity, target.threshold]));
    const types = new Map<string, TypeRow>();
    for (const score of scores) {
      const row = types.get(score.entity_logicalname)
        ?? { entity: score.entity_logicalname, scores: {}, wanted: wanted.get(score.entity_logicalname) ?? STANDARD.threshold, below: false, measured: score.computed_at };
      row.scores[score.dimension as Dimension] = score;
      if (score.computed_at > row.measured) row.measured = score.computed_at;
      types.set(row.entity, row);
    }
    return [...types.values()].map(row => ({ ...row, below: (row.scores.overall?.score ?? 100) < row.wanted }));
  });

  protected readonly figures = computed(() => {
    const rows = this.rows();
    if (!rows?.length) return [];
    return DIMENSIONS.map(key => {
      const found = rows.flatMap(row => row.scores[key] ?? []);
      const mean = found.length ? found.reduce((sum, one) => sum + one.score, 0) / found.length : null;
      return { key, measured: mean !== null, name: this.words.dimension(key), value: mean === null ? '—' : this.words.score(mean), note: this.type() ? this.meaning(key, rows[0]) : this.spread(key, rows, found.length) };
    });
  });

  protected readonly columns = computed<DataColumn<TypeRow>[]>(() => [
    { key: 'entity', label: this.words.say('type'), value: row => this.words.type(row.entity), link: row => `/xrm/admin/data/quality?type=${row.entity}` },
    { key: 'overall', label: this.words.dimension('overall'), kind: 'number', value: row => row.scores.overall?.score },
    ...PARTS.map((key): DataColumn<TypeRow> => ({
      key, label: this.words.dimension(key), kind: 'number', wideOnly: true, value: row => row.scores[key]?.score, written: row => this.words.score(row.scores[key]!.score),
    })),
    { key: 'measured', label: this.words.say('measured'), kind: 'ago', wideOnly: true },
  ]);

  /** A score holds until the next one: days on which nothing was measured carry the last on. */
  protected readonly line = computed<{ categories: ChartCategory[]; series: ChartSeries[] } | null>(() => {
    const scores = new Map((this.history.value() ?? []).map(one => [one.period, one.score]));
    const today = this.format.today();
    const first = [...scores.keys()].sort().at(0);
    if (!first || first >= today) return null;
    const categories: ChartCategory[] = [];
    const points: ChartSeries['points'] = [];
    let score = 0;
    for (let day = first; day <= today; day = addDays(day, 1)) {
      score = scores.get(day) ?? score;
      if (day <= addDays(today, -DAYS)) continue;
      const label = this.format.day(day);
      categories.push({ trackKey: day, label, short: this.format.shortDay(day), date: day, scale: true });
      points.push({ trackKey: day, label, value: Math.round(score * 10) / 10, key: null });
    }
    return { categories, series: [{ trackKey: 'score', name: this.words.dimension(this.chosen()), color: chartColor(0), points }] };
  });

  protected overall(row: TypeRow): string { const score = row.scores.overall?.score; return score === undefined ? '—' : this.words.score(score); }
  protected reload(): void { this.turn.update(turn => turn + 1); }

  /** Over all record types: how many reach their target, or were measured for this part. */
  private spread(key: Dimension, rows: readonly TypeRow[], measured: number): string {
    return key === 'overall' ? this.words.count('note.below', rows.filter(row => row.below).length) : this.words.count('note.types', measured);
  }

  /** For one record type: what the score counts. */
  private meaning(key: Dimension, row: TypeRow): string {
    const score = row.scores[key];
    const { words, format } = this;
    if (key === 'overall') return words.say('wanted', { score: words.score(row.wanted) });
    if (!score?.sample_size) return words.say(`note.no.${key}`);
    if (key === 'uniqueness') return words.count('note.twice', score.fail_count);
    if (key === 'timeliness') return words.count('note.old', score.fail_count);
    return words.say(`note.${key}`, { done: format.number(score.pass_count), count: score.sample_size, n: format.number(score.sample_size) });
  }
}
