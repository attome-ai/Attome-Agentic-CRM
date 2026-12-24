import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ApiError, LangService, TranslatePipe } from '@attome/base';
import { MessageComponent, PageHeaderComponent } from '@attome/base/ui';
import { MenuService } from '@attome/xrm/core/admin/data';
import { PersonalKey, PersonalSettingsService } from '@attome/xrm/shell';

/** How each setting is chosen. */
type Control = 'segments' | 'list' | 'switch';

interface Setting {
  key: PersonalKey;
  control: Control;
  /** The fixed choices; the time zones and start pages are looked up. */
  options?: readonly string[];
}

/** The settings by what they are about, in the order the page shows them. */
const SECTIONS: readonly { title: string; settings: readonly Setting[] }[] = [
  {
    title: 'settingsPage.languageAndDates',
    settings: [
      { key: 'core.locale', control: 'segments', options: ['en-US', 'ar-SA'] },
      { key: 'core.time_zone', control: 'list' },
      { key: 'core.calendar', control: 'segments', options: ['gregorian', 'hijri', 'both'] },
      { key: 'core.digits', control: 'segments', options: ['latn', 'arab'] },
      { key: 'core.date_format', control: 'segments', options: ['dmy', 'mdy', 'ymd'] },
    ],
  },
  {
    title: 'settingsPage.look',
    settings: [
      { key: 'core.theme', control: 'segments', options: ['auto', 'light', 'dark'] },
      { key: 'core.text_size', control: 'segments', options: ['normal', 'large'] },
      { key: 'core.reduced_motion', control: 'switch' },
    ],
  },
  {
    title: 'settingsPage.work',
    settings: [
      { key: 'core.start_page', control: 'list' },
      { key: 'core.simple_mode', control: 'switch' },
    ],
  },
];

/** The catalogue key of a setting's label: `core.time_zone` -> `settingsPage.time_zone`. */
export function labelKey(key: string): string {
  return `settingsPage.${key.replace(/^core\./, '')}`;
}

/** The catalogue key of one choice: `settingsPage.option.hijri`. */
export function optionKey(option: string): string {
  return `settingsPage.option.${option.replace(/[^a-z0-9]/gi, '_')}`;
}

/** Every time zone this browser knows, by name. */
function timeZones(): string[] {
  const known = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  return known.length ? known : [Intl.DateTimeFormat().resolvedOptions().timeZone];
}

/**
 * "Settings" (B11-T2): the signed-in person's language, time zone, calendar,
 * digits, date order, start page, theme, text size and motion. Each change
 * saves at once and applies without a reload; a value set by the
 * organization or deployment is shown as such until the person overrides it.
 */
@Component({
  selector: 'xrm-personal-settings-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, PageHeaderComponent, TranslatePipe],
  styleUrl: './personal-settings-page.component.css',
  templateUrl: './personal-settings-page.component.html',
})
export class PersonalSettingsPageComponent implements OnInit {
  protected readonly svc = inject(PersonalSettingsService);
  private readonly lang = inject(LangService);
  private readonly menu = inject(MenuService);

  readonly loading = signal(true);
  readonly loadError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly savedKey = signal<string | null>(null);
  readonly busyKey = signal<string | null>(null);

  readonly sections = computed(() => SECTIONS.map(section => ({
    title: section.title,
    rows: section.settings.map(setting => {
      const stored = this.svc.byKey().get(setting.key);
      return {
        ...setting,
        value: stored?.value,
        source: stored?.source ?? 'default',
        choices: setting.options ? [] : this.choices(setting.key, stored?.value),
      };
    }),
  })));

  readonly labelKey = labelKey;
  readonly optionKey = optionKey;

  ngOnInit(): void {
    this.menu.load();
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.svc.load().subscribe({
      next: () => this.loading.set(false),
      error: (e: ApiError) => { this.loadError.set(this.lang.errorText(e)); this.loading.set(false); },
    });
  }

  save(key: PersonalKey, value: unknown): void {
    if (this.busyKey()) return;
    this.busyKey.set(key);
    this.error.set(null);
    this.svc.save(key, value).subscribe({
      next: () => { this.busyKey.set(null); this.savedKey.set(key); },
      error: (e: ApiError) => {
        this.busyKey.set(null);
        this.error.set(this.lang.errorText(e));
      },
    });
  }

  /** The time zones, or the pages of the person's own menu; what is stored is always among them. */
  private choices(key: PersonalKey, stored: unknown): { value: string; name: string; group?: string }[] {
    const all = key === 'core.time_zone'
      ? timeZones().map(zone => ({ value: zone, name: zone.replace(/_/g, ' ') }))
      : this.menu.pages().map(page => ({ value: page.route, name: [...page.where, page.name].join(' › ') }));
    const value = typeof stored === 'string' ? stored : '';
    return value && !all.some(choice => choice.value === value) ? [{ value, name: value }, ...all] : all;
  }
}
