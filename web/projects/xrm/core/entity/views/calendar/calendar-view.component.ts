import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, MonthComponent, MonthEntry, monthDays } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { ListQuery, LiveBarComponent, answerOf } from '@attome/xrm/core/entity/list';
import { DRAWN_AT_ONCE, RecordDays } from '../record-days';

/**
 * The records of a list on a month: each once, on the day it starts, with how
 * long it goes on. One that started before the month stands on its first day.
 */
@Component({
  selector: 'xrm-calendar-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LiveBarComponent, MessageComponent, MonthComponent, TranslatePipe],
  template: `
    @if (!placed()) {
      <div class="card"><base-message kind="error" [text]="'recordList.calendar.unfinished' | translate" [canRetry]="false" /></div>
    } @else if (answer.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="query().again()" /></div>
    } @else {
      <base-month [(month)]="month" [entries]="entries()" [loading]="answer.loading()" [emptyText]="'recordList.calendar.none' | translate" />
      @if (cut(); as counts) { <p class="muted">{{ 'recordList.cut' | translate: counts }}</p> }
      <xrm-live-bar [query]="query()" [shown]="ids()" />
    }
  `,
  styles: ':host { display: grid; gap: .75rem; }',
})
export class CalendarViewComponent {
  private readonly days = inject(RecordDays);
  private readonly format = inject(LocalFormat);
  private readonly lang = inject(LangService);

  readonly query = input.required<ListQuery>();

  readonly month = signal(this.format.today().slice(0, 7));
  protected readonly placed = computed(() => this.days.placedBy(this.query()));
  private readonly grid = computed(() => {
    const days = monthDays(this.month());
    return { first: days[0], last: days[days.length - 1] };
  });
  protected readonly answer = answerOf(this.query, () => DRAWN_AT_ONCE, () => this.days.between(this.query(), this.grid().first, this.grid().last));
  protected readonly ids = computed(() => (this.answer.records() ?? []).map(record => record.id));

  readonly entries = computed<MonthEntry[]>(() => {
    const { first } = this.grid();
    const link = entityFormRoute(this.query().entity());
    return this.days.of(this.query(), this.answer.records() ?? []).map(({ record, title, from, to, time, tone }) => {
      const day = from < first ? first : from;
      const note = to > day ? this.lang.translate('recordList.calendar.until', { day: this.format.shortDay(to) }) : time ?? undefined;
      return { id: record.id, day, label: title, note, tone, link, params: { id: record.id } };
    });
  });
  protected readonly cut = computed(() => {
    const total = this.query().total() ?? 0;
    return total > DRAWN_AT_ONCE ? { most: this.format.number(DRAWN_AT_ONCE), total: this.format.number(total) } : null;
  });
}
