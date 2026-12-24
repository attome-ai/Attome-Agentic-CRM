import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiError, LangService, LocalFormat, TranslatePipe, addDays, weekStart } from '@attome/base';
import { MessageComponent, PageHeaderComponent, PeriodBarComponent } from '@attome/base/ui';
import { entityListRoute } from '@attome/xrm/core/entity/data';
import { AppMissingComponent } from '@attome/xrm/core/generic/components';
import { PERSON, RecordNameComponent } from '@attome/xrm/core/shipped-names';
import { Subscription } from 'rxjs';

import { CalendarDay, OnCallStretch, OncallCalendarService, OncallScheduleRef, byDay } from './oncall-calendar.service';
import { OncallPagesComponent } from './oncall-pages.component';

const WEEK = 7;

/**
 * H7-T2: who is on call (`service/oncall`): one schedule, a week at a time,
 * day by day in the reader's own time, from the rotation or from somebody who
 * stands in. My own alerts stand above it. Where the ITSM app is not
 * installed, the page says that and shows nothing else.
 */
@Component({
  selector: 'xrm-oncall-calendar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppMissingComponent, MessageComponent, OncallPagesComponent, PageHeaderComponent, PeriodBarComponent, RecordNameComponent, RouterLink, TranslatePipe],
  templateUrl: './oncall-calendar.component.html',
  styleUrl: './oncall-calendar.component.css',
})
export class OncallCalendarComponent {
  private readonly service = inject(OncallCalendarService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  /** H7-T2: the alert a notification opened (`?page=<id>`). */
  readonly page = input<string | null>(null);

  readonly missing = signal(false);
  /** `null` until they were fetched. */
  readonly schedules = signal<OncallScheduleRef[] | null>(null);
  readonly schedule = signal('');
  readonly from = signal(weekStart(this.format.today()));
  readonly stretches = signal<OnCallStretch[]>([]);
  readonly loading = signal(false);
  readonly error = signal('');
  private asked?: Subscription;

  protected readonly today = this.format.today();
  protected readonly week = computed(() => Array.from({ length: WEEK }, (_, i) => addDays(this.from(), i)));
  protected readonly thisWeek = computed(() => this.from() === weekStart(this.today));
  readonly days = computed<CalendarDay[]>(() => byDay(this.stretches(), this.week(), day => this.format.at(day)));
  protected readonly person = PERSON;
  protected readonly layers = entityListRoute('oncall_layer');
  protected readonly overrides = entityListRoute('oncall_override');
  protected readonly plans = entityListRoute('oncall_schedule');

  constructor() {
    this.start();
  }

  start(): void {
    this.error.set('');
    this.service.schedules().subscribe({
      next: schedules => {
        this.schedules.set(schedules);
        if (schedules.length) this.choose(this.schedule() || schedules[0].id);
      },
      error: (e: ApiError) => {
        if (e.status === 404) this.missing.set(true);
        else this.error.set(this.lang.errorText(e));
      },
    });
  }

  choose(schedule: string): void {
    this.schedule.set(schedule);
    this.load();
  }

  /** Moves the week by `weeks` (negative: earlier). */
  shift(weeks: number): void {
    this.from.update(day => addDays(day, weeks * WEEK));
    this.load();
  }

  toThisWeek(): void {
    this.from.set(weekStart(this.format.today()));
    this.load();
  }

  load(): void {
    this.asked?.unsubscribe();
    this.error.set('');
    this.loading.set(true);
    this.asked = this.service.calendar(this.schedule(), this.format.at(this.from()), this.format.at(addDays(this.from(), WEEK))).subscribe({
      next: stretches => {
        this.stretches.set(stretches);
        this.loading.set(false);
      },
      error: (e: ApiError) => {
        this.stretches.set([]);
        this.error.set(this.lang.errorText(e));
        this.loading.set(false);
      },
    });
  }

  /** "08:00 – 20:00", or "All day" for a stretch that fills its day. */
  hours(day: string, s: OnCallStretch): string {
    const whole = Date.parse(s.start) === this.format.at(day).getTime() && Date.parse(s.end) === this.format.at(addDays(day, 1)).getTime();
    return whole ? this.lang.translate('oncallCalendar.allDay') : `${this.format.time(s.start)} \u2013 ${this.format.time(s.end)}`;
  }
}
