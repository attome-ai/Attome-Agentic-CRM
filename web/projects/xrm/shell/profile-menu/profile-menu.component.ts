import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService, Lang, LangService, ThemeMode, ThemeService, TranslatePipe, UserPreferencesService } from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { PopoverComponent } from '@attome/base/ui';
import { PersonalSettingsService } from '../settings/personal-settings.service';

/**
 * The signed-in person's own menu: who they are, their settings, the theme
 * and the language, and signing out.
 *
 * It is on every signed-in page, so it is also what hands the person's time
 * zone to `UserPreferencesService`, which every date is written with.
 */
@Component({
  selector:   'xrm-profile-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PopoverComponent, RouterLink, TranslatePipe],
  styleUrls: ['./profile-menu.component.css'],
  templateUrl: './profile-menu.component.html',
})
export class ProfileMenuComponent {
  private readonly auth          = inject(AuthService);
  private readonly themeService  = inject(ThemeService);
  private readonly langService   = inject(LangService);
  private readonly userPrefs     = inject(UserPreferencesService);
  private readonly dialog        = inject(DialogService);
  private readonly personal      = inject(PersonalSettingsService);

  readonly themes: readonly { mode: ThemeMode; icon: string; nameKey: string }[] = [
    { mode: 'light', icon: 'las la-sun', nameKey: 'shell.themeLight' },
    { mode: 'dark', icon: 'las la-moon', nameKey: 'shell.themeDark' },
    { mode: 'auto', icon: 'las la-desktop', nameKey: 'shell.themeSystem' },
  ];
  /** The person's own pages. */
  readonly pages: readonly { route: string; icon: string; nameKey: string; testId: string }[] = [
    { route: '/xrm/me/settings', icon: 'las la-cog', nameKey: 'shell.mySettings', testId: 'profile-settings' },
    { route: '/xrm/me/notifications', icon: 'las la-bell', nameKey: 'shell.notificationSettings', testId: 'profile-notification-settings' },
    { route: '/xrm/me/security', icon: 'las la-lock', nameKey: 'shell.mySecurity', testId: 'profile-security' },
    { route: '/xrm/me/access', icon: 'las la-key', nameKey: 'shell.myAccess', testId: 'profile-access' },
    { route: '/xrm/me/impersonation', icon: 'las la-user-secret', nameKey: 'impersonationAccess.title', testId: 'profile-impersonation' },
    { route: '/xrm/me/background-work', icon: 'las la-tasks', nameKey: 'shell.myBackgroundWork', testId: 'profile-background-work' },
    { route: '/xrm/me/favourites', icon: 'las la-star', nameKey: 'shell.favourites', testId: 'profile-favourites' },
  ];

  readonly themeMode   = this.themeService.mode;
  readonly currentLang = this.langService.current;
  readonly languages = this.langService.languages;

  private profileFetchedFor: string | null = null;

  constructor() {
    // The session endpoint carries the person's name and time zone, so this
    // needs no right to read account records (it answered 403 to everyone
    // but an administrator). Without a zone, `LocalDatePipe` falls back to
    // the browser's.
    effect(() => {
      const userId = this.auth.userId();
      const profile = this.auth.profile();
      if (!userId) {
        this.userPrefs.setTimezone(null);
        return;
      }
      if (profile) {
        // B11: a time zone chosen in Settings wins over the account's own.
        if (!this.personal.isSet('core.time_zone')) this.userPrefs.setTimezone(profile.timezone ?? null);
        return;
      }
      // A fresh sign-in answers with the user id only.
      if (userId === this.profileFetchedFor) return;
      this.profileFetchedFor = userId;
      this.auth.bootstrapSession().subscribe();
    });
  }

  /** The person's name, else their email. */
  readonly personName = computed(() => this.auth.profile()?.user_name || this.auth.profile()?.email || '');
  readonly email = computed(() => this.auth.profile()?.email ?? '');
  readonly initial = computed(() => (this.personName() || 'U').slice(0, 1).toUpperCase());
  /**
   * NGB-1.1: a failed sign-out is never silent — on a shared machine the user
   * would walk away from a live session. Say so, and offer a retry.
   */
  logout(): void {
    this.auth.logout().subscribe({
      error: async () => {
        const retry = await this.dialog.confirm({
          title:       this.langService.translate('shell.signOutFailedTitle'),
          message:     this.langService.translate('shell.signOutFailed'),
          confirmText: this.langService.translate('shell.signOutRetry'),
          variant:     'danger',
        });
        if (retry) this.logout();
      },
    });
  }

  setThemeMode(mode: ThemeMode): void { this.personal.chooseTheme(mode); }

  setLang(lang: Lang): void { this.personal.chooseLanguage(lang); }
}
