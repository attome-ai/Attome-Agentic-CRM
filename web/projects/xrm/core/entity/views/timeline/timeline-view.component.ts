import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LangService, LocalFormat, TranslatePipe, addDays, daysBetween, weekStart } from '@attome/base';
import { MessageComponent, PeriodBarComponent } from '@attome/base/ui';
import { entityFormRoute } from '@attome/xrm/core/entity/data';
import { EmptyStateComponent, ListQuery, LiveBarComponent, answerOf } from '@attome/xrm/core/entity/list';
import { DRAWN_AT_ONCE, DatedRecord, RecordDays } from '../record-days';
import { PlanPlace, placeBetween } from './plan';

/** The days on screen: three weeks. */
export const TIMELINE_DAYS = 21;

/** One record's line. */
interface TimelineRow extends DatedRecord, PlanPlace { when: string }

/** The records of a list over three weeks, each on a line of its own from its first day to its last. */
@Component({
  selector: 'xrm-timeline-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyStateComponent, LiveBarComponent, MessageComponent, PeriodBarComponent, RouterLink, TranslatePipe],
  template: `
    @if (!placed()) {
      <div class="card"><base-message kind="error" [text]="'recordList.calendar.unfinished' | translate" [canRetry]="false" /></div>
    } @else if (answer.error(); as text) {
      <div class="card"><base-message kind="error" [text]="text" (retry)="query().again()" /></div>
    } @else {
      <base-period-bar unit="week" [heading]="format.days(from(), to())" [current]="from() === thisWeek()" [loading]="answer.loading()" (moved)="move($event)" (now)="from.set(thisWeek())" />
      <div class="plan" role="table" [attr.aria-label]="format.days(from(), to())">
        <div class="plan-row plan-axis" role="row">
          <div class="plan-name" role="columnheader"><span dir="auto">{{ query().shown().at(0)?.label }}</span></div>
          <div class="plan-track" role="columnheader">
            @for (day of days(); track day.iso) {
              <span class="plan-step" [title]="day.name" [attr.data-today]="day.iso === today ? '' : null"><bdi>{{ day.number }}</bdi></span>
            }
          </div>
        </div>
        @for (row of rows(); track row.record.id) {
          <div class="plan-row" role="row" data-testid="timeline-row" [attr.data-record-id]="row.record.id">
            <div class="plan-name" role="rowheader">
              <a class="cell-link" dir="auto" [routerLink]="form()" [queryParams]="{ id: row.record.id }">{{ row.title }}</a>
            </div>
            <div class="plan-track" role="cell">
              @for (day of days(); track day.iso) { <span class="plan-step"></span> }
              <span class="plan-bar" [attr.data-tone]="row.tone || null" [style.inset-inline-start.%]="row.offset" [style.inline-size.%]="row.width" [title]="row.title + ' · ' + row.when">
                <span>{{ row.when }}</span>
              </span>
              @if (now(); as at) { <span class="plan-now" [style.inset-inline-start.%]="at"></span> }
            </div>
          </div>
        }
      </div>
      @if (!rows().length && !answer.loading()) {
        @if (query().narrowed()) { <xrm-empty-state reason="filtered" (clearFilters)="query().clear()" /> }
        @else { <p class="muted" data-testid="timeline-empty">{{ 'recordList.timeline.none' | translate }}</p> }
      }
      @if (cut(); as counts) { <p class="muted">{{ 'recordList.cut' | translate: counts }}</p> }
      <xrm-live-bar [query]="query()" [shown]="ids()" />
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: .75rem; min-block-size: 0; }
    .plan { flex: 0 1 auto; min-block-size: 9rem; }
    .plan-axis .plan-step { padding-inline: .25rem; text-align: center; }
    p { margin: 0; }
  `,
})
export class TimelineViewComponent {
  private readonly dated = inject(RecordDays);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);

  readonly query = input.required<ListQuery>();

  protected readonly today = this.format.today();
  protected readonly thisWeek = computed(() => weekStart(this.today));
  readonly from = signal(weekStart(this.today));
  protected readonly to = computed(() => addDays(this.from(), TIMELINE_DAYS - 1));
  protected readonly days = computed(() => {
    this.lang.current();
    return Array.from({ length: TIMELINE_DAYS }, (_, i) => addDays(this.from(), i))
      .map(iso => ({ iso, number: this.format.number(Number(iso.slice(8))), name: this.format.fullDay(iso) }));
  });
  protected readonly placed = computed(() => this.dated.placedBy(this.query()));
  protected readonly form = computed(() => entityFormRoute(this.query().entity()));

  protected readonly answer = answerOf(this.query, () => DRAWN_AT_ONCE, () => this.dated.between(this.query(), this.from(), this.to()));
  protected readonly ids = computed(() => (this.answer.records() ?? []).map(record => record.id));
  readonly rows = computed<TimelineRow[]>(() => this.dated.of(this.query(), this.answer.records() ?? []).flatMap(row => {
    const place = placeBetween(daysBetween(this.from(), row.from), daysBetween(this.from(), row.to) + 1, 0, TIMELINE_DAYS);
    return place ? [{ ...row, ...place, when: this.words(row) }] : [];
  }));
  /** Where today is, in percent of the width; none when it is not on screen. */
  protected readonly now = computed(() => {
    const day = daysBetween(this.from(), this.today);
    return day >= 0 && day < TIMELINE_DAYS ? ((day + .5) / TIMELINE_DAYS) * 100 : null;
  });
  protected readonly cut = computed(() => {
    const total = this.query().total() ?? 0;
    return total > DRAWN_AT_ONCE ? { most: this.format.number(DRAWN_AT_ONCE), total: this.format.number(total) } : null;
  });

  move(by: number): void { this.from.update(from => addDays(from, by * 7)); }

  private words({ from, to, time }: DatedRecord): string {
    return from === to ? [this.format.shortDay(from), time].filter(Boolean).join(' ') : `${this.format.shortDay(from)} \u2013 ${this.format.shortDay(to)}`;
  }
}
