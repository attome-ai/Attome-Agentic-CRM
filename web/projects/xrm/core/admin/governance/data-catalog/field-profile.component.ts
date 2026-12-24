import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent } from '@attome/base/ui';
import type { FieldProfile } from '@attome/xrm/core/admin/data';
import { FieldNames, FieldText, fieldShape } from '@attome/xrm/core/entity/data';
import { type ChartCategory, type ChartSeries, DashboardChartComponent, chartColor } from '@attome/xrm/dashboard/chart';

import { CatalogWords } from './catalog-words';

interface ValueRow { key: number; value: string; count: number; share: number }

/** The most shapes of a text shown. */
const SHAPES = 5;

/** What a field holds, as counted over its record type's records: its most common values, how its numbers are spread and how its texts are written. */
@Component({
  selector: 'xrm-field-profile',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DashboardChartComponent, DataTableComponent, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @if (!choices() && common()) {
      <h2>{{ 'dataCatalog.common' | translate }}</h2>
      @if (profile().masked) { <p class="notice" data-masked><i class="las la-info-circle" aria-hidden="true"></i>{{ 'dataCatalog.masked' | translate }}</p> }
      <base-data-table testId="catalog-values" rowKey="key" sort="-count" [columns]="columns()" [rows]="values()" [searchable]="false" [label]="'dataCatalog.common' | translate" />
    }
    @if (facts().length) {
      <article class="card" data-range>
        <h2>{{ 'dataCatalog.range' | translate }}</h2>
        <dl class="facts">@for (one of facts(); track one.key) { <dt>{{ 'dataCatalog.fact.' + one.key | translate }}</dt><dd>{{ one.value }}</dd> }</dl>
      </article>
    }
    @if (spread(); as drawn) {
      <article class="card" data-spread>
        <h2>{{ 'dataCatalog.spread' | translate }}</h2>
        <attome-dashboard-chart kind="bar" [title]="'dataCatalog.spread' | translate" [categories]="drawn.categories" [series]="drawn.series" />
      </article>
    }
    @if (writing().length || shapes().length) {
      <article class="card" data-writing>
        <h2>{{ 'dataCatalog.writing' | translate }}</h2>
        <dl class="facts">
          @for (one of writing(); track one.key) { <dt>{{ 'dataCatalog.script.' + one.key | translate }}</dt><dd>{{ one.value }}</dd> }
          @for (one of shapes(); track one.shape) { <dt><code dir="ltr">{{ one.shape }}</code></dt><dd>{{ one.share }}</dd> }
        </dl>
        @if (shapes().length) { <p class="hint">{{ 'dataCatalog.shapes' | translate }}</p> }
      </article>
    }
    @if (at(); as when) { <p class="hint" data-measured>{{ words.say('countedOn', { when: format.ago(when), count: profile().rows, n: format.number(profile().rows) }) }}</p> }
  `,
  styles: 'attome-dashboard-chart { display: block; block-size: 14rem; }',
})
export class FieldProfileComponent {
  private readonly fields = inject(FieldNames);
  private readonly text = inject(FieldText);
  protected readonly words = inject(CatalogWords);
  protected readonly format = inject(LocalFormat);

  readonly entity = input.required<string>();
  readonly profile = input.required<FieldProfile>();
  /** When the records were counted. */
  readonly at = input<string | null>(null);
  /** The field offers choices, which stand in a list of their own. */
  readonly choices = input(false, { transform: booleanAttribute });

  private readonly shape = computed(() => {
    const name = this.profile().field;
    const field = this.fields.field(this.entity(), name);
    return field ? fieldShape(field) : { name };
  });
  /** How many records have a value. */
  private readonly filled = computed(() => { const { rows, nulls, blanks } = this.profile(); return rows - nulls - blanks; });

  protected readonly values = computed<ValueRow[]>(() => this.profile().top_values.map(({ value, count }, key) => ({
    key, value: this.profile().masked ? value : this.written(value), count, share: this.filled() ? count / this.filled() : 0,
  })));
  /** Some value is there more than once; names and numbers that are all different have no common ones. */
  protected readonly common = computed(() => this.values().some(one => one.count > 1));
  protected readonly columns = computed<DataColumn<ValueRow>[]>(() => [
    { key: 'value', label: this.words.say(this.profile().masked ? 'shape' : 'value'), kind: this.profile().masked ? 'code' : 'text' },
    { key: 'count', label: this.words.say('figure.records'), kind: 'number' },
    { key: 'share', label: this.words.say('share'), kind: 'number', written: row => this.format.percent(row.share, 1) },
  ]);

  /** The least, the most and what is usual. */
  protected readonly facts = computed(() => {
    const { number, length, date_range: days } = this.profile();
    const facts: { key: string; value: string }[] = [];
    if (number) {
      const { min, median, mean, max, outliers } = number;
      facts.push({ key: 'min', value: this.written(min) }, { key: 'median', value: this.written(median) }, { key: 'mean', value: this.written(Math.round(mean * 100) / 100) }, { key: 'max', value: this.written(max) });
      if (outliers) facts.push({ key: 'outliers', value: this.format.number(outliers) });
    } else if (days?.earliest && days.latest) {
      facts.push({ key: 'earliest', value: this.written(days.earliest) }, { key: 'latest', value: this.written(days.latest) });
    } else if (length && !this.choices()) {
      for (const [key, letters] of [['shortest', length.min], ['usual', length.median], ['longest', length.max]] as const) facts.push({ key, value: this.words.count('letters', Math.round(letters)) });
    }
    return facts;
  });

  protected readonly spread = computed<{ categories: ChartCategory[]; series: ChartSeries[] } | null>(() => {
    const bars = this.profile().number?.histogram;
    if (!bars || bars.counts.length < 2) return null;
    const { from, bucket_width: width, counts } = bars;
    const edge = (index: number) => this.written(Math.round((from + index * width) * 100) / 100);
    const categories = counts.map((_, index) => ({
      trackKey: String(index), label: this.words.say('between', { from: edge(index), to: edge(index + 1) }), short: this.format.compact(from + index * width), scale: true,
    }));
    return {
      categories,
      series: [{ trackKey: 'records', name: this.words.say('figure.records'), color: chartColor(0), points: categories.map(({ trackKey, label }, index) => ({ trackKey, label, value: counts[index], key: null })) }],
    };
  });

  /** In which letters and digits the texts are written; left out where they are all plain Latin ones. */
  protected readonly writing = computed(() => {
    const written = this.profile().patterns?.arabic;
    if (!written) return [];
    const { script, digits, dates, with_diacritics } = written;
    const special = [
      { key: 'arabic', count: script.arabic }, { key: 'mixed', count: script.mixed }, { key: 'digits', count: digits.eastern },
      { key: 'vowels', count: with_diacritics }, { key: 'hijri', count: dates.hijri },
    ].filter(one => one.count > 0);
    const all = special.length ? [{ key: 'latin', count: script.latin }, ...special].filter(one => one.count > 0) : [];
    return all.map(({ key, count }) => ({ key, value: this.words.count('inRecords', count) }));
  });

  /** The usual forms of a number or a code kept as text, such as `99-999999`; the values themselves say it where they are masked. */
  protected readonly shapes = computed(() => {
    const { masked, patterns } = this.profile();
    const shapes = patterns?.top_shapes ?? [];
    if (masked || !shapes.some(one => /9/.test(one.shape))) return [];
    return shapes.slice(0, SHAPES).map(({ shape, share_pct }) => ({ shape, share: this.format.percent(share_pct / 100, 1) }));
  });

  private written(value: unknown): string { return this.text.of(value, this.shape()) || '—'; }
}
