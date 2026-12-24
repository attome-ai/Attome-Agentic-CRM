import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { LangService } from '@attome/base';
import { Subscription, filter } from 'rxjs';
import {
  ADMINISTRATION_ROUTE, AppMenu, HOME_ROUTE, MY_WORK_ROUTE, appAreas, creatable, leavesApp, listedType, menuIcons, menuPages, narrowMenu, prepareMenu, trailTo,
} from '../menu';
import { AdminService, SidebarItem } from './admin.service';

/**
 * The signed-in person's menu, loaded once for everything that draws from it:
 * the menu itself, the search, "Create", the phone's bottom bar and the first
 * page of Administration. It also knows where in the menu the open page
 * stands, and which half that is: the daily work or Administration.
 */
@Injectable({ providedIn: 'root' })
export class MenuService {
  private readonly admin = inject(AdminService);
  private readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly stored = signal<SidebarItem[]>([]);
  private request: Subscription | null = null;

  readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  /** The address of the open page. */
  readonly url = signal(this.router.url);
  /** The record types of the app somebody picked; null shows the whole menu. */
  readonly narrowTo = signal<readonly string[] | null>(null);
  /** The app with a menu of its own that somebody picked; that menu then stands in place of the work areas. */
  readonly app = signal<string | null>(null);
  /** Its menu: null while it is read, undefined when it cannot be. */
  private readonly appMenu = signal<AppMenu | null | undefined>(null);
  private appRequest: Subscription | null = null;
  /** The app to begin in once its menu is here. */
  private beginIn: string | null = null;
  /** The last page outside Administration, for the way back; Home before any was open. */
  readonly workUrl = signal(HOME_ROUTE);

  private readonly all = computed(() => prepareMenu(this.stored(), this.lang.current()));
  /** The Administration entry with its areas below it; null when this person has none. */
  readonly administration = computed(() => this.all().find(item => item.route === ADMINISTRATION_ROUTE) ?? null);
  private readonly areas = computed(() => this.all().filter(item => item.route !== ADMINISTRATION_ROUTE));
  /** The work areas, as the app in use shows them. */
  readonly work = computed(() => {
    const areas = this.areas();
    const menu = this.appMenu();
    if (this.app() && menu !== undefined) {
      const everyday = areas.filter(item => item.route === HOME_ROUTE || item.route === MY_WORK_ROUTE);
      return menu ? [...everyday, ...appAreas(menu, this.lang.current())] : everyday;
    }
    const entities = this.narrowTo();
    return entities ? narrowMenu(areas, entities) : areas;
  });
  /** The entries that lead to the open page, the area first. */
  readonly trail = computed(() => trailTo(this.app() ? [...this.work(), ...this.all()] : this.all(), this.url()));
  /** Whether the open page belongs to Administration. */
  readonly inAdministration = computed(() => {
    const [area] = this.trail();
    return area ? area.route === ADMINISTRATION_ROUTE : /^\/xrm\/admin(\/|$)/.test(this.url().split('?')[0]);
  });
  /** Every page this person may open, for the search. */
  readonly pages = computed(() => menuPages(this.all()));
  /** The icons the menu uses: every one of them can be drawn. */
  readonly icons = computed(() => menuIcons(this.all()));
  /** The records this person may add, by area. */
  readonly creatable = computed(() => creatable(this.app() ? this.areas() : this.work()));

  constructor() {
    this.router.events
      .pipe(filter(event => event instanceof NavigationEnd), takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(event => this.url.set((event as NavigationEnd).urlAfterRedirects));
    effect(() => {
      if (this.state() === 'ready' && !this.inAdministration()) this.workUrl.set(this.url());
    });
    // The server writes what a record is called in the reader's language.
    effect(() => {
      this.lang.current();
      untracked(() => this.load());
    });
    effect(() => {
      const app = this.app();
      untracked(() => this.loadApp(app));
    });
  }

  /** Shows an app's own menu and opens the page this person's role starts with, else its first one. */
  begin(app: string): void {
    this.beginIn = app;
    if (this.app() === app) this.loadApp(app);
    else this.app.set(app);
  }

  /** Reads the menu of the app in use again. */
  reloadApp(): void { this.loadApp(this.app()); }

  /** Counts that an entry of an app's menu was used; whether that works is no concern of the person. */
  used(item: SidebarItem): void {
    const app = this.app();
    if (app && this.appMenu()?.groups.some(group => group.items.some(one => `${group.label}/${one.label}` === item.id))) this.admin.countAppOpen(app, item.id).subscribe({ error: () => undefined });
  }

  private loadApp(app: string | null): void {
    this.appRequest?.unsubscribe();
    this.appMenu.set(null);
    if (!app) return;
    this.appRequest = this.admin.getAppMenu(app).subscribe({
      next: menu => {
        this.appMenu.set(menu);
        if (this.beginIn !== app) return;
        this.beginIn = null;
        const pages = appAreas(menu, this.lang.current()).flatMap(area => area.child).filter(page => !leavesApp(page.route));
        const first = pages.find(page => page.id === menu.landing) ?? pages.at(0);
        if (first) void this.router.navigateByUrl(first.route);
      },
      // An app that is gone leaves the whole menu.
      error: () => this.appMenu.set(undefined),
    });
  }

  load(): void {
    this.request?.unsubscribe();
    if (!this.stored().length) this.state.set('loading');
    this.request = this.admin.getSidebar().subscribe({
      next: items => { this.stored.set(items); this.state.set('ready'); },
      // What is on the screen stays; only a menu that never came is an error.
      error: () => this.state.set(this.stored().length ? 'ready' : 'error'),
    });
  }

  /** Whether this person's menu holds the page at `address`, or the list it belongs to. */
  offers(address: string): boolean { return trailTo(this.all(), address).length > 0; }

  /** The menu's name for the list of `entity` ("Opportunities"), when it holds one. */
  listName(entity: string): string | null {
    return this.pages().find(page => listedType(page.route) === entity)?.name ?? null;
  }
}
