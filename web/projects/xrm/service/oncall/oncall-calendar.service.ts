import { Injectable, inject } from '@angular/core';
import { SdkService, addDays } from '@attome/base';
import { EntityService } from '@attome/xrm/core/entity/data';
import { Observable, map } from 'rxjs';

/** An on-call schedule (`oncall_schedule`, itsm pack 0003). */
export interface OncallScheduleRef {
  id: string;
  name: string;
}

/** `attome_service::oncall::calendar::OnCallStretchView`. */
export interface OnCallStretch {
  start: string;
  end: string;
  user_id: string;
  user_name: string | null;
  via: 'override' | 'layer' | string;
  layer: number | null;
}

/** One day of the calendar and the stretches that fall in it, clipped. */
export interface CalendarDay {
  /** `YYYY-MM-DD`. */
  day: string;
  stretches: OnCallStretch[];
}

/**
 * The stretches of each of `days`, clipped to it. `midnight` gives the
 * instant a day starts for the reader, so that a day is theirs and not
 * London's. Pure.
 */
export function byDay(stretches: readonly OnCallStretch[], days: readonly string[], midnight: (day: string) => Date): CalendarDay[] {
  return days.map(day => {
    const start = midnight(day).getTime();
    const end = midnight(addDays(day, 1)).getTime();
    return {
      day,
      stretches: stretches
        .filter(s => Date.parse(s.start) < end && Date.parse(s.end) > start)
        .map(s => ({
          ...s,
          start: new Date(Math.max(Date.parse(s.start), start)).toISOString(),
          end: new Date(Math.min(Date.parse(s.end), end)).toISOString(),
        })),
    };
  });
}

/** H7-T2: the on-call schedules, and who is on call on one over a range. */
@Injectable({ providedIn: 'root' })
export class OncallCalendarService {
  private readonly sdk = inject(SdkService);
  private readonly entities = inject(EntityService);

  schedules(): Observable<OncallScheduleRef[]> {
    return this.entities.list('oncall_schedule', { limit: 200, sorts: [{ field: 'name', dir: 'asc' }] }).pipe(
      map(page => page.data.map(r => ({ id: r.id, name: String((r.data as Record<string, unknown>)['name'] ?? '') }))),
    );
  }

  calendar(schedule: string, from: Date, to: Date): Observable<OnCallStretch[]> {
    return this.sdk.get<{ items: OnCallStretch[] }>(
      `/api/v1/service/oncall/schedules/${encodeURIComponent(schedule)}/calendar`,
      { query: { from: from.toISOString(), to: to.toISOString() } },
    ).pipe(map(page => page.items));
  }
}
