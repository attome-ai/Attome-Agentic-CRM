import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe, addDays, compareText } from '@attome/base';
import { PERSON, RecordNameComponent, RecordNames } from '@attome/xrm/core/shipped-names';
import type { AssignmentView, ScheduleDetail } from '../workforce-api.service';
import { WorkforceWords, gaps, missingHours } from '../workforce-words';

const HOUR = 3_600_000;

/** Every day from the first to the last one. */
function daysOf(from: string, to: string): string[] {
  const all: string[] = [];
  for (let day = from; day <= to && all.length < 62; day = addDays(day, 1)) all.push(day);
  return all;
}

/**
 * A schedule as a table: people down the side, days along the top, everybody's
 * shifts in between, and under each day whether enough people are there.
 */
@Component({
  selector: 'xrm-schedule-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecordNameComponent, TranslatePipe],
  template: `
    @if (rows().length) {
      <div class="table-wrap">
        <table class="keeps-first" data-testid="schedule-grid">
          <caption class="visually-hidden">{{ 'xrm.workforce.grid.name' | translate }}</caption>
          <thead>
            <tr>
              <th scope="col">{{ 'xrm.workforce.person' | translate }}</th>
              @for (day of days(); track day) { <th scope="col" [attr.data-day]="day" [attr.aria-current]="day === today ? 'date' : null">{{ format.weekday(day) }}</th> }
            </tr>
          </thead>
          <tbody>
            @for (row of rows(); track row.person) {
              <tr [attr.data-person]="row.person">
                <th scope="row"><xrm-record-name [id]="row.person" /><span class="row-note">{{ hours(row.hours) }}</span></th>
                @for (shifts of row.days; track $index) {
                  <td>
                    @for (one of shifts; track one.id) {
                      @if (editable()) {
                        <button type="button" class="shift" [attr.data-shift]="one.id" [attr.data-kind]="one.activity" [attr.aria-label]="labelOf(one)" (click)="picked.emit(one)">{{ textOf(one) }}</button>
                      } @else { <span class="shift" [attr.data-shift]="one.id" [attr.data-kind]="one.activity">{{ textOf(one) }}</span> }
                    }
                  </td>
                }
              </tr>
            }
          </tbody>
          @if (coverage().length) {
            <tfoot>
              <tr data-testid="coverage">
                <th scope="row">{{ 'xrm.workforce.grid.coverage' | translate }}</th>
                @for (one of coverage(); track one.day) { <td [attr.data-tone]="one.tone">{{ one.words }}</td> }
              </tr>
            </tfoot>
          }
        </table>
      </div>
    } @else { <p class="muted" data-testid="nobody">{{ 'xrm.workforce.grid.empty' | translate }}</p> }
    @if (missing().length) {
      <details data-testid="missing">
        <summary>{{ 'xrm.workforce.grid.missing' | translate }} <span class="count">{{ format.number(missing().length) }}</span></summary>
        <ul>
          @for (one of missing(); track one.from) { <li>{{ words.when(one.from, one.to) }}<span class="muted">{{ 'xrm.workforce.grid.people' | translate: { count: one.missing, n: format.number(one.missing) } }}</span></li> }
        </ul>
      </details>
    }
  `,
  styles: `
    :host { display: grid; gap: 1rem; min-inline-size: 0; }
    th > .row-note { display: block; font-weight: 400; }
    td { white-space: nowrap; }
    tfoot :is(th, td) { border-block-start: 1px solid var(--color-border); font-size: var(--text-label); }
    .shift { display: block; padding: .25rem .5rem; border: 1px solid var(--color-accent); border-radius: var(--radius); background: var(--color-accent-soft); color: var(--color-text-primary); font-size: var(--text-label); font-variant-numeric: tabular-nums; }
    .shift + .shift { margin-block-start: .25rem; }
    .shift:not([data-kind='work']) { border-color: var(--color-border); background: var(--color-surface-muted); }
    button.shift:hover { border-color: var(--color-accent-hover); }
    ul { display: grid; gap: .25rem; margin: .5rem 0 0; padding: 0; list-style: none; }
    li { display: flex; flex-wrap: wrap; gap: 0 .75rem; }
  `,
})
export class ScheduleGridComponent {
  private readonly lang = inject(LangService);
  private readonly names = inject(RecordNames);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(WorkforceWords);

  readonly schedule = input.required<ScheduleDetail>();
  /** Shifts can be pressed to change them. */
  readonly editable = input(false);
  readonly picked = output<AssignmentView>();

  protected readonly today = this.format.today();

  private readonly shifts = computed(() => this.schedule().assignments
    .filter(one => one.user_id && one.start_at && one.end_at)
    .map(one => ({ one, person: one.user_id ?? '', day: this.format.dayOf(one.start_at ?? ''), hours: (Date.parse(one.end_at ?? '') - Date.parse(one.start_at ?? '')) / HOUR }))
    .sort((a, b) => (a.one.start_at ?? '').localeCompare(b.one.start_at ?? '')));

  /** The days of the schedule, and one before or after it when a shift starts there on the reader's clock. */
  protected readonly days = computed(() => {
    const { period_from: from, period_to: to } = this.schedule();
    const all = [...this.shifts().map(({ day }) => day), ...(from && to ? [from, to] : [])].sort();
    return all.length ? daysOf(all[0], all[all.length - 1]) : [];
  });

  protected readonly rows = computed(() => {
    const people = [...new Set(this.shifts().map(({ person }) => person))];
    return people
      .map(person => {
        const own = this.shifts().filter(shift => shift.person === person);
        return {
          person, name: this.names.record(PERSON, person) ?? '',
          hours: own.filter(({ one }) => (one.activity ?? 'work') === 'work').reduce((sum, { hours }) => sum + hours, 0),
          days: this.days().map(day => own.filter(shift => shift.day === day).map(({ one }) => ({ ...one, activity: one.activity ?? 'work' }))),
        };
      })
      .sort((a, b) => compareText(a.name, b.name));
  });

  protected readonly coverage = computed(() => {
    const known = new Map(this.schedule().coverage.map(day => [day.day, missingHours(day)]));
    if (![...known.values()].some(one => one !== null)) return [];
    return this.days().map(day => {
      const missing = known.get(day) ?? null;
      if (missing === null) return { day, tone: null, words: '\u2014' };
      return missing > 0
        ? { day, tone: 'warning', words: this.lang.translate('xrm.workforce.grid.short', { hours: this.hours(missing) }) }
        : { day, tone: 'good', words: this.lang.translate('xrm.workforce.grid.covered') };
    });
  });

  protected readonly missing = computed(() => this.schedule().coverage.flatMap(gaps));

  protected hours(count: number): string { return this.format.duration(count * HOUR); }

  protected textOf(shift: AssignmentView): string {
    const times = this.words.times(shift.start_at, shift.end_at);
    return shift.activity === 'work' ? times : `${this.words.activity(shift.activity)} ${times}`;
  }

  protected labelOf(shift: AssignmentView): string {
    return this.lang.translate('xrm.workforce.grid.change', {
      name: this.names.record(PERSON, shift.user_id) || this.lang.translate('names.person'), when: this.words.when(shift.start_at, shift.end_at), what: this.words.activity(shift.activity),
    });
  }
}
