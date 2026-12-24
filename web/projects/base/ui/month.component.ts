import { ChangeDetectionStrategy, Component, computed, inject, input, model, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat } from '@attome/base';
import { PeriodBarComponent } from './period-bar.component';
import type { Tone } from './status.component';

/** One thing on one day of a `<base-month>`. */
export interface MonthEntry {
  readonly id: string;
  /** Its day, `YYYY-MM-DD`. */
  readonly day: string;
  readonly label: string;
  /** What about it happens that day, or when; written before the label. */
  readonly note?: string;
  readonly tone?: Tone;
  /** Where it leads; without one the page hears `opened`. */
  readonly link?: string | readonly unknown[];
  readonly params?: Record<string, string>;
}

/** One square of the month. */
interface MonthDay {
  day: string;
  number: string;
  weekday: string;
  inMonth: boolean;
  entries: MonthEntry[];
}

const DAY_MS = 86_400_000;
const iso = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The days a month's grid shows: whole weeks from Sunday on, five or six of them. Pure. */
export function monthDays(month: string): string[] {
  const [year, number] = month.split('-').map(Number);
  const first = Date.UTC(year, number - 1, 1);
  const start = first - new Date(first).getUTCDay() * DAY_MS;
  const last = Date.UTC(year, number, 0);
  const weeks = Math.ceil(((last - start) / DAY_MS + 1) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => iso(start + i * DAY_MS));
}

/** `month` (`YYYY-MM`) moved by whole months. Pure. */
export function addMonths(month: string, by: number): string {
  const [year, number] = month.split('-').map(Number);
  return iso(Date.UTC(year, number - 1 + by, 1)).slice(0, 7);
}

/**
 * A month as a calendar shows it: the week from Sunday, today marked, and
 * what happens on each day. The grid is there also when nothing does. On a
 * phone only the days with something on them show, under each other.
 */
@Component({
  selector: 'base-month',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PeriodBarComponent, RouterLink],
  template: `
    <base-period-bar unit="month" [heading]="name()" [loading]="loading()" [current]="month() === today().slice(0, 7)"
                     (moved)="move($event)" (now)="show(today().slice(0, 7))">
      @if (!loading() && nothing() && emptyText()) { <span class="muted" data-testid="month-empty">{{ emptyText() }}</span> }
      <ng-content />
    </base-period-bar>
    <div class="table-wrap">
      <table class="month" [attr.aria-label]="name()">
        <thead>
          <tr>@for (day of weeks()[0]; track day.weekday) { <th scope="col">{{ day.weekday }}</th> }</tr>
        </thead>
        <tbody>
          @for (week of weeks(); track week[0].day) {
            <tr>
              @for (day of week; track day.day) {
                <td [class.month-out]="!day.inMonth" [class.month-today]="day.day === today()" [class.month-free]="!day.inMonth || !day.entries.length"
                    [attr.data-day]="day.day">
                  <span class="month-day"><span class="month-number">{{ day.number }}</span><span class="month-weekday">{{ day.weekday }}</span></span>
                  @for (entry of open() === day.day ? day.entries : day.entries.slice(0, atOnce()); track entry.id + entry.note) {
                    @if (entry.link; as link) {
                      <a class="month-entry" [routerLink]="link" [queryParams]="entry.params" [attr.data-tone]="entry.tone || null" [attr.data-entry]="entry.id" [title]="entry.label">
                        @if (entry.note) { <span class="month-note">{{ entry.note }}</span> } <span dir="auto">{{ entry.label }}</span>
                      </a>
                    } @else {
                      <button type="button" class="month-entry" [attr.data-tone]="entry.tone || null" [attr.data-entry]="entry.id" [title]="entry.label" (click)="opened.emit(entry)">
                        @if (entry.note) { <span class="month-note">{{ entry.note }}</span> } <span dir="auto">{{ entry.label }}</span>
                      </button>
                    }
                  }
                  @if (day.entries.length > atOnce()) {
                    <button type="button" class="btn-link month-more" [attr.aria-expanded]="open() === day.day" (click)="open.set(open() === day.day ? null : day.day)">
                      {{ open() === day.day ? lang.translate('ui.less') : lang.translate('ui.more', { n: format.number(day.entries.length - atOnce()) }) }}
                    </button>
                  }
                </td>
              }
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class MonthComponent {
  readonly lang = inject(LangService);
  readonly format = inject(LocalFormat);

  /** The month shown, `YYYY-MM`. */
  readonly month = model.required<string>();
  readonly entries = input<readonly MonthEntry[]>([]);
  readonly loading = input(false);
  /** One line beside the month's name when nothing happens in it. */
  readonly emptyText = input('');
  /** How many entries a day shows before "3 more". */
  readonly atOnce = input(3);
  readonly opened = output<MonthEntry>();

  readonly open = signal<string | null>(null);
  readonly today = signal(this.format.today());

  readonly name = computed(() => this.words(`${this.month()}-01`, { month: 'long', year: 'numeric' }));
  readonly nothing = computed(() => !this.entries().some(entry => entry.day.startsWith(this.month())));
  readonly weeks = computed(() => {
    const byDay = new Map<string, MonthEntry[]>();
    for (const entry of this.entries()) byDay.set(entry.day, [...byDay.get(entry.day) ?? [], entry]);
    const days = monthDays(this.month()).map((day): MonthDay => ({
      day,
      number: this.format.number(Number(day.slice(8))),
      weekday: this.words(day, { weekday: 'short' }),
      inMonth: day.startsWith(this.month()),
      entries: byDay.get(day) ?? [],
    }));
    return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  });

  move(by: number): void { this.show(addMonths(this.month(), by)); }

  show(month: string): void {
    this.open.set(null);
    this.month.set(month);
  }

  private words(day: string, options: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(this.lang.intlLocale(), { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  }
}
