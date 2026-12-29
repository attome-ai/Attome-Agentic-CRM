import {
  ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, effect, inject, signal, viewChild,
} from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import {
  AuthService, BrandService, CommandRegistry, IdleSessionService, IdleWarningComponent,
  ScreenService, ShortcutRegistry, TranslatePipe, UiTextOverrides, isTypingTarget,
} from '@attome/base';
import { ModalComponent } from '@attome/base/ui';
import { HOME_ROUTE, AppContextService, listedType, MenuService } from '@attome/xrm/core/admin/data';
// B18-T10: loaded only by the header's `@defer` block.
import { SyncProblemsComponent, SyncStatusComponent } from '@attome/xrm/offline';
import { BottomBarComponent } from '../bottom-bar/bottom-bar.component';
import { ChangesetIndicatorComponent } from '../changeset-indicator/changeset-indicator.component';
import { CommandPaletteComponent } from '../command-palette/command-palette.component';
import { CopilotLauncherComponent } from '../copilot-launcher/copilot-launcher.component';
import { CreateMenuComponent } from '../create-menu/create-menu.component';
import { FavouritesService } from '../favourites/favourites.service';
import { FirstRunPromptComponent } from '../first-run-prompt/first-run-prompt.component';
import { HelpMenuComponent } from '../help-menu/help-menu.component';
import { ImpersonationBannerComponent } from '../impersonation-banner/impersonation-banner.component';
import { NotificationBellComponent } from '../notification-bell/notification-bell.component';
import { ProfileMenuComponent } from '../profile-menu/profile-menu.component';
import { WebVitals } from '../services/web-vitals.service';
import { PersonalSettingsService } from '../settings/personal-settings.service';
import { ShellSidebarComponent } from '../shell-sidebar/shell-sidebar.component';
import { SoftphoneLauncherComponent } from '../softphone-launcher/softphone-launcher.component';
import { StatusBannerComponent } from '../status-banner/status-banner.component';
import { TourOverlayComponent } from '../tour-overlay/tour-overlay.component';
import { WorkspaceBannerComponent } from '../workspace-banner/workspace-banner.component';
import { WorkspacePickerComponent } from '../workspace-picker/workspace-picker.component';

/** AA14-T6: how long after the first navigation the shell's tools wait. */
export const SHELL_TOOLS_DELAY_MS = 800;
/** AA14-T6: and then how long at most for an idle moment. */
export const SHELL_TOOLS_IDLE_TIMEOUT_MS = 2_000;
/** Two presses of Shift this close together open the search. */
const DOUBLE_SHIFT_MS = 300;

/**
 * The frame around every signed-in page: the menu along the side, the top bar
 * and the page itself. On a phone the menu moves into a bar at the bottom, and
 * the top bar says where you are.
 *
 * The top bar holds one search, "Create", the copilot, alerts, help and the
 * person's own menu. The tools of somebody who builds (the open changeset, the
 * workspace) show in Administration only.
 */
@Component({
  selector: 'xrm-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink, RouterOutlet, TranslatePipe,
    BottomBarComponent, ChangesetIndicatorComponent, CommandPaletteComponent, CopilotLauncherComponent, CreateMenuComponent,
    FirstRunPromptComponent, HelpMenuComponent, IdleWarningComponent, ImpersonationBannerComponent, ModalComponent,
    NotificationBellComponent, ProfileMenuComponent, ShellSidebarComponent, SoftphoneLauncherComponent, StatusBannerComponent,
    SyncProblemsComponent, SyncStatusComponent, TourOverlayComponent, WorkspaceBannerComponent, WorkspacePickerComponent,
  ],
  host: { '(window:keydown)': 'onKeydown($event)' },
  styleUrls: ['./shell.component.css'],
  templateUrl: './shell.component.html',
})
export class ShellComponent implements OnInit {
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly auth = inject(AuthService);
  private readonly brand = inject(BrandService);
  private readonly uiText = inject(UiTextOverrides);
  private readonly vitals = inject(WebVitals);
  private readonly idle = inject(IdleSessionService);
  private readonly personalSettings = inject(PersonalSettingsService);
  private readonly favourites = inject(FavouritesService);
  private readonly apps = inject(AppContextService);
  private readonly copilot = viewChild(CopilotLauncherComponent);
  protected readonly menu = inject(MenuService);
  protected readonly screen = inject(ScreenService);
  protected readonly search = inject(CommandRegistry);
  protected readonly shortcutRegistry = inject(ShortcutRegistry);

  /**
   * AA14-T6: the top bar's tools and the shell's overlays (`@defer (when
   * toolsReady())`) load once the first screen has had the network: a short
   * while after the first navigation ends, at the browser's next idle moment.
   * `on idle` alone fired while the screen's own code and data were still
   * downloading, since a browser waiting on the network reads as idle.
   */
  protected readonly toolsReady = signal(false);
  /** B10-T2: the list of shortcuts that work here, opened by `?` or from Help. */
  readonly shortcutsOpen = signal(false);

  /** The search's shortcut, as this keyboard names it. */
  protected readonly searchKeys = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘ K' : 'Ctrl K';

  /** What a phone shows at the top: the list a record belongs to, else the page's area; the company's name on Home. */
  protected readonly place = computed(() => {
    const trail = this.menu.trail();
    const page = trail.at(-1);
    if (!page || page.route === HOME_ROUTE) return this.brand.name();
    return listedType(page.route) ? page.name : trail[0].name;
  });
  /** On a phone, the list the open record belongs to; the page then leaves its own link there out. */
  protected readonly back = computed(() => {
    const route = this.menu.trail().at(-1)?.route;
    return this.screen.phone() && listedType(route) && this.menu.url().split('?')[0] !== route ? route : null;
  });

  private lastShift = 0;

  constructor() {
    this.scheduleTools();
    // M65 (D-467): the picked app narrows the menu or brings its own, and nothing else.
    effect(() => {
      const app = this.apps.selectedApp();
      this.menu.narrowTo.set(app && !app.has_menu ? app.entities : null);
      this.menu.app.set(app?.has_menu ? app.id : null);
    });
  }

  ngOnInit(): void {
    this.apps.load();
    this.favourites.start();
    // B10-T2: the shell's own shortcuts, listed by `?`.
    this.shortcutRegistry.register(
      { keys: 'Ctrl+K', labelKey: 'shell.shortcutPalette' },
      { keys: 'Shift Shift', labelKey: 'shell.shortcutPalette' },
      { keys: 'Ctrl+1…9', labelKey: 'shell.shortcutPinned' },
      { keys: '?', labelKey: 'shell.shortcutHelp' },
      { keys: 'Esc', labelKey: 'shell.shortcutClose' },
    );
    // B13-T8: the caller's brand adds their business unit's theme.
    this.brand.loadMine();
    // B20-T3: this deployment's rewording of built-in text.
    this.uiText.start();
    // AA12-T1: page speed, reported when the page is hidden.
    this.vitals.start();
    // Q8-T9: the roles' idle limit, warned a minute ahead.
    this.idle.startFromSession(() => this.auth.logout().subscribe({ error: () => undefined }), this.destroyRef);
    // B11-T2: the person's settings apply at once; a chosen start page opens
    // when they land on the app's front door.
    this.personalSettings.load().subscribe({
      next: () => {
        const page = this.personalSettings.startPage();
        const here = this.router.url.split('?')[0];
        if (page && page !== here && ['/', '/xrm', '/xrm/'].includes(here)) {
          void this.router.navigateByUrl(page);
        }
      },
      error: () => undefined,
    });
  }

  /** B10-T3: a question typed into the search goes to the copilot. */
  protected ask(text: string): void {
    void this.copilot()?.ask(text);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const plain = !event.altKey && !event.shiftKey;
    const command = event.ctrlKey || event.metaKey;
    // B10-T2: `?` lists the shortcuts.
    if (event.key === '?' && !command && !event.altKey && !isTypingTarget(event.target)) {
      event.preventDefault();
      this.shortcutsOpen.set(true);
      return;
    }
    // B10-T1: Ctrl+K opens and closes the search.
    if (command && plain && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.toggleSearch();
      return;
    }
    // B9-T3: Ctrl+1..9 opens the pinned item with that number.
    if (command && plain && /^[1-9]$/.test(event.key)) {
      if (!this.favourites.openPinned(Number(event.key))) return;
      event.preventDefault();
      this.search.closePalette();
      return;
    }
    if (event.key !== 'Shift' || event.repeat || this.search.palette() !== null) return;
    const now = Date.now();
    const twice = now - this.lastShift < DOUBLE_SHIFT_MS;
    this.lastShift = twice ? 0 : now;
    if (twice) this.search.openPalette();
  }

  private toggleSearch(): void {
    if (this.search.palette() === null) this.search.openPalette();
    else this.search.closePalette();
  }

  private scheduleTools(): void {
    if (typeof window === 'undefined') return;
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    const ready = () => this.toolsReady.set(true);
    const start = () => setTimeout(
      () => (idle ? idle(ready, { timeout: SHELL_TOOLS_IDLE_TIMEOUT_MS }) : ready()), SHELL_TOOLS_DELAY_MS);
    // The first navigation may have ended before the shell was created.
    if (this.router.navigated) { start(); return; }
    const subscription = this.router.events.subscribe(event => {
      if (!(event instanceof NavigationEnd)) return;
      subscription.unsubscribe();
      start();
    });
    this.destroyRef.onDestroy(() => subscription.unsubscribe());
  }
}
