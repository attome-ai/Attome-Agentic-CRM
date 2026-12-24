import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { type DataColumn, DataTableComponent, MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';

import { CalendarDetailComponent } from './calendar-detail.component';
import { CalendarFormComponent } from './calendar-form.component';
import { CalendarWords, chainOf, weekOf } from './calendar-words';
import { type CountryApplied, CountryCalendarsComponent } from './country-calendars.component';

/** The calendars people work to (D-404, Z12-T13); `?id=` opens one of them, `&tab=` one of its parts. */
@Component({
  selector: 'xrm-calendar-manager',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CalendarDetailComponent, CalendarFormComponent, CountryCalendarsComponent, DataTableComponent, MessageComponent, PageHeaderComponent, TranslatePipe],
  template: `
    <section class="page-stack">
      @if (said(); as text) { <p class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (id()) {
        @if (calendar(); as open) {
          <xrm-calendar-detail [calendar]="open" [calendars]="calendars.value() ?? []" [tab]="tab()" (edit)="form.set(open)" (removed)="gone(open)" />
        } @else {
          <base-page-header [heading]="'calendarManager.title' | translate" [crumb]="'calendarManager.title' | translate" crumbLink="/xrm/admin/calendars" />
          @if (calendars.error(); as text) { <base-message kind="error" [text]="text" (retry)="reload()" /> }
          @else if (!calendars.value()) { <base-message kind="loading" /> }
          @else { <div class="card"><base-message kind="empty" icon="las la-calendar" [heading]="'calendarManager.missing' | translate" [text]="'calendarManager.missingText' | translate" /></div> }
        }
      } @else {
        <base-page-header [heading]="'calendarManager.title' | translate" [lead]="'calendarManager.lead' | translate">
          <button type="button" class="btn" data-open-packs (click)="countries.set(true)">{{ 'calendarManager.countries' | translate }}</button>
          <button type="button" class="btn btn-primary" data-new (click)="form.set('new')">{{ 'calendarManager.add' | translate }}</button>
        </base-page-header>
        <base-data-table testId="calendars" sort="name" [columns]="columns()" [rows]="calendars.value()" [error]="calendars.error()" (retry)="reload()"
                         [label]="'calendarManager.title' | translate" [emptyHeading]="'calendarManager.none' | translate" [emptyText]="'calendarManager.noneText' | translate" />
      }
      @if (form(); as what) { <xrm-calendar-form [calendar]="what === 'new' ? null : what" [calendars]="calendars.value() ?? []" (saved)="saved($event)" (closed)="form.set(null)" /> }
      @if (countries()) { <xrm-country-calendars [calendars]="calendars.value() ?? []" (applied)="applied($event)" (closed)="countries.set(false)" /> }
    </section>
  `,
})
export class CalendarManagerComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly words = inject(CalendarWords);

  /** The calendar that is open. */
  readonly id = input<string>();
  readonly tab = input<string>();

  private readonly turn = signal(0);
  protected readonly calendars = answerTo(() => this.turn() + 1, () => this.service.listCalendars());
  protected readonly calendar = computed(() => this.calendars.value()?.find(one => one.id === this.id()) ?? null);
  protected readonly form = signal<CalendarAdminItem | 'new' | null>(null);
  protected readonly countries = signal(false);
  /** What was just done, said on the page it belongs to (a calendar's, or the list) and nowhere after. */
  private readonly done = signal<{ at: string | null; words: string } | null>(null);
  protected readonly said = computed(() => (this.done()?.at === (this.id() ?? null) ? this.done()?.words ?? null : null));

  protected readonly columns = computed<DataColumn<CalendarAdminItem>[]>(() => {
    const say = (key: string) => this.lang.translate(`calendarManager.${key}`);
    const all = this.calendars.value() ?? [];
    return [
      { key: 'name', label: say('name'), value: row => this.words.name(row), link: row => `/xrm/admin/calendars?id=${row.id}` },
      { key: 'week', label: say('week'), value: row => this.words.week(weekOf(chainOf(row, all))) },
      { key: 'zone', label: say('columns.zone'), value: row => row.tz.replaceAll('_', ' ') },
      { key: 'parent', label: say('columns.parent'), value: row => { const parent = chainOf(row, all).at(1); return parent ? this.words.name(parent) : null; }, wideOnly: true },
      { key: 'default', label: say('columns.use'), kind: 'status', value: row => (row.is_default ? say('default') : null), tone: () => 'accent' },
    ];
  });

  protected reload(): void { this.turn.update(turn => turn + 1); }

  protected saved(calendar: CalendarAdminItem): void {
    this.form.set(null);
    this.open(calendar.id, this.lang.translate('calendarManager.saved'));
  }

  protected applied({ calendar, words }: CountryApplied): void {
    this.countries.set(false);
    this.open(calendar, words);
  }

  protected gone(calendar: CalendarAdminItem): void {
    this.reload();
    this.done.set({ at: null, words: this.lang.translate('calendarManager.deleted', { name: this.words.name(calendar) }) });
    void this.router.navigate(['/xrm/admin/calendars']);
  }

  private open(id: string, words: string): void {
    this.reload();
    this.done.set({ at: id, words });
    if (this.id() !== id) void this.router.navigate(['/xrm/admin/calendars'], { queryParams: { id } });
  }
}
