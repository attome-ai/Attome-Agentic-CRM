import { Injectable, inject } from '@angular/core';
import { LangService, LocalFormat, addDays } from '@attome/base';

/** The stretch of time one point of a chart stands for. */
export type TimeStretch = 'day' | 'week' | 'month' | 'quarter' | 'year' | 'hijri_month' | 'hijri_year';

export interface TimeName {
  /** In full, where it stands alone: "Week of 5 Apr 2027". */
  label: string;
  /** On an axis, among its neighbours: "5 Apr". */
  short: string;
}

/**
 * What a chart calls a stretch of time. A month, a quarter and a year are
 * named in the calendar they were counted in, whatever calendar the viewer
 * reads dates in: the numbers of March are not those of Ramadan.
 */
@Injectable({ providedIn: 'root' })
export class TimeNames {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The name of the stretch that begins on `day` (`YYYY-MM-DD`). */
  of(day: string, stretch: TimeStretch): TimeName {
    switch (stretch) {
      case 'day': return { label: this.format.day(day), short: this.format.shortDay(day) };
      case 'week': return {
        label: this.lang.translate('dashboard.chart.week', { day: this.format.day(day) }), short: this.format.shortDay(day),
      };
      case 'month': return same(this.format.month(day, 'gregorian'));
      case 'quarter': return same(this.lang.translate('dashboard.chart.quarter', {
        quarter: this.format.number(Math.ceil(Number(day.slice(5, 7)) / 3)), year: this.format.year(day, 'gregorian'),
      }));
      case 'year': return same(this.format.year(day, 'gregorian'));
      // Read two weeks in: the first day may still be corrected by a sighting.
      case 'hijri_month': return same(this.format.month(addDays(day, 14), 'hijri'));
      case 'hijri_year': return same(this.format.year(addDays(day, 14), 'hijri'));
    }
  }

  /** The name of the stretch a query wrote as a text (`2027-04`, `2027-Q2` or a day); `null` for any other text. */
  read(text: unknown): TimeName | null {
    const [whole, year, quarter, month, day] = STRETCH.exec(typeof text === 'string' ? text : '') ?? [];
    if (!whole) return null;
    if (quarter) return this.of(`${year}-${String(Number(quarter) * 3 - 2).padStart(2, '0')}-01`, 'quarter');
    return day ? this.of(whole, 'day') : this.of(`${year}-${month}-01`, 'month');
  }
}

/** How queries write a month, a quarter or a day. */
const STRETCH = /^(\d{4})-(?:Q([1-4])|(0[1-9]|1[0-2])(?:-(\d{2}))?)$/;

function same(label: string): TimeName {
  return { label, short: label };
}
