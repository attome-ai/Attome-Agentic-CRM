import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { type ApiError, LangService, SdkService, TranslatePipe } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { answerTo } from '@attome/xrm/core/query/data';
import { firstValueFrom } from 'rxjs';

/** `attome_api::settings_admin::RegionPreset`. */
export interface RegionPreset {
  code: string;
  name: string;
  name_ar?: string | null;
  currency_code?: string | null;
  time_zone: string;
  /** `gregorian`, `hijri` or `both`. */
  default_date_calendar: string;
  week_start?: string | null;
}

/** `attome_api::settings_admin::RegionSetupView`; without a country there is no language and no calendar yet. */
export interface RegionSetupView {
  country: string | null;
  language: string | null;
  calendar: string | null;
  pack_available: boolean;
  countries: RegionPreset[];
}

export const SETUP_URL = '/api/v1/admin/setup/region';

/** The days as the server names them, and a Sunday to name each of them by. */
const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const SUNDAY = Date.UTC(2026, 0, 4, 12);

/**
 * Country setup (X12-T3): the country the deployment works in, with the
 * language and calendar it starts everybody with. Saving installs the regions
 * pack and sets the deployment's defaults; a country that is new here also
 * brings its currency. It can be run again at any time.
 */
@Component({
  selector: 'xrm-first-run',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, RouterLink, TranslatePipe],
  template: `
    <section class="page-stack">
      <base-page-header [heading]="'firstRun.title' | translate" [lead]="'firstRun.lead' | translate" />
      @if (done(); as country) {
        <div class="notice" data-tone="good" role="status" data-done><i class="las la-check-circle" aria-hidden="true"></i><p>{{ 'firstRun.done' | translate: { country } }}</p>
          <a class="btn btn-sm" routerLink="/xrm/dashboard">{{ 'firstRun.start' | translate }}</a></div>
      }
      @if (failed(); as text) { <p class="notice" data-tone="danger" role="alert"><i class="las la-exclamation-circle" aria-hidden="true"></i>{{ text }}</p> }

      @if (setup.error() && !view()) {
        <base-message kind="error" [text]="setup.error() ?? ''" (retry)="turn.set(turn() + 1)" />
      } @else if (!view()) {
        <base-message kind="loading" />
      } @else if (!view()?.pack_available) {
        <div class="card"><base-message kind="empty" icon="las la-globe" [heading]="'firstRun.missing' | translate" [text]="'firstRun.missingText' | translate" /></div>
      } @else {
        <form class="page-stack" (submit)="$event.preventDefault(); save()">
          <h2 id="setup-country">{{ 'firstRun.country' | translate }}</h2>
          <div class="choice-cards" role="radiogroup" aria-labelledby="setup-country">
            @for (preset of view()?.countries; track preset.code) {
              <label [attr.data-country]="preset.code"><input type="radio" name="country" [value]="preset.code" [checked]="country() === preset.code" (change)="country.set(preset.code)" />
                <strong>{{ nameOf(preset) }}</strong><span class="hint">{{ brings(preset) }}</span>
                @if (view()?.country === preset.code) { <span class="chip" data-tone="good">{{ 'firstRun.now' | translate }}</span> }</label>
            }
          </div>
          <div class="card form-row-2">
            <fieldset class="bare"><legend>{{ 'firstRun.language' | translate }}</legend>
              @for (one of languages; track one) {
                <label class="checkbox-row" [attr.data-language]="one"><input type="radio" name="language" [value]="one" [checked]="language() === one" (change)="language.set(one)" />{{ 'firstRun.lang.' + one | translate }}</label>
              }
              <p class="hint">{{ 'firstRun.languageHint' | translate }}</p></fieldset>
            <fieldset class="bare"><legend>{{ 'firstRun.calendar' | translate }}</legend>
              @for (one of calendars; track one) {
                <label class="checkbox-row" [attr.data-calendar]="one"><input type="radio" name="calendar" [value]="one" [checked]="calendar() === one" (change)="calendar.set(one)" />{{ 'firstRun.cal.' + one | translate }}</label>
              }</fieldset>
          </div>
          <div class="btn-row-inline"><button type="submit" class="btn btn-primary" [disabled]="busy() || !preset()">{{ (view()?.country ? 'firstRun.save' : 'firstRun.setUp') | translate }}</button></div>
        </form>
      }
    </section>
  `,
})
export class FirstRunComponent {
  private readonly sdk = inject(SdkService);
  private readonly lang = inject(LangService);
  private readonly dialogs = inject(DialogService);

  protected readonly languages = ['ar', 'en'];
  protected readonly calendars = ['gregorian', 'hijri', 'both'];

  protected readonly turn = signal(0);
  protected readonly setup = answerTo(() => this.turn() + 1, () => this.sdk.get<RegionSetupView>(SETUP_URL));
  protected readonly view = computed(() => this.setup.value() ?? null);
  /** The deployment's country, else Saudi Arabia, else the first. */
  protected readonly country = linkedSignal(() => {
    const [view, codes] = [this.view(), (this.view()?.countries ?? []).map(preset => preset.code)];
    return [view?.country, 'SA'].find(code => code && codes.includes(code)) ?? codes.at(0) ?? null;
  });
  protected readonly preset = computed(() => this.view()?.countries.find(one => one.code === this.country()) ?? null);
  protected readonly language = linkedSignal(() => this.view()?.language ?? 'ar');
  /** Another country starts with its own calendar. */
  protected readonly calendar = linkedSignal(() => {
    const [view, preset] = [this.view(), this.preset()];
    return (view?.country === preset?.code ? view?.calendar : null) ?? preset?.default_date_calendar ?? 'gregorian';
  });

  protected readonly busy = signal(false);
  protected readonly done = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);

  protected nameOf(preset: RegionPreset): string { return (this.lang.current() === 'ar' && preset.name_ar) || preset.name; }

  protected brings(preset: RegionPreset): string {
    const day = Math.max(0, WEEK.indexOf(preset.week_start ?? 'sun'));
    const locale = this.lang.intlLocale();
    const zone = new Intl.DateTimeFormat(locale, { timeZone: preset.time_zone, timeZoneName: 'long' }).formatToParts(SUNDAY);
    return this.lang.translate('firstRun.brings', {
      currency: this.currencyOf(preset),
      zone: zone.find(part => part.type === 'timeZoneName')?.value ?? preset.time_zone,
      day: new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(SUNDAY + day * 86_400_000),
    });
  }

  private currencyOf(preset: RegionPreset): string {
    const code = preset.currency_code;
    return code ? new Intl.DisplayNames(this.lang.intlLocale(), { type: 'currency' }).of(code) ?? code : '—';
  }

  protected async save(): Promise<void> {
    const preset = this.preset();
    const before = this.view()?.country;
    if (!preset || this.busy()) return;
    const country = this.nameOf(preset);
    if (before && before !== preset.code && !await this.dialogs.confirm({
      title: this.lang.translate('firstRun.ask', { country }),
      message: this.lang.translate('firstRun.askText', { currency: this.currencyOf(preset) }),
      confirmText: this.lang.translate('firstRun.askYes'),
    })) return;
    this.busy.set(true);
    this.done.set(null);
    this.failed.set(null);
    const language = this.language();
    try {
      await firstValueFrom(this.sdk.post<RegionSetupView>(SETUP_URL, { body: { country: preset.code, language, calendar: this.calendar() } }));
      this.turn.update(turn => turn + 1);
      this.done.set(country);
      // The person who sets it up starts in its language too; later it is only the others' first one.
      if (!before) void this.lang.set(language);
    } catch (error) {
      this.failed.set(this.lang.errorText(error as ApiError));
    } finally {
      this.busy.set(false);
    }
  }
}
