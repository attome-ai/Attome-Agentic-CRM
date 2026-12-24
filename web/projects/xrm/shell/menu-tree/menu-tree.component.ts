import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked,
} from '@angular/core';
import { Router, RouterLink, UrlTree } from '@angular/router';
import { TranslatePipe } from '@attome/base';
import { MessageComponent } from '@attome/base/ui';
import { ADMINISTRATION_ROUTE, MenuService, SidebarItem, leavesApp } from '@attome/xrm/core/admin/data';

/** Where this browser keeps which named groups stand open. */
const GROUPS_KEY = 'attome.menu.groups';

function keptGroups(): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(GROUPS_KEY) ?? '[]');
    return new Set(Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * The menu's entries: the work areas, or Administration's areas while a page
 * of Administration is open. One area is open at a time, the one the open
 * page stands in; the named groups inside it stay closed until somebody opens
 * them, and stay as they were left. The sidebar and the phone's menu sheet
 * both show it.
 */
@Component({
  selector: 'xrm-menu-tree',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MessageComponent, NgTemplateOutlet, RouterLink, TranslatePipe],
  styleUrls: ['./menu-tree.component.css'],
  templateUrl: './menu-tree.component.html',
})
export class MenuTreeComponent {
  private readonly router = inject(Router);
  protected readonly menu = inject(MenuService);
  private readonly links = new Map<string, UrlTree>();
  protected readonly administrationRoute = ADMINISTRATION_ROUTE;
  protected readonly leaves = leavesApp;

  /** Only the areas' icons show. */
  readonly strip = input(false);
  /** A page was picked. */
  readonly picked = output<void>();
  /** An area was pressed while only the icons show. */
  readonly widen = output<void>();

  readonly openArea = signal<string | null>(null);
  readonly openGroups = signal<ReadonlySet<string>>(keptGroups());

  readonly areas = computed(() => this.menu.inAdministration() ? this.menu.administration()?.child ?? [] : this.menu.work());
  private readonly onTrail = computed(() => new Set(this.menu.trail().map(item => item.id)));
  private readonly currentId = computed(() => this.menu.trail().at(-1)?.id ?? null);

  constructor() {
    effect(() => {
      const areas = this.areas();
      const trail = this.onTrail();
      untracked(() => {
        const area = areas.find(item => trail.has(item.id));
        if (area) this.openArea.set(area.id);
      });
    });
  }

  /** An address as a link takes it: one with a query is more than a path. The same address gives the same link. */
  protected link(address: string): UrlTree {
    let link = this.links.get(address);
    if (!link) this.links.set(address, link = this.router.parseUrl(address));
    return link;
  }

  protected open(item: SidebarItem): void {
    this.menu.used(item);
    this.picked.emit();
  }

  /** Whether the open page stands in this entry. */
  holdsPage(item: SidebarItem): boolean {
    return this.onTrail().has(item.id);
  }

  isPage(item: SidebarItem): boolean {
    return this.currentId() === item.id;
  }

  pressArea(area: SidebarItem): void {
    if (this.strip()) {
      this.openArea.set(area.id);
      this.widen.emit();
      return;
    }
    this.openArea.update(open => open === area.id ? null : area.id);
  }

  isGroupOpen(group: SidebarItem): boolean {
    return this.openGroups().has(group.id) || this.holdsPage(group);
  }

  pressGroup(group: SidebarItem): void {
    const next = new Set(this.openGroups());
    if (next.has(group.id)) next.delete(group.id);
    else next.add(group.id);
    this.openGroups.set(next);
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify([...next]));
    } catch {
      // Storage unavailable: the groups are remembered for this visit only.
    }
  }
}
