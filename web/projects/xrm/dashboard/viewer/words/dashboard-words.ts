import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat, localDay } from '@attome/base';
import type { Tone } from '@attome/base/ui';
import { FieldShape, FieldText } from '@attome/xrm/core/entity/data';
import { TimeNames, TimeStretch } from '@attome/xrm/dashboard/chart';
import type { BucketKey, MeasureFn } from '@attome/xrm/dashboard/data';

/** What a number was grouped by: a field, stretches of time, and on whose clock. */
export interface Grouped {
  field?: FieldShape | null;
  stretch?: TimeStretch | null;
  timeZone?: string | null;
}

export interface GroupName {
  label: string;
  /** Among its neighbours on an axis. */
  short?: string;
  /** It stands on a scale: a month, a band of amounts. */
  scale?: boolean;
  /** Everything that has no group of its own. */
  rest?: boolean;
  /** Its first day, when it is a stretch of time. */
  date?: string;
}

/** A metric's value and the time it is for. */
export interface MetricPeriod {
  period_start?: string | null;
  period?: string | null;
  calendar_kind?: string | null;
}

const STRETCHES: Readonly<Record<string, TimeStretch>> = {
  day: 'day', week: 'week', month: 'month', quarter: 'quarter', year: 'year',
  'hijri month': 'hijri_month', 'hijri year': 'hijri_year',
};

/** The name of a page, a widget or a filter in the reader's language. */
export function nameIn(data: Readonly<Record<string, unknown>> | object, lang: string): string {
  const { name, name_ar } = data as { name?: unknown; name_ar?: unknown };
  return String((lang === 'ar' && name_ar) || name || name_ar || '');
}

/** How a metric is doing, as a colour; null when nothing was measured against a target. */
export function metricTone(status: string | null | undefined): Tone | null {
  switch (status) {
    case 'on_track': return 'good';
    case 'at_risk': return 'warning';
    case 'off_track':
    case 'failed': return 'danger';
    case 'no_data': return 'neutral';
    default: return null;
  }
}

/** Groups, measures, metric values and periods the way a person reads them. */
@Injectable({ providedIn: 'root' })
export class DashboardWords {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly values = inject(FieldText);
  private readonly times = inject(TimeNames);

  /**
   * What one group is called. The server names a record (`told`); anything
   * else it tells as it is stored, and the field has the words for it.
   */
  group(key: BucketKey, told: string | null | undefined, by: Grouped): GroupName {
    switch (key.kind) {
      case 'null': return { label: this.lang.translate('dashboard.viewer.emptyBucket') };
      case 'other': return { label: this.lang.translate('dashboard.viewer.chartOtherBucket'), rest: true };
      case 'total': return { label: '' };
      case 'bin': return { label: `${this.format.number(key.low)} \u2013 ${this.format.number(key.high)}`, scale: true };
      case 'range': {
        const date = localDay(new Date(key.start), by.timeZone ?? undefined);
        return { ...(by.stretch ? this.times.of(date, by.stretch) : { label: told || this.format.day(date) }), scale: true, date };
      }
      case 'value': {
        if (told && told !== key.value) return { label: told };
        const words = by.field ? this.values.of(key.value, by.field) : key.value;
        return { label: words || (by.field?.type === 'lookup' ? '' : key.value) };
      }
    }
  }

  /** What a measure tells: "Number of records", "Total Amount". */
  measure(how: MeasureFn, field: string, paired = ''): string {
    return this.lang.translate(`dashboard.measure.${how}`, { field, paired });
  }

  /** An amount with its currency, anything else as a number. */
  amount(value: number | null | undefined, currency?: string | null): string {
    if (value === null || value === undefined) return '\u2014';
    return currency ? this.format.money(value, currency) : this.format.number(value);
  }

  /** A metric's value with its unit: 42%, SAR 1,200, 3.5 days. */
  metric(value: number | null | undefined, unit?: string | null): string {
    if (value === null || value === undefined) return '\u2014';
    const of = unit?.trim() ?? '';
    if (/^[A-Z]{3}$/.test(of)) return this.format.money(value, of);
    if (of === '%') return this.format.percent(value / 100, 1);
    return `${this.format.number(value)} ${of}`.trim();
  }

  /** The time a metric's value is for: "Sep 2026". */
  period({ period_start, period, calendar_kind }: MetricPeriod): string {
    if (!period_start) return '';
    const first = period_start.slice(0, 10);
    const months = { quarter: 3, year: 12 }[period ?? ''];
    if (months && calendar_kind !== 'hijri' && (Number(first.slice(5, 7)) - 1) % months !== 0) {
      // A business year that does not begin in January has no short names for its parts.
      const last = new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1 + months, 0));
      return this.format.days(first, last.toISOString().slice(0, 10));
    }
    const stretch = STRETCHES[calendar_kind === 'hijri' ? `hijri ${period}` : period ?? ''];
    return stretch ? this.times.of(first, stretch).label : this.format.day(first);
  }
}
