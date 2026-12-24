import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { addDays, DayPipe, hijriMonthName, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom, forkJoin, map, type Observable } from 'rxjs';

import {
  awaitsMoon, CalendarWords, type DayDraft, type DayOff, daysOff, draftOf, longest, minutesOf, NEW_DAY, type Repeats, ruleBody, ruleOf, SIGHTING_DAYS, typedTime, WEEK,
} from './calendar-words';

const REPEATS: readonly Repeats[] = ['one_off', 'fixed', 'hijri', 'nth_weekday'];
const TWELVE = Array.from({ length: 12 }, (_, at) => at + 1);

/** The days off of a calendar with those of the calendars it builds on: when they come next, and the moon sightings they wait for. */
@Component({
  selector: 'xrm-calendar-days',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, DayPipe, MenuComponent, ModalComponent, RowActionsDirective, TranslatePipe],
  host: { class: 'page-stack' },
  template: `
    @for (row of due(); track row.key) {
      <div class="notice" data-tone="info" [attr.data-due]="row.id"><i class="las la-moon" aria-hidden="true"></i>
        <p>{{ 'calendarManager.due' | translate: { name: words.name(row), date: (row.sighting?.expected_start | day) } }}</p>
        <button type="button" class="btn btn-sm" (click)="beginSighting(row)">{{ 'calendarManager.confirmDay' | translate }}</button></div>
    }
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (!draft() && !sighted() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <div class="btn-row-inline"><button type="button" class="btn btn-primary" data-add-day (click)="begin(null)">{{ 'calendarManager.addDay' | translate }}</button></div>

    <base-data-table rowKey="key" testId="calendar-days" sort="from" [columns]="columns()" [rows]="rows()" [error]="days.error()" (retry)="reload()"
                     [label]="'calendarManager.tab.days' | translate" [emptyHeading]="'calendarManager.noDays' | translate" [emptyText]="'calendarManager.noDaysText' | translate">
      @if (hasPast()) {
        <label tableFilter class="checkbox-row"><input type="checkbox" data-past [checked]="past()" (change)="past.set(!past())" />{{ 'calendarManager.pastToo' | translate }}</label>
      }
      <ng-template [baseRowActions]="rows()" let-row>
        @if (row.calendar_id === calendar().id && (row.sighting || !locked(row))) {
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate" [testId]="'day-' + row.id">
            @if (row.sighting) { <button type="button" role="menuitem" data-sight (click)="beginSighting(row)">{{ 'calendarManager.confirmDay' | translate }}</button> }
            @if (!locked(row)) {
              @if (row.rule) { <button type="button" role="menuitem" data-change (click)="begin(row)">{{ 'calendarManager.change' | translate }}</button> }
              <button type="button" role="menuitem" class="danger" data-remove (click)="remove(row)">{{ 'calendarManager.remove' | translate }}</button>
            }
          </base-menu>
        }
      </ng-template>
    </base-data-table>

    <base-modal side testId="day-form" [open]="draft() !== null" [heading]="changing() ? ('calendarManager.edit' | translate: { name: words.name(changing()!) }) : ('calendarManager.addDay' | translate)" (closed)="draft.set(null)">
      @if (draft(); as entered) {
        <form id="day-form" class="field-stack" (submit)="$event.preventDefault(); save(entered)">
          <label class="field"><span>{{ 'calendarManager.name' | translate }}</span>
            <input required maxlength="120" data-day-name [readOnly]="changing() !== null" [value]="entered.name" (input)="fill({ name: $any($event.target).value })" />
            @if (changing()) { <span class="hint">{{ 'calendarManager.nameStays' | translate }}</span> }</label>
          @if (!entered.partly) {
            <label class="field"><span>{{ 'calendarManager.nameAr' | translate }}</span>
              <input dir="rtl" lang="ar" maxlength="120" [value]="entered.name_ar" (input)="fill({ name_ar: $any($event.target).value })" /></label>
          }
          <label class="field"><span>{{ 'calendarManager.columns.when' | translate }}</span>
            <select data-day-repeats (change)="fill({ repeats: $any($event.target).value, partly: false })">
              @for (one of repeats; track one) { <option [value]="one" [selected]="one === entered.repeats">{{ 'calendarManager.repeat.' + one | translate }}</option> }
            </select></label>
          @switch (entered.repeats) {
            @case ('one_off') {
              <label class="field"><span>{{ 'calendarManager.date' | translate }}</span>
                <input type="date" required data-day-date [value]="entered.date" (input)="fill({ date: $any($event.target).value })" /></label>
              @if (!changing()) {
                <label class="checkbox-row"><input type="checkbox" data-day-partly [checked]="entered.partly" (change)="fill({ partly: !entered.partly })" />{{ 'calendarManager.partly' | translate }}</label>
              }
            }
            @case ('nth_weekday') {
              <div class="form-row-3">
                <label class="field"><span>{{ 'calendarManager.which' | translate }}</span>
                  <select data-day-nth (change)="fill({ n: +$any($event.target).value })">
                    @for (n of [1, 2, 3, 4, 5, -1]; track n) { <option [value]="n" [selected]="n === entered.n">{{ 'calendarManager.nth.' + (n < 0 ? 'last' : n) | translate: { weekday: entered.weekday } }}</option> }
                  </select></label>
                <label class="field"><span>{{ 'calendarManager.weekday' | translate }}</span>
                  <select data-day-weekday (change)="fill({ weekday: $any($event.target).value })">
                    @for (day of week; track day; let at = $index) { <option [value]="day" [selected]="day === entered.weekday">{{ format.dayName(at) }}</option> }
                  </select></label>
                <label class="field"><span>{{ 'calendarManager.month' | translate }}</span>
                  <select data-day-month (change)="fill({ month: +$any($event.target).value })">
                    @for (month of months; track month) { <option [value]="month" [selected]="month === entered.month">{{ format.monthName(month) }}</option> }
                  </select></label>
              </div>
            }
            @default {
              <div class="form-row-2">
                <label class="field"><span>{{ 'calendarManager.day' | translate }}</span>
                  <input type="number" required min="1" [max]="longest(entered.repeats, entered.month)" data-day-day [value]="entered.day" (input)="fill({ day: +$any($event.target).value })" /></label>
                <label class="field"><span>{{ 'calendarManager.month' | translate }}</span>
                  <select data-day-month (change)="fill({ month: +$any($event.target).value })">
                    @for (month of months; track month) { <option [value]="month" [selected]="month === entered.month">{{ monthName(entered.repeats, month) }}</option> }
                  </select></label>
              </div>
            }
          }
          @if (entered.partly) {
            <div class="form-row-2">
              <label class="field"><span>{{ 'calendarManager.opens' | translate }}</span>
                <input type="time" required data-day-opens [value]="typed(entered.opens)" (change)="time('opens', $any($event.target).value)" /></label>
              <label class="field"><span>{{ 'calendarManager.closes' | translate }}</span>
                <input type="time" required data-day-closes [value]="typed(entered.closes)" (change)="time('closes', $any($event.target).value)" /></label>
            </div>
          } @else {
            <label class="field"><span>{{ 'calendarManager.howLong' | translate }}</span>
              <input type="number" required min="1" max="15" data-day-span [value]="entered.span" (input)="fill({ span: +$any($event.target).value })" /></label>
          }
          @if (entered.repeats === 'hijri') {
            <label class="checkbox-row"><input type="checkbox" data-day-moon [checked]="entered.sighting" (change)="fill({ sighting: !entered.sighting })" />{{ 'calendarManager.moonFirst' | translate }}</label>
            <p class="hint">{{ 'calendarManager.moonHint' | translate }}</p>
          }
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="draft.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="day-form" class="btn btn-primary" data-day-save [disabled]="busy()">{{ 'calendarManager.save' | translate }}</button>
      </ng-container>
    </base-modal>

    <base-modal testId="sighting" [open]="sighted() !== null" [heading]="'calendarManager.sightedHeading' | translate: { name: sighted() ? words.name(sighted()!) : '' }" (closed)="sighted.set(null)">
      @if (sighted(); as row) {
        <form id="sighting-form" class="field-stack" (submit)="$event.preventDefault(); confirm(row)">
          <p>{{ 'calendarManager.sightedText' | translate: { date: (row.sighting?.expected_start | day) } }}</p>
          <label class="field"><span>{{ 'calendarManager.announced' | translate }}</span>
            <input type="date" required data-sighted [min]="reach(row, -1)" [max]="reach(row, 1)" [value]="announced()" (input)="announced.set($any($event.target).value)" /></label>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="sighted.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="sighting-form" class="btn btn-primary" data-sighted-save [disabled]="busy()">{{ 'calendarManager.confirm' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CalendarDaysComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly changesets = inject(ChangesetContextService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(CalendarWords);

  readonly calendar = input.required<CalendarAdminItem>();
  /** The calendar and the ones it builds on, itself first. */
  readonly chain = input.required<readonly CalendarAdminItem[]>();
  /** Something about the calendar changed on the server. */
  readonly changed = output();

  protected readonly repeats = REPEATS;
  protected readonly months = TWELVE;
  protected readonly week = WEEK;
  protected readonly longest = longest;
  protected readonly typed = typedTime;

  private readonly turn = signal(0);
  protected readonly days = answerTo(() => `${this.chain().map(one => one.id).join(' ')} ${this.turn()}`, () => this.read());
  protected readonly past = signal(false);
  protected readonly hasPast = computed(() => (this.days.value() ?? []).some(day => day.over));
  protected readonly rows = computed(() => this.days.value()?.filter(day => this.past() || !day.over) ?? null);
  protected readonly due = computed(() => (this.days.value() ?? []).filter(day => day.calendar_id === this.calendar().id && awaitsMoon(day, this.format.today())));

  protected readonly draft = signal<DayDraft | null>(null);
  protected readonly changing = signal<DayOff | null>(null);
  protected readonly sighted = signal<DayOff | null>(null);
  protected readonly announced = signal('');
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<DayOff>[]>(() => {
    const say = (key: string) => this.lang.translate(`calendarManager.${key}`);
    const names = new Map(this.chain().map(one => [one.id, this.words.name(one)]));
    return [
      { key: 'name', label: say('columns.day'), value: row => this.words.name(row), note: row => (row.calendar_id === this.calendar().id ? null : this.lang.translate('calendarManager.from', { name: names.get(row.calendar_id) })) },
      { key: 'from', label: say('columns.next'), kind: 'day', value: row => row.from, written: row => this.format.days(row.from ?? '', row.to ?? ''), note: row => this.format.otherCalendar(row.from) },
      { key: 'when', label: say('columns.when'), value: row => this.words.when(row.rule && ruleOf(row.rule)) },
      { key: 'hours', label: say('columns.hours'), value: row => this.words.hours(row.ranges) },
      { key: 'moon', label: say('columns.moon'), kind: 'status', wideOnly: true, value: row => (row.sighting ? say(row.sighting.confirmed_start ? 'sighted' : 'expected') : null), tone: row => (row.sighting?.confirmed_start ? 'good' : 'warning') },
    ];
  });

  protected locked(row: DayOff): boolean { return isLockedLayer(this.changesets, row.owner_layer); }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected monthName(repeats: Repeats, month: number): string { return repeats === 'hijri' ? hijriMonthName(month, this.lang.current()) : this.format.monthName(month); }

  private read(): Observable<DayOff[]> {
    const today = this.format.today();
    const year = Number(today.slice(0, 4));
    return forkJoin({
      sources: forkJoin(this.chain().map(({ id }) => forkJoin({
        calendar: this.service.getCalendar(id), holidays: this.service.listHolidays(id), exceptions: this.service.listExceptions(id), expanded: this.service.expandedRules(id, year, 2),
      }))),
      sightings: forkJoin([year, year + 1].map(one => this.service.listSightings(one))),
    }).pipe(map(({ sources, sightings }) => sources.flatMap(source => daysOff(source, sightings.flat(), today))));
  }

  protected begin(row: DayOff | null): void {
    this.changing.set(row);
    this.failed.set(null);
    this.draft.set(row?.rule ? draftOf(row.rule) : { ...NEW_DAY });
  }

  protected fill(part: Partial<DayDraft>): void {
    this.draft.update(draft => draft && { ...draft, ...part });
    this.failed.set(null);
  }

  protected time(end: 'opens' | 'closes', typed: string): void {
    const minutes = minutesOf(typed);
    if (minutes !== null) this.fill({ [end]: end === 'closes' && minutes === 0 ? 1440 : minutes });
  }

  protected save(draft: DayDraft): void {
    const id = this.calendar().id;
    const name = draft.name.trim();
    if (!name) return;
    // The server keeps one rule for each name, so a second one would silently take the first one's place.
    if (!this.changing() && !draft.partly && this.days.value()?.some(day => day.rule && day.calendar_id === id && day.name === name)) {
      this.failed.set(this.lang.translate('calendarManager.dayExists'));
      return;
    }
    void this.send(draft.partly
      ? this.service.createException(id, { name, exception_date: draft.date, ranges: [{ start_minute: draft.opens, end_minute: draft.closes }] })
      : this.service.createRule(id, ruleBody(draft)), 'saved', 'dayTaken');
  }

  protected async remove(row: DayOff): Promise<void> {
    const name = this.words.name(row);
    const every = row.rule && ruleOf(row.rule).kind !== 'one_off';
    if (!await this.dialogs.confirm({
      title: this.lang.translate('calendarManager.removeAsk', { name }), message: this.lang.translate(every ? 'calendarManager.removeEvery' : 'calendarManager.removeOnce'),
      confirmText: this.lang.translate('calendarManager.remove'), variant: 'danger',
    })) return;
    const [of, id] = [this.calendar().id, row.id];
    void this.send(row.kind === 'rule' ? this.service.deleteRule(of, id) : row.kind === 'holiday' ? this.service.deleteHoliday(of, id) : this.service.deleteException(of, id), 'saved', 'dayTaken');
  }

  protected beginSighting(row: DayOff): void {
    this.failed.set(null);
    this.announced.set(row.sighting?.confirmed_start ?? row.sighting?.expected_start ?? '');
    this.sighted.set(row);
  }

  protected reach({ sighting }: DayOff, way: 1 | -1): string { return sighting ? addDays(sighting.expected_start, way * SIGHTING_DAYS) : ''; }

  protected confirm(row: DayOff): void {
    const [sighting, confirmed_start] = [row.sighting, this.announced()];
    if (!sighting || !confirmed_start) return;
    void this.send(this.service.confirmSighting({ rule_id: sighting.rule_id, hijri_year: sighting.hijri_year, confirmed_start }), 'sightedDone', 'dayTaken',
      { name: this.words.name(row), date: this.format.day(confirmed_start) });
  }

  private async send(request: Observable<unknown>, done: string, conflict: string, about?: Record<string, unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(request, { defaultValue: null });
      this.draft.set(null);
      this.sighted.set(null);
      this.done.set(this.lang.translate(`calendarManager.${done}`, about));
      this.reload();
      this.changed.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, conflict));
    } finally {
      this.busy.set(false);
    }
  }
}
