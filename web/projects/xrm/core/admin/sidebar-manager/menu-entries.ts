import type { SidebarAdminItem } from '@attome/xrm/core/admin/data';

/** What an entry of the menu opens. */
export type Opens = 'list' | 'dashboard' | 'address' | 'group';

export interface Destination {
  opens: Opens;
  /** The record type whose list opens, and with which of its views. */
  entity: string | null;
  view: string | null;
  dashboard: string | null;
  address: string;
}

const LIST = /^\/xrm\/entity\/([a-z][a-z0-9_]*)\/list(?:\?view=([0-9a-f-]{36}))?$/;
const DASHBOARD = /^\/xrm\/dashboard\/view\?id=([0-9a-f-]{36})$/;

/** What an address opens; any other page stays an address. */
export function readRoute(route: string | null | undefined): Destination {
  const nothing: Destination = { opens: 'group', entity: null, view: null, dashboard: null, address: '' };
  if (!route) return nothing;
  const list = LIST.exec(route);
  if (list) return { ...nothing, opens: 'list', entity: list[1], view: list[2] ?? null };
  const dashboard = DASHBOARD.exec(route);
  return dashboard ? { ...nothing, opens: 'dashboard', dashboard: dashboard[1] } : { ...nothing, opens: 'address', address: route };
}

/** The address that opens it: null for a group, an empty text while something is missing. */
export function writeRoute({ opens, entity, view, dashboard, address }: Destination): string | null {
  switch (opens) {
    case 'group': return null;
    case 'list': return entity ? `/xrm/entity/${entity}/list${view ? `?view=${view}` : ''}` : '';
    case 'dashboard': return dashboard ? `/xrm/dashboard/view?id=${dashboard}` : '';
    case 'address': return address.trim();
  }
}

/** The number that puts an entry between two others; with no room left it gets the one above's, and the names decide. */
export function placeBetween(above: number | undefined, below: number | undefined): number {
  if (above === undefined) return below === undefined ? 10 : below - 10;
  return below === undefined ? above + 10 : Math.floor((above + below) / 2);
}

/** An entry as the page draws it, one under another. */
export interface MenuRow {
  item: SidebarAdminItem;
  name: string;
  depth: number;
  /** How many entries stand directly in it. */
  count: number;
  open: boolean;
  /** The entries above and below it in the same area. */
  above: SidebarAdminItem | null;
  below: SidebarAdminItem | null;
}

export interface MenuRowsOf {
  nameOf: (item: SidebarAdminItem) => string;
  isOpen: (id: string) => boolean;
  /** Entries that are switched off show too. */
  all: boolean;
  /** Only entries with this in their name, and what they stand in. */
  text?: string;
}

/** The entries that stand in `parent`, in the order of the menu. */
export function entriesIn(items: readonly SidebarAdminItem[], parent: string | null, nameOf: (item: SidebarAdminItem) => string): SidebarAdminItem[] {
  return items.filter(item => item.parent_ref === parent)
    .sort((a, b) => a.display_order - b.display_order || nameOf(a).localeCompare(nameOf(b)));
}

/** The menu as a list of rows: closed areas hide what stands in them, and a search opens the ones that hold a match. */
export function menuRows(items: readonly SidebarAdminItem[], { nameOf, isOpen, all, text = '' }: MenuRowsOf): MenuRow[] {
  const wanted = text.trim().toLocaleLowerCase();
  const shown = all ? items : items.filter(item => item.is_active);
  const holds = (item: SidebarAdminItem): boolean =>
    nameOf(item).toLocaleLowerCase().includes(wanted) || shown.some(other => other.parent_ref === item.id && holds(other));
  const rows: MenuRow[] = [];
  const walk = (parent: string | null, depth: number): void => {
    const entries = entriesIn(shown, parent, nameOf);
    entries.forEach((item, at) => {
      if (wanted && !holds(item)) return;
      const count = shown.filter(other => other.parent_ref === item.id).length;
      const open = count > 0 && (!!wanted || isOpen(item.id));
      rows.push({ item, name: nameOf(item), depth, count, open, above: entries[at - 1] ?? null, below: entries[at + 1] ?? null });
      if (open) walk(item.id, depth + 1);
    });
  };
  walk(null, 0);
  return rows;
}

/** Whether `id` stands somewhere in `area`, or is it. */
export function standsIn(items: readonly SidebarAdminItem[], id: string | null, area: string): boolean {
  for (let at = id; at; at = items.find(item => item.id === at)?.parent_ref ?? null) if (at === area) return true;
  return false;
}
