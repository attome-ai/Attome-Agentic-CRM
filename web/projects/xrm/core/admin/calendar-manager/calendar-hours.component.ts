import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { hijriMonthName, LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { type DataColumn, DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, type CalendarSeason, type CalendarSeasonBody, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer } from '@attome/xrm/core/generic/components';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom, forkJoin, map, type Observable } from 'rxjs';

import { borrowsWeek, CalendarWords, type DayRule, longest, type SeasonHours, seasonOf, WEEK, type WeekHours, weekOf } from './calendar-words';
import { WeekHoursComponent } from './week-hours.component';

/** What the form for a season holds; its first and last day are both Hijri or both Gregorian. */
export interface SeasonDraft { name: string; name_ar: string; dates: 'hijri' | 'fixed'; start: MonthDay; end: MonthDay; hours: WeekHours }
interface MonthDay { month: number; day: number }

const TWELVE = Array.from({ length: 12 }, (_, at) => at + 1);

/** The form for a season that exists; `null` for one with days this form cannot say. Pure. */
export function seasonDraft(season: CalendarSeason): SeasonDraft | null {
  const { start, end, hours } = seasonOf(season);
  if ((start.kind !== 'hijri' && start.kind !== 'fixed') || end.kind !== start.kind) return null;
  const at = ({ month, day }: MonthDay): MonthDay => ({ month, day });
  return { name: season.name, name_ar: season.name_ar ?? '', dates: start.kind, start: at(start), end: at(end), hours };
}

/** What `POST …/seasons` takes. Pure. */
export function seasonBody({ name, name_ar, dates, start, end, hours }: SeasonDraft): CalendarSeasonBody {
  const on = (day: MonthDay): DayRule => ({ kind: dates, ...day, span_days: 1 });
  const definition: SeasonHours = { start: on(start), end: on(end), hours };
  return { name: name.trim(), name_ar: name_ar.trim() || null, definition: definition as unknown as CalendarSeasonBody['definition'] };
}

/** The working week of a calendar, and the seasons with other hours. */
@Component({
  selector: 'xrm-calendar-hours',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTableComponent, MenuComponent, ModalComponent, RowActionsDirective, TranslatePipe, WeekHoursComponent],
  host: { class: 'page-stack' },
  template: `
    @if (done(); as text) { <p class="notice" data-tone="good" role="status"><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
    @if (!draft() && failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <section class="card">
      <div class="section-header"><h2>{{ 'calendarManager.week' | translate }}</h2>
        @if (!locked(calendar().owner_layer)) { <button type="button" class="btn btn-sm" data-change-week (click)="edit.emit()">{{ 'calendarManager.change' | translate }}</button> }</div>
      <dl class="facts" data-week>
        @for (day of week(); track day.name) { <dt>{{ day.name }}</dt><dd>{{ day.hours }}</dd> }
        <dt>{{ 'calendarManager.columns.zone' | translate }}</dt><dd>{{ calendar().tz.replaceAll('_', ' ') }}</dd>
      </dl>
      @if (lender(); as name) { <p class="hint">{{ 'calendarManager.from' | translate: { name } }}</p> }
    </section>

    <div class="section-header"><h2>{{ 'calendarManager.seasons' | translate }}</h2>
      <button type="button" class="btn" data-add-season (click)="begin(null)">{{ 'calendarManager.addSeason' | translate }}</button></div>
    <base-data-table testId="calendar-seasons" sort="name" [columns]="columns()" [rows]="seasons.value()" [error]="seasons.error()" (retry)="reload()"
                     [label]="'calendarManager.seasons' | translate" [emptyHeading]="'calendarManager.noSeasons' | translate" [emptyText]="'calendarManager.noSeasonsText' | translate">
      <ng-template [baseRowActions]="seasons.value()" let-row>
        @if (row.calendar_id === calendar().id && !locked(row.owner_layer)) {
          <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="icon-btn icon-btn-small" [label]="'ui.moreActions' | translate" [testId]="'season-' + row.id">
            @if (editable(row)) { <button type="button" role="menuitem" data-change (click)="begin(row)">{{ 'calendarManager.change' | translate }}</button> }
            <button type="button" role="menuitem" class="danger" data-remove (click)="remove(row)">{{ 'calendarManager.remove' | translate }}</button>
          </base-menu>
        }
      </ng-template>
    </base-data-table>

    <base-modal side testId="season-form" [open]="draft() !== null" [heading]="changing() ? ('calendarManager.edit' | translate: { name: words.name(changing()!) }) : ('calendarManager.addSeason' | translate)" (closed)="draft.set(null)">
      @if (draft(); as entered) {
        <form id="season-form" class="field-stack" (submit)="$event.preventDefault(); save(entered)">
          <label class="field"><span>{{ 'calendarManager.name' | translate }}</span>
            <input required maxlength="120" data-season-name [readOnly]="changing() !== null" [value]="entered.name" (input)="fill({ name: $any($event.target).value })" />
            @if (changing()) { <span class="hint">{{ 'calendarManager.nameStays' | translate }}</span> }</label>
          <label class="field"><span>{{ 'calendarManager.nameAr' | translate }}</span>
            <input dir="rtl" lang="ar" maxlength="120" [value]="entered.name_ar" (input)="fill({ name_ar: $any($event.target).value })" /></label>
          <label class="field"><span>{{ 'calendarManager.dates' | translate }}</span>
            <select data-season-dates (change)="fill({ dates: $any($event.target).value })">
              @for (one of kinds; track one) { <option [value]="one" [selected]="one === entered.dates">{{ 'calendarManager.datesIn.' + one | translate }}</option> }
            </select></label>
          @for (end of ends; track end) {
            <fieldset class="bare"><legend>{{ 'calendarManager.' + end | translate }}</legend>
              <div class="form-row-2">
                <label class="field"><span>{{ 'calendarManager.day' | translate }}</span>
                  <input type="number" required min="1" [max]="longest(entered.dates, entered[end].month)" [attr.data-day]="end" [value]="entered[end].day" (input)="move(end, { day: +$any($event.target).value })" /></label>
                <label class="field"><span>{{ 'calendarManager.month' | translate }}</span>
                  <select [attr.data-month]="end" (change)="move(end, { month: +$any($event.target).value })">
                    @for (month of months; track month) { <option [value]="month" [selected]="month === entered[end].month">{{ monthName(entered.dates, month) }}</option> }
                  </select></label>
              </div>
            </fieldset>
          }
          <fieldset><legend>{{ 'calendarManager.columns.hours' | translate }}</legend><xrm-week-hours season [week]="entered.hours" (weekChange)="fill({ hours: $event })" /></fieldset>
          @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
        </form>
      }
      <ng-container modalActions>
        <button type="button" class="btn" (click)="draft.set(null)">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="season-form" class="btn btn-primary" data-season-save [disabled]="busy()">{{ 'calendarManager.save' | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CalendarHoursComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly format = inject(LocalFormat);
  private readonly dialogs = inject(DialogService);
  private readonly changesets = inject(ChangesetContextService);
  protected readonly words = inject(CalendarWords);

  readonly calendar = input.required<CalendarAdminItem>();
  /** The calendar and the ones it builds on, itself first. */
  readonly chain = input.required<readonly CalendarAdminItem[]>();
  /** The working week is part of the calendar's own form. */
  readonly edit = output();

  protected readonly kinds = ['hijri', 'fixed'] as const;
  protected readonly ends = ['start', 'end'] as const;
  protected readonly months = TWELVE;
  protected readonly longest = longest;

  protected readonly week = computed(() => {
    const week = weekOf(this.chain());
    return WEEK.map((day, at) => ({ name: this.format.dayName(at), hours: week[day]?.length ? this.words.hours(week[day]) : this.lang.translate('calendarManager.dayOff') }));
  });
  /** The calendar the week is taken from, when this one has none of its own. */
  protected readonly lender = computed(() => {
    const from = borrowsWeek(this.calendar()) ? this.chain().find(one => !borrowsWeek(one)) : null;
    return from ? this.words.name(from) : null;
  });

  private readonly turn = signal(0);
  protected readonly seasons = answerTo(() => `${this.chain().map(one => one.id).join(' ')} ${this.turn()}`,
    () => forkJoin(this.chain().map(one => this.service.getCalendar(one.id))).pipe(map(found => found.flatMap(one => one.seasons))));

  protected readonly draft = signal<SeasonDraft | null>(null);
  protected readonly changing = signal<CalendarSeason | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected readonly columns = computed<DataColumn<CalendarSeason>[]>(() => {
    const say = (key: string) => this.lang.translate(`calendarManager.${key}`);
    const names = new Map(this.chain().map(one => [one.id, this.words.name(one)]));
    return [
      { key: 'name', label: say('columns.season'), value: row => this.words.name(row), note: row => (row.calendar_id === this.calendar().id ? null : this.lang.translate('calendarManager.from', { name: names.get(row.calendar_id) })) },
      { key: 'days', label: say('columns.days'), value: row => this.words.season(seasonOf(row)) },
      { key: 'hours', label: say('columns.hours'), value: row => this.words.week(seasonOf(row).hours) },
    ];
  });

  protected locked(layer: string | null | undefined): boolean { return isLockedLayer(this.changesets, layer); }
  protected editable(season: CalendarSeason): boolean { return seasonDraft(season) !== null; }
  protected reload(): void { this.turn.update(turn => turn + 1); }
  protected monthName(dates: SeasonDraft['dates'], month: number): string { return dates === 'hijri' ? hijriMonthName(month, this.lang.current()) : this.format.monthName(month); }

  /** A new season begins as Ramadan with the working days of the week. */
  protected begin(season: CalendarSeason | null): void {
    this.changing.set(season);
    this.failed.set(null);
    const hours = Object.fromEntries(Object.keys(weekOf(this.chain())).map(day => [day, [{ start_minute: 600, end_minute: 900 }]]));
    this.draft.set(season ? seasonDraft(season) : { name: '', name_ar: '', dates: 'hijri', start: { month: 9, day: 1 }, end: { month: 9, day: 30 }, hours });
  }

  protected fill(part: Partial<SeasonDraft>): void {
    this.draft.update(draft => draft && { ...draft, ...part });
    this.failed.set(null);
  }

  protected move(end: 'start' | 'end', part: Partial<MonthDay>): void {
    const draft = this.draft();
    if (draft) this.fill({ [end]: { ...draft[end], ...part } });
  }

  protected save(draft: SeasonDraft): void {
    const name = draft.name.trim();
    if (!name) return;
    if (!this.changing() && this.seasons.value()?.some(season => season.calendar_id === this.calendar().id && season.name === name)) {
      this.failed.set(this.lang.translate('calendarManager.seasonExists'));
      return;
    }
    void this.send(this.service.createSeason(this.calendar().id, seasonBody(draft)));
  }

  protected async remove(season: CalendarSeason): Promise<void> {
    if (!await this.dialogs.confirm({
      title: this.lang.translate('calendarManager.removeAsk', { name: this.words.name(season) }), message: this.lang.translate('calendarManager.removeSeason'),
      confirmText: this.lang.translate('calendarManager.remove'), variant: 'danger',
    })) return;
    void this.send(this.service.deleteSeason(this.calendar().id, season.id));
  }

  private async send(request: Observable<unknown>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    try {
      await firstValueFrom(request, { defaultValue: null });
      this.draft.set(null);
      this.done.set(this.lang.translate('calendarManager.saved'));
      this.reload();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'seasonExists'));
    } finally {
      this.busy.set(false);
    }
  }
}
