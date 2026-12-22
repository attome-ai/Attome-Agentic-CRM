import {
  ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, signal, viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  AuthService, Lang, LangService, ThemeMode, ThemeService, TourService, TranslatePipe,
  UserPreferencesService,
} from '@attome/base';
import { DialogService } from '@attome/base/dialog';
import { PersonalSettingsService } from '../settings/personal-settings.service';

/**
 * The header's avatar button and its profile dropdown — theme, language and
 * sign-out (D-315).
 *
 * Extracted whole from `ShellComponent`. The panel is `position: fixed` and
 * measured against its anchor, which is why `positionProfilePanel()` and the
 * resize handler come with it; the anchor is now this component's host element
 * rather than the `.hdr-wrap` div it replaces. Those are the same rectangle —
 * the panel is out of flow, so it never contributed to the wrapper's box.
 *
 * D-404 / M83 Phase 1: also the one place that resolves the signed-in user's
 * own `user_account.timezone` into `UserPreferencesService` — this
 * component is mounted for every authenticated page, so it is a natural,
 * already-live hook rather than a new app-wide bootstrap mechanism. `@attome
 * /base`'s `LocalDatePipe` reads that signal; nothing here renders a date
 * itself.
 */
@Component({
  selector:   'xrm-profile-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, RouterLink],
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(window:resize)':  'onWindowResize()',
  },
  styleUrls: ['../header-dropdown.css', './profile-menu.component.css'],
  templateUrl: './profile-menu.component.html',
})
export class ProfileMenuComponent {
  private readonly auth          = inject(AuthService);
  private readonly themeService  = inject(ThemeService);
  private readonly langService   = inject(LangService);
  private readonly host          = inject(ElementRef<HTMLElement>);
  private readonly userPrefs     = inject(UserPreferencesService);
  private readonly dialog        = inject(DialogService);
  private readonly personal      = inject(PersonalSettingsService);
  private readonly tours         = inject(TourService);
  private readonly router        = inject(Router);

  readonly isOpen = signal(false);
  readonly profilePanelRef = viewChild<ElementRef<HTMLElement>>('profilePanel');

  // NGB-4.1: the service exposes the signal directly, so the template reads the
  // same value without an observable bridge.
  readonly themeMode   = this.themeService.mode;
  readonly currentLang = this.langService.current;
  readonly languages = this.langService.languages;

  private profileFetchedFor: string | null = null;

  /** B14-T1: shows this page's guided tour again. */
  replayTour(): void {
    this.isOpen.set(false);
    void this.tours.replayFor(this.router.url).catch(() => undefined);
  }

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

  toggle(): void {
    const opening = !this.isOpen();
    this.isOpen.set(opening);
    if (opening) requestAnimationFrame(() => this.positionPanel());
  }

  onDocumentClick(e: MouseEvent): void {
    if (this.isOpen() && !this.host.nativeElement.contains(e.target)) {
      this.isOpen.set(false);
    }
  }

  onWindowResize(): void {
    if (this.isOpen()) this.positionPanel();
  }

  setThemeMode(mode: ThemeMode): void { this.personal.chooseTheme(mode); }

  setLang(lang: Lang): void {
    this.personal.chooseLanguage(lang);
    requestAnimationFrame(() => this.positionPanel());
  }

  private positionPanel(): void {
    const anchor = this.host.nativeElement as HTMLElement | undefined;
    const panel = this.profilePanelRef()?.nativeElement;
    if (!anchor || !panel) return;

    const margin = 12;
    const anchorRect = anchor.getBoundingClientRect();
    const panelWidth = Math.min(260, window.innerWidth - margin * 2);
    const left = Math.min(
      Math.max(anchorRect.right - panelWidth, margin),
      window.innerWidth - panelWidth - margin,
    );
    const top = Math.min(anchorRect.bottom + 10, window.innerHeight - margin);

    panel.style.width = `${panelWidth}px`;
    panel.style.left = `${left}px`;
    panel.style.right = 'auto';
    panel.style.top = `${top}px`;
    panel.style.maxHeight = `${Math.max(0, window.innerHeight - top - margin)}px`;
    panel.style.overflowY = 'auto';
  }
}
