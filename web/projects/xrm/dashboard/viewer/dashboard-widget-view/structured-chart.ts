import { ChartBucket, ChartCategory, ChartKind, ChartSeries, MEASURE_KINDS, chartColor } from '@attome/xrm/dashboard/chart';
import type { BucketKey, StructuredBucket, StructuredData } from '@attome/xrm/dashboard/data';
import type { GroupName } from '../words/dashboard-words';

export type Measure = StructuredData['measures'][number];

/** The words an answer is drawn with. */
export interface ChartWords {
  group(bucket: StructuredBucket): GroupName;
  series(bucket: StructuredBucket): string;
  measure(measure: Measure): string;
}

const identity = (key: BucketKey | null | undefined): string => key ? JSON.stringify(key) : '';

/** Every group in the server's order, with what is left over at the end. */
function groups(answer: StructuredData): StructuredBucket[] {
  return answer.other ? [...answer.buckets, answer.other] : answer.buckets;
}

/** The groups as a chart's categories, each once. */
export function categoriesOf(answer: StructuredData, words: ChartWords): ChartCategory[] {
  const seen = new Map<string, ChartCategory>();
  for (const bucket of groups(answer)) {
    const id = identity(bucket.key);
    if (!seen.has(id)) seen.set(id, { trackKey: id, ...words.group(bucket) });
  }
  return [...seen.values()];
}

/**
 * The values as a chart's series, one place per category and none where a
 * series has no value. A chart that sets measures side by side has a series
 * per measure; any other shows the first measure, split by the second group.
 */
export function seriesOf(answer: StructuredData, kind: ChartKind | null, words: ChartWords): ChartSeries[] {
  return sideBySide(answer, kind) ? perMeasure(answer, words) : perKey(answer, words);
}

/** The first measure of every group, for a click on a value and for a list of them. */
export function bucketsOf(answer: StructuredData, words: ChartWords): ChartBucket[] {
  return groups(answer).map(bucket => valueOf(answer, bucket, 0, words, bucket.series_key ? words.series(bucket) : ''));
}

function sideBySide(answer: StructuredData, kind: ChartKind | null): boolean {
  // A matrix of how two fields go together is one measure.
  const fewest = kind === 'correlation' ? 1 : 2;
  return !!kind && MEASURE_KINDS.has(kind) && !answer.series && answer.measures.length >= fewest;
}

function perMeasure(answer: StructuredData, words: ChartWords): ChartSeries[] {
  return answer.measures.map((measure, at) => ({
    trackKey: `measure-${at}`,
    name: words.measure(measure),
    color: chartColor(at),
    ...(measure.aggregation === 'corr' && measure.field && measure.paired_field ? { pair: [measure.field, measure.paired_field] as [string, string] } : {}),
    points: groups(answer).map(bucket => valueOf(answer, bucket, at, words)),
  }));
}

function perKey(answer: StructuredData, words: ChartWords): ChartSeries[] {
  const places = new Map([...new Set(groups(answer).map(bucket => identity(bucket.key)))].map((id, at) => [id, at]));
  const found = new Map<string, ChartSeries>();
  for (const bucket of groups(answer)) {
    const id = identity(bucket.series_key);
    let series = found.get(id);
    if (!series) {
      series = {
        trackKey: id || 'total',
        name: bucket.series_key ? words.series(bucket) : answer.measures.length ? words.measure(answer.measures[0]) : '',
        color: chartColor(found.size),
        points: Array.from({ length: places.size }, () => null),
      };
      found.set(id, series);
    }
    series.points[places.get(identity(bucket.key)) ?? 0] = valueOf(answer, bucket, 0, words, bucket.series_key ? series.name : '');
  }
  return [...found.values()];
}

function valueOf(answer: StructuredData, bucket: StructuredBucket, measure: number, words: ChartWords, series = ''): ChartBucket {
  return {
    trackKey: `${identity(bucket.key)}|${identity(bucket.series_key) || measure}`,
    label: words.group(bucket).label,
    value: bucket.values[measure] ?? 0,
    key: bucket.key,
    seriesKey: bucket.series_key ?? null,
    seriesLabel: series || undefined,
    currency: answer.currencies.at(measure) ?? null,
  };
}
