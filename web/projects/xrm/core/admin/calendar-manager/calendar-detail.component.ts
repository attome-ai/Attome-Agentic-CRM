import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { LangService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MenuComponent, PageHeaderComponent } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, ChangesetContextService } from '@attome/xrm/core/admin/data';
import { isLockedLayer, OwnerLayerBadgeComponent } from '@attome/xrm/core/generic/components';
import { firstValueFrom } from 'rxjs';

import { CalendarDaysComponent } from './calendar-days.component';
import { CalendarFeedsComponent } from './calendar-feeds.component';
import { CalendarHoursComponent } from './calendar-hours.component';
import { CalendarPeopleComponent } from './calendar-people.component';
import { CalendarWords, chainOf } from './calendar-words';

const TABS = ['days', 'hours', 'people', 'feeds'] as const;
type Tab = (typeof TABS)[number];

/** One calendar: its days off, its hours, who works to it and the online calendars it reads. */
@Component({
  selector: 'xrm-calendar-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CalendarDaysComponent, CalendarFeedsComponent, CalendarHoursComponent, CalendarPeopleComponent, MenuComponent, OwnerLayerBadgeComponent, PageHeaderComponent,
    TranslatePipe,
  ],
  host: { class: 'page-stack' },
  template: `
    <base-page-header [heading]="words.name(calendar())" [lead]="calendar().description ?? ''" [crumb]="'calendarManager.title' | translate" crumbLink="/xrm/admin/calendars">
      @if (calendar().is_default) { <span titleNote class="chip" data-tone="accent" data-default>{{ 'calendarManager.default' | translate }}</span> }
      @if (locked()) { <xrm-owner-layer-badge titleNote [layer]="calendar().owner_layer" /> }
      @if (!locked()) {
        <button type="button" class="btn" data-edit (click)="edit.emit()">{{ 'calendarManager.settings' | translate }}</button>
        <base-menu iconOnly icon="las la-ellipsis-h" buttonClass="btn icon-btn" testId="calendar-more" [label]="'ui.moreActions' | translate">
          <button type="button" role="menuitem" class="danger" data-delete (click)="remove()">{{ 'calendarManager.delete' | translate }}</button>
        </base-menu>
      }
    </base-page-header>
    @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
    <div role="tablist" [attr.aria-label]="words.name(calendar())">
      @for (one of tabs; track one) {
        <button type="button" role="tab" [id]="'calendar-tab-' + one" aria-controls="calendar-panel" [attr.aria-selected]="shown() === one" [attr.data-tab]="one" (click)="show(one)">{{ 'calendarManager.tab.' + one | translate }}</button>
      }
    </div>
    <div role="tabpanel" id="calendar-panel" [attr.aria-labelledby]="'calendar-tab-' + shown()">
      @switch (shown()) {
        @case ('days') { <xrm-calendar-days [calendar]="calendar()" [chain]="chain()" /> }
        @case ('hours') { <xrm-calendar-hours [calendar]="calendar()" [chain]="chain()" (edit)="edit.emit()" /> }
        @case ('people') { <xrm-calendar-people [calendar]="calendar()" /> }
        @case ('feeds') { <xrm-calendar-feeds [calendar]="calendar()" /> }
      }
    </div>
  `,
})
export class CalendarDetailComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);
  private readonly changesets = inject(ChangesetContextService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly words = inject(CalendarWords);

  readonly calendar = input.required<CalendarAdminItem>();
  readonly calendars = input.required<readonly CalendarAdminItem[]>();
  /** The part of the page the address names. */
  readonly tab = input<string>();
  readonly edit = output();
  readonly removed = output();

  protected readonly tabs = TABS;
  protected readonly shown = computed<Tab>(() => TABS.find(one => one === this.tab()) ?? 'days');
  protected readonly chain = computed(() => chainOf(this.calendar(), this.calendars()));
  protected readonly locked = computed(() => isLockedLayer(this.changesets, this.calendar().owner_layer));
  protected readonly failed = signal<string | null>(null);

  protected show(tab: Tab): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab: tab === 'days' ? null : tab }, queryParamsHandling: 'merge' });
  }

  protected async remove(): Promise<void> {
    const calendar = this.calendar();
    if (!await this.dialogs.confirm({
      title: this.lang.translate('calendarManager.deleteAsk', { name: this.words.name(calendar) }), message: this.lang.translate('calendarManager.deleteText'),
      confirmText: this.lang.translate('calendarManager.delete'), variant: 'danger',
    })) return;
    this.failed.set(null);
    try {
      await firstValueFrom(this.service.deleteCalendar(calendar.id), { defaultValue: undefined });
      this.removed.emit();
    } catch (error) {
      this.failed.set(this.words.fault(error, 'inUse'));
    }
  }
}
