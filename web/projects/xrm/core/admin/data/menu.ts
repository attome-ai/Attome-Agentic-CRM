import type { SidebarItem } from './services/admin.service';
import { ARABIC_SIDEBAR_LABELS } from './sidebar-labels.ar';

/** Where everybody starts. */
export const HOME_ROUTE = '/xrm/dashboard';
/** Everything that waits for the person. */
export const MY_WORK_ROUTE = '/xrm/my-work';
/** The first page of the Administration part of the menu, and what marks it. */
export const ADMINISTRATION_ROUTE = '/xrm/admin/console';

/** A built-in menu entry's name in `lang`; a name an administrator made stays as written. */
export function menuLabel(name: string, lang: string): string {
  return lang === 'ar' ? ARABIC_SIDEBAR_LABELS[name] ?? name : name;
}

/** The classes that draw a menu icon: packs write the bare name (`la-truck`), and some entries have none. */
export function menuIcon(icon: string | null | undefined, group: boolean): string {
  const name = icon?.trim();
  if (!name) return group ? 'las la-folder' : 'las la-list';
  return /^la[srb] /.test(name) ? name : `las ${name}`;
}

/**
 * The menu as it is shown: names in the reader's language, whole icon classes.
 * An entry without an icon of its own takes the one of the area it stands in.
 */
export function prepareMenu(items: readonly SidebarItem[], lang: string, areaIcon = ''): SidebarItem[] {
  return items.map(item => {
    const icon = item.icon?.trim() || areaIcon;
    return {
      ...item,
      name: menuLabel(item.name, lang),
      icon: menuIcon(icon, !!item.child?.length),
      child: prepareMenu(item.child ?? [], lang, icon),
    };
  });
}

/** An app's own menu (`GET /api/v1/model/navigation/{id}`), as the server shows it to this person. */
export interface AppMenu {
  id: string;
  name: string;
  groups: { label: string; items: { label: string; kind: string; route?: string; url?: string }[] }[];
  /** `<group>/<item>` of the page their role starts with. */
  landing: string | null;
}

/** The icon of what an entry of an app's menu opens. */
export const OPENS_ICONS: Readonly<Record<string, string>> = {
  page: 'las la-file-alt', view: 'las la-table', form: 'las la-plus', dashboard: 'las la-chart-bar', report: 'las la-chart-line', flow: 'las la-project-diagram', url: 'las la-external-link-alt',
};

/** An app's menu as the side menu draws it, each group an area. An entry whose page is gone is left out. Pure. */
export function appAreas({ id, groups }: AppMenu, lang: string): SidebarItem[] {
  const entry = (own: string, name: string, icon: string, route: string, child: SidebarItem[] = []): SidebarItem => ({ id: own, name: menuLabel(name, lang), icon, route, color: '', child });
  return groups.map(group => entry(`${id}/${group.label}`, group.label, 'las la-folder', '', group.items.flatMap(({ label, kind, route, url }) => {
    const opens = route ?? url;
    return opens ? [entry(`${group.label}/${label}`, label, OPENS_ICONS[kind] ?? 'las la-list', opens)] : [];
  }))).filter(area => area.child.length);
}

/** Whether an address leaves this application. */
export function leavesApp(address: string): boolean { return /^https?:\/\//.test(address); }

/** The part of an address that says which page it is: no query, no `/list` or `/form`. */
function pageOf(address: string): string {
  return address.split(/[?#]/)[0].replace(/\/(list|form)$/, '').replace(/\/+$/, '');
}

/**
 * The entries that lead to `url`, the area first and the page last: the one
 * whose own address is the longest beginning of `url`, so a record counts as
 * part of its list. Empty when the menu does not hold the page.
 */
export function trailTo(items: readonly SidebarItem[], url: string): SidebarItem[] {
  const here = pageOf(url);
  let best: SidebarItem[] = [];
  let bestScore = 0;
  const walk = (list: readonly SidebarItem[], above: SidebarItem[]): void => {
    for (const item of list) {
      const trail = [...above, item];
      const page = item.route ? pageOf(item.route) : '';
      if (page && (here === page || here.startsWith(`${page}/`))) {
        // Two entries can open one page with another view; the exact address wins.
        const score = page.length * 2 + (item.route === url ? 1 : 0);
        if (score > bestScore) { best = trail; bestScore = score; }
      }
      walk(item.child, trail);
    }
  };
  walk(items, []);
  return best;
}

/** The record type whose list `route` opens, or null for any other page. */
export function listedType(route: string | null | undefined): string | null {
  return /^\/xrm\/entity\/([a-z][a-z0-9_]*)\/list$/.exec(route ?? '')?.[1] ?? null;
}

/** Every icon the menu uses, once, by name. */
export function menuIcons(items: readonly SidebarItem[]): string[] {
  const icons = new Set<string>();
  const walk = (list: readonly SidebarItem[]): void => list.forEach(item => { icons.add(item.icon); walk(item.child); });
  walk(items);
  return [...icons].sort();
}

/** A page the menu holds, and the areas it stands in, outermost first. */
export interface MenuPage {
  id: string;
  name: string;
  route: string;
  icon: string;
  where: string[];
}

/** Every page of the menu once, in menu order. */
export function menuPages(items: readonly SidebarItem[]): MenuPage[] {
  const pages = new Map<string, MenuPage>();
  const walk = (list: readonly SidebarItem[], where: string[]): void => {
    for (const item of list) {
      if (item.route && !item.is_disabled && !pages.has(item.route)) {
        pages.set(item.route, { id: item.id, name: item.name, route: item.route, icon: item.icon, where });
      }
      walk(item.child, [...where, item.name]);
    }
  };
  walk(items, []);
  return [...pages.values()];
}

/** The records one area of the menu lets this person add. */
export interface CreateGroup {
  id: string;
  name: string;
  icon: string;
  kinds: { entity: string; name: string }[];
}

/**
 * What "Create" offers: the everyday record types, the ones that stand
 * directly in a work area, where the server says this person may add one.
 */
export function creatable(items: readonly SidebarItem[]): CreateGroup[] {
  const seen = new Set<string>();
  const groups: CreateGroup[] = [];
  for (const area of items) {
    const kinds: CreateGroup['kinds'] = [];
    for (const item of [area, ...area.child]) {
      const entity = listedType(item.route);
      if (!entity || !item.creates || item.is_disabled || seen.has(entity)) continue;
      seen.add(entity);
      kinds.push({ entity, name: item.creates });
    }
    if (kinds.length) groups.push({ id: area.id, name: area.name, icon: area.icon, kinds });
  }
  return groups;
}

/**
 * The menu with only the record lists of `entities`, the app somebody picked.
 * A page that is no record list stays, and an area left empty goes. This
 * narrows what is shown and never decides what somebody may open.
 */
export function narrowMenu(items: readonly SidebarItem[], entities: readonly string[]): SidebarItem[] {
  const allowed = new Set(entities);
  const kept: SidebarItem[] = [];
  for (const item of items) {
    const entity = listedType(item.route);
    if (entity !== null && !allowed.has(entity)) continue;
    const child = narrowMenu(item.child, entities);
    if (item.child.length && !child.length) continue;
    kept.push(child.length === item.child.length ? item : { ...item, child });
  }
  return kept;
}
