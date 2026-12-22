import { menuLabel } from './menu-label';
import {
  ChangeDetectionStrategy, Component, computed, effect, inject, input, OnDestroy, OnInit,
  signal, untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { AuthService, LangService, TranslatePipe } from '@attome/base';
import { SidebarItem, SidebarPreferencesService } from '@attome/xrm/core/admin/data';

const NARROW_SCREEN = '(max-width: 767px)';

function isNarrowScreen(): boolean {
  return window.matchMedia?.(NARROW_SCREEN).matches ?? false;
}

/**
 * The XRM shell's left navigation — the collapsible sidebar and, in `rail`
 * style, the fly-out panel that lists a group's children (D-315).
 *
 * Takes the sidebar tree as an input rather than fetching it: `ShellComponent`
 * still owns that request because quick search searches the same tree, and one
 * fetch feeding both is the point. Everything that is purely navigation state —
 * collapse, expansion, the rail selection, the filter box, and the route
 * tracking that keeps the active group open across navigations — lives here.
 *
 * `:host { display: contents }` is load-bearing: the sidebar and the rail panel
 * are two sibling flex children of the shell's `.xrm-layout`, and a host box
 * between them would break that row. `display: contents` removes the host box
 * while leaving both `<aside>` elements in the layout and the accessibility
 * tree exactly where they were. The layout custom properties
 * (`--sidebar-width`, `--sidebar-collapsed`, `--header-height`) still inherit
 * from the shell's `:host` through the DOM, which `display: contents` does not
 * interrupt.
 */
@Component({
  selector:   'xrm-shell-sidebar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports:    [RouterLink, RouterLinkActive, FormsModule, TranslatePipe],
  styleUrls: ['./shell-sidebar.component.css'],
  templateUrl: './shell-sidebar.component.html',
})
export class ShellSidebarComponent implements OnInit, OnDestroy {
  private readonly auth   = inject(AuthService);
  protected readonly lang = inject(LangService);
  private readonly router = inject(Router);
  private readonly sidebarPreferences = inject(SidebarPreferencesService);

  readonly items   = input<SidebarItem[]>([]);
  readonly loading = input(false);
  readonly error   = input(false);

  readonly entitySearch = signal('');
  readonly expandedIds  = signal<Set<string>>(new Set());
  readonly currentUrl   = signal(this.router.url.split('?')[0]);
  /** A phone starts on the icon rail: the open sidebar would take most of the screen. */
  readonly isCollapsed  = signal(isNarrowScreen());
  readonly railGroupId  = signal<string | null>(null);
  readonly railSearch   = signal('');

  private navSub?: Subscription;

  readonly sidebarStyle     = this.sidebarPreferences.style;
  readonly isRailStyle      = computed(() => this.sidebarStyle() === 'rail');
  readonly isSidebarCompact = computed(() => this.isRailStyle() || this.isCollapsed());

  readonly filteredFlat = computed(() => {
    const q = this.entitySearch().trim().toLowerCase();
    if (!q) return [] as { name: string; route: string; icon: string; is_disabled?: boolean }[];
    const flat: { name: string; route: string; icon: string; is_disabled?: boolean }[] = [];
    const collect = (items: SidebarItem[]) => {
      for (const item of items) {
        if (item.route) flat.push({ name: item.name, route: item.route, icon: item.icon, is_disabled: item.is_disabled });
        if (item.child.length) collect(item.child);
      }
    };
    collect(this.items());
    return flat.filter(i => this.displayName(i.name).toLowerCase().includes(q));
  });

  readonly railGroup = computed(() =>
    this.items().find(item => item.id === this.railGroupId()) ?? null
  );

  readonly filteredRailChildren = computed(() => {
    const query = this.railSearch().trim().toLowerCase();
    const children = this.railGroup()?.child ?? [];
    return query ? children.filter(child => this.displayName(child.name).toLowerCase().includes(query)) : children;
  });

  /**
   * Keeps the group containing the current route expanded.
   *
   * In `ShellComponent` this was called straight after the sidebar fetch
   * resolved. Here the tree arrives as an input instead, so the trigger is an
   * effect on `items()` + `currentUrl()` — otherwise the one call would run
   * against an empty tree and the active group would never open on a deep link
   * or reload. The write is `untracked` because `expandedIds.update()` reads
   * the signal it writes, which inside a tracking context would re-invalidate
   * this effect and loop.
   */
  private readonly autoExpandOnRoute = effect(() => {
    this.items();
    this.currentUrl();
    untracked(() => this.autoExpandActive());
  });

  ngOnInit(): void {
    this.navSub = this.router.events
      .pipe(filter(e => e instanceof NavigationEnd))
      .subscribe(() => {
        this.currentUrl.set(this.router.url.split('?')[0]);
        // The open sidebar lies over the page a phone just navigated to.
        if (isNarrowScreen()) this.isCollapsed.set(true);
      });
  }

  ngOnDestroy(): void {
    this.navSub?.unsubscribe();
  }

  /** Ensures the parent group containing the current route is expanded, so the
   *  sidebar reflects where navigation actually landed (e.g. a direct link or
   *  page reload into a nested route) instead of only reacting to manual toggles. */
  autoExpandActive(): void {
    const idsToExpand: string[] = [];
    const walk = (items: SidebarItem[]) => {
      for (const item of items) {
        if (item.child.length) {
          if (this.isItemActive(item)) idsToExpand.push(item.id);
          walk(item.child);
        }
      }
    };
    walk(this.items());
    if (!idsToExpand.length) return;
    this.expandedIds.update(set => {
      const next = new Set(set);
      idsToExpand.forEach(id => next.add(id));
      return next;
    });
  }

  toggleItem(id: string): void {
    this.expandedIds.update(set => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  expandSidebar(): void {
    if (this.isRailStyle()) {
      this.closeRailPanel();
      return;
    }
    this.isCollapsed.set(false);
  }

  openSidebarGroup(id: string): void {
    if (this.isRailStyle()) {
      this.railSearch.set('');
      this.railGroupId.update(current => current === id ? null : id);
      return;
    }
    if (this.isCollapsed()) {
      this.isCollapsed.set(false);
      this.expandedIds.update(set => new Set(set).add(id));
      return;
    }
    this.toggleItem(id);
  }

  closeRailPanel(): void {
    this.railGroupId.set(null);
    this.railSearch.set('');
  }

  isExpanded(id: string): boolean { return this.expandedIds().has(id); }

  isItemActive(item: SidebarItem): boolean {
    const url  = this.currentUrl();
    const base = item.route ? item.route.replace(/\/(list|form)$/, '') : '';
    if (base) return url.startsWith(base);
    return item.child.some(c => this.isItemActive(c));
  }

  routeLink(route: string): string[] {
    return route ? [route] : [];
  }

  /** Localise built-in navigation labels while preserving names created by admins. */
  displayName(name: string): string {
    return menuLabel(name, this.lang.current());
  }

  /** The person's name, else their email. */
  readonly personName = computed(() => this.auth.profile()?.user_name || this.auth.profile()?.email || '');
  readonly initial = computed(() => (this.personName() || 'U').slice(0, 1).toUpperCase());
}
