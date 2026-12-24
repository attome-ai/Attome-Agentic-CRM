import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { LangService, LocalFormat, TranslatePipe } from '@attome/base';
import { MessageComponent, ModalComponent } from '@attome/base/ui';
import { AdminService, type CalendarAdminItem, type CalendarPack } from '@attome/xrm/core/admin/data';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

import { CalendarWords } from './calendar-words';

/** The country calendar that was added or brought up to date, and what to say about it. */
export interface CountryApplied { calendar: string; words: string }

/** Countries with their public holidays, ready to be added as a calendar or to bring one up to date. */
@Component({
  selector: 'xrm-country-calendars',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, ModalComponent, TranslatePipe],
  template: `
    <base-modal wide testId="country-calendars" [open]="true" [heading]="'calendarManager.countries' | translate" [lead]="'calendarManager.countriesLead' | translate" (closed)="closed.emit()">
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }
      @if (packs.error(); as text) { <base-message kind="error" [text]="text" (retry)="turn.set(turn() + 1)" /> }
      @else if (!packs.value()) { <base-message kind="loading" /> }
      @else {
        <ul class="row-list">
          @for (pack of packs.value(); track pack.code) {
            <li [attr.data-pack]="pack.code">
              <div class="row-text"><strong>{{ words.name(pack) }}</strong>
                <span class="row-note">{{ holidays(pack) }}</span>
                <span class="row-note">{{ 'calendarManager.reviewed' | translate: { year: format.year(pack.reviewed_for_year + '-01-01', 'gregorian') } }} · <a [href]="pack.source_url" target="_blank" rel="noopener noreferrer">{{ 'calendarManager.source' | translate }}</a></span></div>
              <button type="button" class="btn" [disabled]="busy()" (click)="use(pack)">{{ (has(pack) ? 'calendarManager.bringUpToDate' : 'calendarManager.addCountry') | translate }}</button>
            </li>
          }
        </ul>
      }
    </base-modal>
  `,
})
export class CountryCalendarsComponent {
  private readonly service = inject(AdminService);
  private readonly lang = inject(LangService);
  protected readonly format = inject(LocalFormat);
  protected readonly words = inject(CalendarWords);

  readonly calendars = input.required<readonly CalendarAdminItem[]>();
  readonly applied = output<CountryApplied>();
  readonly closed = output();

  protected readonly turn = signal(0);
  protected readonly packs = answerTo(() => this.turn() + 1, () => this.service.listPacks());
  protected readonly busy = signal(false);
  protected readonly failed = signal<string | null>(null);

  protected has(pack: CalendarPack): boolean { return this.calendars().some(one => one.country_code === pack.country_code); }

  protected holidays(pack: CalendarPack): string {
    return this.format.list(this.lang.current() === 'ar' && pack.holidays_ar?.length ? pack.holidays_ar : pack.holidays);
  }

  protected async use(pack: CalendarPack): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(null);
    try {
      const { calendar_id, created, rules_changed, seasons_changed } = await firstValueFrom(this.service.applyPack(pack.code));
      const count = rules_changed + seasons_changed;
      this.applied.emit({ calendar: calendar_id, words: this.lang.translate(created ? 'calendarManager.countryAdded' : 'calendarManager.countryChanged', { name: this.words.name(pack), count, n: this.format.number(count) }) });
    } catch (error) {
      this.failed.set(this.words.fault(error, 'nameUsed'));
    } finally {
      this.busy.set(false);
    }
  }
}
