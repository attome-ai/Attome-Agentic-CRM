import type { SidebarItem } from '@attome/xrm/core/admin/data';

/** The record lists a working day starts from, in the order they are offered. */
const EVERYDAY = [
  'opportunity', 'lead', 'account', 'contact', 'quote', 'order', 'service_ticket',
  'work_order', 'invoice', 'contract', 'asset', 'vendor', 'campaign',
] as const;

export const MAX_SHORTCUTS = 8;

export interface HomeShortcut {
  entity: string;
  name: string;
  icon: string;
  route: string;
}

/**
 * The home page's shortcuts: the everyday record lists that this person's own
 * menu holds, so nothing shows that they, or this deployment, do not have.
 */
export function homeShortcuts(menu: readonly SidebarItem[]): HomeShortcut[] {
  const found = new Map<string, HomeShortcut>();
  const visit = (items: readonly SidebarItem[], groupIcon: string): void => {
    for (const item of items) {
      const icon = item.icon || groupIcon;
      const entity = /^\/xrm\/entity\/([a-z0-9_]+)\/list$/.exec(item.route ?? '')?.[1];
      if (entity && item.route && !item.is_disabled && !found.has(entity)) {
        found.set(entity, { entity, name: item.name, icon, route: item.route });
      }
      visit(item.child ?? [], icon);
    }
  };
  visit(menu, '');
  return EVERYDAY.flatMap(entity => found.get(entity) ?? []).slice(0, MAX_SHORTCUTS);
}
