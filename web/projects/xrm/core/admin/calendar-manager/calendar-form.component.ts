import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { TranslatePipe, UserPreferencesService } from '@attome/base';
import { ComboComponent, ModalComponent } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, type CalendarMutation } from '@attome/xrm/core/admin/data';
import { timeZoneOptions } from '@attome/xrm/core/entity/shared';
import { firstValueFrom } from 'rxjs';

import { borrowsWeek, CalendarWords, calendarBody, chainOf, type WeekHours, weekBody, weekOf } from './calendar-words';
import { WeekHoursComponent } from './week-hours.component';

/** A usual week where there is no calendar yet to take one from. */
const USUAL: WeekHours = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu'].map(day => [day, [{ start_minute: 480, end_minute: 960 }]]));

interface Entered { name: string; name_ar: string; tz: string | null; parent: string; about: string; everybody: boolean; borrowed: boolean; week: WeekHours }

/** Begins a calendar, or changes one: its names, its time zone, what it builds on and its working week. */
@Component({
  selector: 'xrm-calendar-form',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComboComponent, ModalComponent, TranslatePipe, WeekHoursComponent],
  template: `
    <base-modal side testId="calendar-form" [open]="true" [heading]="calendar() ? ('calendarManager.edit' | translate: { name: words.name(calendar()!) }) : ('calendarManager.add' | translate)" (closed)="closed.emit()">
      <form id="calendar-form" class="field-stack" (submit)="$event.preventDefault(); save()">
        <label class="field"><span>{{ 'calendarManager.name' | translate }}</span>
          <input required maxlength="120" data-calendar-name [value]="entered().name" (input)="fill({ name: $any($event.target).value })" /></label>
        <label class="field"><span>{{ 'calendarManager.nameAr' | translate }}</span>
          <input dir="rtl" lang="ar" maxlength="120" [value]="entered().name_ar" (input)="fill({ name_ar: $any($event.target).value })" /></label>
        <div class="field"><label for="calendar-zone">{{ 'calendarManager.columns.zone' | translate }}</label>
          <base-combo inputId="calendar-zone" required testId="calendar-zone" [options]="zones" [value]="entered().tz" (valueChange)="fill({ tz: $event })" /></div>
        @if (parents().length) {
          <label class="field"><span>{{ 'calendarManager.columns.parent' | translate }}</span>
            <select data-calendar-parent [value]="entered().parent" (change)="fill({ parent: $any($event.target).value })">
              <option value="" [selected]="!entered().parent">{{ 'calendarManager.noParent' | translate }}</option>
              @for (one of parents(); track one.id) { <option [value]="one.id" [selected]="one.id === entered().parent">{{ words.name(one) }}</option> }
            </select>
            <span class="hint">{{ 'calendarManager.parentHint' | translate }}</span></label>
        }
        <label class="field"><span>{{ 'calendarManager.about' | translate }}</span>
          <input maxlength="500" [value]="entered().about" (input)="fill({ about: $any($event.target).value })" /></label>
        <label class="checkbox-row"><input type="checkbox" data-calendar-everybody [checked]="entered().everybody" (change)="fill({ everybody: $any($event.target).checked })" />{{ 'calendarManager.everybody' | translate }}</label>
        <fieldset><legend>{{ 'calendarManager.week' | translate }}</legend>
          @if (parent(); as from) {
            <label class="checkbox-row"><input type="checkbox" data-calendar-borrows [checked]="entered().borrowed" (change)="fill({ borrowed: $any($event.target).checked })" />{{ 'calendarManager.sameWeek' | translate: { name: words.name(from) } }}</label>
          }
          @if (!parent() || !entered().borrowed) { <xrm-week-hours [week]="entered().week" (weekChange)="fill({ week: $event })" /> }
        </fieldset>
        @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      </form>
      <ng-container modalActions>
        <button type="button" class="btn" (click)="closed.emit()">{{ 'work.keep' | translate }}</button>
        <button type="submit" form="calendar-form" class="btn btn-primary" data-calendar-save [disabled]="busy()">{{ (calendar() ? 'calendarManager.save' : 'calendarManager.create') | translate }}</button>
      </ng-container>
    </base-modal>
  `,
})
export class CalendarFormComponent {
  private readonly service = inject(AdminService);
  private readonly prefs = inject(UserPreferencesService);
  protected readonly words = inject(CalendarWords);

  /** The calendar to change; without one a new calendar begins. */
  readonly calendar = input<CalendarAdminItem | null>(null);
  readonly calendars = input.required<readonly CalendarAdminItem[]>();
  readonly saved = output<CalendarAdminItem>();
  readonly closed = output();

  protected readonly zones = timeZoneOptions();
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);
  private readonly typed = signal<Partial<Entered>>({});
  protected readonly entered = computed<Entered>(() => ({ ...this.given(), ...this.typed() }));

  /** Every calendar that does not build on this one. */
  protected readonly parents = computed(() => {
    const own = this.calendar();
    return this.calendars().filter(one => !own || !chainOf(one, this.calendars()).some(link => link.id === own.id));
  });
  protected readonly parent = computed(() => this.parents().find(one => one.id === this.entered().parent) ?? null);

  private readonly given = computed<Entered>(() => {
    const [own, all] = [this.calendar(), this.calendars()];
    if (!own) {
      const usual = all.find(one => one.is_default);
      const week = usual ? weekOf(chainOf(usual, all)) : {};
      const tz = usual?.tz ?? this.prefs.timezone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      return { name: '', name_ar: '', tz, parent: '', about: '', everybody: !all.length, borrowed: true, week: Object.keys(week).length ? week : USUAL };
    }
    return {
      name: own.name, name_ar: own.name_ar ?? '', tz: own.tz, parent: own.parent_calendar_id ?? '', about: own.description ?? '',
      everybody: own.is_default, borrowed: borrowsWeek(own), week: weekOf(chainOf(own, all)),
    };
  });

  protected fill(part: Partial<Entered>): void {
    this.typed.update(typed => ({ ...typed, ...part }));
    this.failed.set(null);
  }

  protected async save(): Promise<void> {
    const [own, { name, name_ar, tz, about, everybody, borrowed, week }, parent] = [this.calendar(), this.entered(), this.parent()];
    if (this.busy() || !name.trim() || !tz) return;
    const changes: CalendarMutation = {
      name: name.trim(), name_ar: name_ar.trim() || null, tz, parent_calendar_id: parent?.id ?? null, description: about.trim() || null, is_default: everybody,
      ...(parent && borrowed ? { working_days: [], hours: {} } : weekBody(week)),
    };
    this.busy.set(true);
    try {
      this.saved.emit(await firstValueFrom(own ? this.service.updateCalendar(own.id, calendarBody(own, changes)) : this.service.createCalendar(changes)));
    } catch (error) {
      this.failed.set(this.words.fault(error, 'nameUsed'));
    } finally {
      this.busy.set(false);
    }
  }
}
