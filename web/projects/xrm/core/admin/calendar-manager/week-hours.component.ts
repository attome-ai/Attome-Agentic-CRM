import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, model } from '@angular/core';
import { LocalFormat, TranslatePipe } from '@attome/base';
import type { CalendarTimeRange } from '@attome/xrm/core/admin/data';

import { WEEK, type WeekDay, type WeekHours, minutesOf, typedTime } from './calendar-words';

const NEW_RANGE: CalendarTimeRange = { start_minute: 540, end_minute: 1020 };

/** The hours of each day of a week; `season` says that a day left out keeps its usual ones. */
@Component({
  selector: 'xrm-week-hours',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe],
  template: `
    <table>
      <tbody>
        @for (row of rows(); track row.day) {
          <tr [attr.data-day]="row.day">
            <th scope="row"><label class="checkbox-row"><input type="checkbox" [checked]="row.ranges !== null" (change)="turn(row.day)" />{{ row.name }}</label></th>
            <td>
              @if (row.ranges === null) {
                <span class="muted">{{ (season() ? 'calendarManager.usual' : 'calendarManager.dayOff') | translate }}</span>
              } @else {
                @for (range of row.ranges; track $index; let at = $index) {
                  <div class="btn-row-inline">
                    <input type="time" required [attr.aria-label]="'calendarManager.opensOn' | translate: { day: row.name }" [value]="typed(range.start_minute)" (change)="move(row.day, at, 'start_minute', $any($event.target).value)" />
                    <span aria-hidden="true">–</span>
                    <input type="time" required [attr.aria-label]="'calendarManager.closesOn' | translate: { day: row.name }" [value]="typed(range.end_minute)" (change)="move(row.day, at, 'end_minute', $any($event.target).value)" />
                    @if (row.ranges.length > 1 || season()) {
                      <button type="button" class="icon-btn icon-btn-small" [attr.aria-label]="'calendarManager.dropHours' | translate" (click)="drop(row.day, at)"><i class="las la-times" aria-hidden="true"></i></button>
                    }
                  </div>
                } @empty { <span>{{ 'calendarManager.closed' | translate }}</span> }
                <button type="button" class="btn-link" data-more-hours (click)="more(row.day)">{{ (row.ranges.length ? 'calendarManager.moreHours' : 'calendarManager.openDay') | translate }}</button>
              }
            </td>
          </tr>
        }
      </tbody>
    </table>
    @if (differ()) { <button type="button" class="btn btn-sm" data-same-hours (click)="alike()">{{ 'calendarManager.sameDays' | translate }}</button> }
  `,
  styles: `
    :host { display: grid; justify-items: start; gap: .5rem; }
    table { inline-size: 100%; border-collapse: collapse; }
    tr { border-block-end: 1px solid var(--color-line); }
    th, td { padding-block: .5rem; vertical-align: top; text-align: start; font-weight: 400; }
    th { inline-size: 9rem; }
    td { display: grid; justify-items: start; gap: .375rem; }
    input[type='time'] { inline-size: auto; }
  `,
})
export class WeekHoursComponent {
  private readonly format = inject(LocalFormat);

  readonly week = model.required<WeekHours>();
  readonly season = input(false, { transform: booleanAttribute });

  protected readonly typed = typedTime;
  protected readonly rows = computed(() => WEEK.map((day, at) => ({ day, name: this.format.dayName(at), ranges: this.week()[day] ?? null })));
  /** Whether the working days have different hours, so there is something to make alike. */
  protected readonly differ = computed(() => new Set(this.rows().filter(row => row.ranges !== null).map(row => JSON.stringify(row.ranges))).size > 1);

  /** A day begins with the hours of the first working day. */
  protected turn(day: WeekDay): void {
    const { [day]: given, ...rest } = this.week();
    this.week.set(given ? rest : { ...rest, [day]: this.first() ?? [NEW_RANGE] });
  }

  protected move(day: WeekDay, at: number, end: keyof CalendarTimeRange, typed: string): void {
    const minutes = minutesOf(typed);
    // A stretch that ends at midnight ends with the day.
    if (minutes !== null) this.change(day, ranges => ranges.map((one, nr) => (nr === at ? { ...one, [end]: end === 'end_minute' && minutes === 0 ? 1440 : minutes } : one)));
  }

  protected more(day: WeekDay): void {
    this.change(day, ranges => {
      const last = ranges.at(-1);
      if (!last) return [NEW_RANGE];
      const from = Math.min(last.end_minute + 60, 1380);
      return [...ranges, { start_minute: from, end_minute: Math.min(from + 180, 1440) }];
    });
  }

  protected drop(day: WeekDay, at: number): void { this.change(day, ranges => ranges.filter((_, nr) => nr !== at)); }

  protected alike(): void {
    const first = this.first();
    if (first) this.week.update(week => Object.fromEntries(Object.keys(week).map(day => [day, first])));
  }

  private first(): readonly CalendarTimeRange[] | undefined { return WEEK.map(day => this.week()[day]).find(ranges => ranges?.length); }

  private change(day: WeekDay, how: (ranges: readonly CalendarTimeRange[]) => readonly CalendarTimeRange[]): void {
    this.week.update(week => ({ ...week, [day]: how(week[day] ?? []) }));
  }
}
