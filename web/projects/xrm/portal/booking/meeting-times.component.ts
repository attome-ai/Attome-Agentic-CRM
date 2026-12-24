import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { ComboComponent, MessageComponent, addMonths, monthDays } from '@attome/base/ui';
import { Observable } from 'rxjs';

import { FreeTimes, Slot, dayIn, groupByDay, ownTimeZone, timeZones, zoneChoice } from './booking';

const HOUR = 3_600_000;

/**
 * Choosing a time to meet: a month with the days somebody is free, the free
 * times of one day beside it, and the time zone they are written in. Later
 * times are read when a person goes on to them.
 */
@Component({
  selector: 'xrm-meeting-times',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, MessageComponent, TranslatePipe],
  template: `
    <div>
      <div class="head">
        <button type="button" class="icon-btn" data-testid="times-back" [attr.aria-label]="'ui.previousMonth' | translate"
                [disabled]="month() <= first()" (click)="go(-1)"><i class="las la-angle-left flip-rtl" aria-hidden="true"></i></button>
        <h3 aria-live="polite" data-testid="times-month">{{ monthName() }}</h3>
        <button type="button" class="icon-btn" data-testid="times-on" [attr.aria-label]="'ui.nextMonth' | translate"
                [disabled]="!canGoOn()" (click)="go(1)"><i class="las la-angle-right flip-rtl" aria-hidden="true"></i></button>
      </div>
      <table [attr.aria-label]="monthName()">
        <thead><tr>@for (name of weekdays(); track $index) { <th scope="col" [attr.aria-label]="name.long">{{ name.short }}</th> }</tr></thead>
        <tbody>
          @for (week of weeks(); track week[0].day) {
            <tr>
              @for (each of week; track each.day) {
                <td>
                  @if (each.inMonth) {
                    <button type="button" data-testid="times-day" [attr.data-day]="each.day" [disabled]="!each.free" [attr.aria-label]="each.label"
                            [attr.aria-pressed]="each.day === day()?.key" (click)="picked.set(each.day)">{{ each.number }}</button>
                  }
                </td>
              }
            </tr>
          }
        </tbody>
      </table>
    </div>
    <div class="field-stack">
      @if (day(); as shown) {
        <h3 data-testid="times-of">{{ shown.label }}</h3>
        <div class="slots">
          @for (slot of shown.slots; track slot.start) {
            <button type="button" class="btn" data-testid="times-slot" [disabled]="busy()" (click)="chosen.emit(slot)">{{ slot.label }}</button>
          }
        </div>
      }
      @if (failed()) {
        <base-message kind="error" (retry)="readOn()" />
      } @else if (day()) {
        <!-- The rest of the month may still be on its way. -->
      } @else if (loading()) {
        <base-message kind="loading" [rows]="3" />
      } @else {
        <p class="muted" data-testid="times-none">{{ 'book.noneInMonth' | translate: { month: monthName() } }}</p>
      }
      <div class="field">
        <label for="times-zone">{{ 'book.zone' | translate }}</label>
        <base-combo inputId="times-zone" testId="times-zone" required [options]="zones" [value]="zone()" (valueChange)="zone.set($event ?? own)" />
      </div>
    </div>
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(16rem, 20rem) minmax(0, 1fr); gap: 1.5rem 2rem; align-items: start; margin-block-start: 1rem; }
    .head { display: flex; align-items: center; justify-content: space-between; gap: .5rem; margin-block-end: .5rem; }
    h3 { margin: 0; font-size: var(--text-section); }
    table { inline-size: 100%; border-collapse: collapse; table-layout: fixed; }
    th { padding: .25rem 0; color: var(--color-text-secondary); font-size: var(--text-note); font-weight: 500; text-align: center; }
    td { padding: 2px; }
    td button { inline-size: 100%; block-size: 2.5rem; padding: 0; border: 0; border-radius: var(--radius); background: var(--color-accent-soft); color: var(--color-accent); font: inherit; font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; }
    td button:disabled { background: none; color: var(--color-text-secondary); font-weight: 400; cursor: default; }
    td button[aria-pressed='true'] { background: var(--color-accent); color: var(--color-on-accent); }
    .slots { display: grid; grid-template-columns: repeat(auto-fill, minmax(5.5rem, 1fr)); gap: .5rem; }
    .slots .btn { justify-content: center; font-variant-numeric: tabular-nums; }
    @media (max-width: 720px) { :host { grid-template-columns: minmax(0, 1fr); } }
  `,
})
export class MeetingTimesComponent {
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);

  /** The first times, as far as they reach. */
  readonly times = input.required<FreeTimes>();
  /** Reads the free times from one moment to another. */
  readonly more = input.required<(from: string, to: string) => Observable<FreeTimes>>();
  readonly busy = input(false);
  /** The time zone the times are written in. */
  readonly zone = model.required<string>();
  readonly chosen = output<Slot>();

  protected readonly own = ownTimeZone();
  protected readonly zones = timeZones(this.own).map(zoneChoice);
  private readonly known = linkedSignal(() => this.times());
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  protected readonly picked = signal<string | null>(null);

  private readonly days = computed(() => groupByDay(this.known().slots, this.lang.intlLocale(), this.zone()));
  /** This month: there is nothing to book before it. */
  protected readonly first = computed(() => dayIn(new Date(), this.zone()).slice(0, 7));
  /** The month shown: the one of the first free time, until somebody goes on. */
  protected readonly month = linkedSignal<FreeTimes, string>({
    source: this.times,
    computation: (_, before) => before?.value ?? untracked(() => this.days()[0]?.key.slice(0, 7) ?? this.first()),
  });
  protected readonly canGoOn = computed(() => this.month() < dayIn(new Date(this.known().bookable_until), this.zone()).slice(0, 7));
  /** The day whose times are shown: the chosen one, else the first of the month with any. */
  protected readonly day = computed(() => {
    const free = this.days().filter(day => day.key.startsWith(this.month()));
    return free.find(day => day.key === this.picked()) ?? free.at(0) ?? null;
  });
  protected readonly monthName = computed(() => this.words(`${this.month()}-01`, { month: 'long', year: 'numeric' }));
  protected readonly weekdays = computed(() => monthDays(this.month()).slice(0, 7)
    .map(day => ({ short: this.words(day, { weekday: 'narrow' }), long: this.words(day, { weekday: 'long' }) })));
  protected readonly weeks = computed(() => {
    const free = new Set(this.days().map(day => day.key));
    const days = monthDays(this.month()).map(day => ({
      day,
      number: this.format.number(Number(day.slice(8))),
      label: this.words(day, { weekday: 'long', day: 'numeric', month: 'long' }),
      inMonth: day.startsWith(this.month()),
      free: free.has(day),
    }));
    return Array.from({ length: days.length / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7));
  });

  constructor() {
    // The month shown is read to its end, however many answers that takes.
    effect(() => {
      const { complete_until, bookable_until } = this.known();
      const read = Date.parse(complete_until);
      if (read < Date.parse(this.monthEnd()) && read < Date.parse(bookable_until)) untracked(() => this.readOn());
    });
  }

  protected go(by: number): void {
    this.failed.set(false);
    this.month.set(addMonths(this.month(), by));
  }

  protected readOn(): void {
    if (this.loading()) return;
    const from = this.known().complete_until;
    this.loading.set(true);
    this.failed.set(false);
    this.more()(from, this.monthEnd()).subscribe({
      next: next => {
        this.loading.set(false);
        // An answer that reaches no further has nothing more to give.
        const reaches = Date.parse(next.complete_until) > Date.parse(from) ? next.complete_until : next.bookable_until;
        this.known.update(known => ({ ...next, complete_until: reaches, slots: [...known.slots, ...next.slots] }));
      },
      error: () => {
        this.loading.set(false);
        this.failed.set(true);
      },
    });
  }

  /** A moment when the shown month is over in every time zone. */
  private monthEnd(): string {
    return new Date(Date.parse(`${addMonths(this.month(), 1)}-01T00:00:00Z`) + 12 * HOUR).toISOString();
  }

  private words(day: string, options: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(this.lang.intlLocale(), { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  }
}
