import { newId } from '@attome/base';

/**
 * An app's menu as it is stored (`attome_model::kinds::navigation`, A21-T1)
 * and as the canvas edits it: groups of entries, each with an id of its own,
 * so that a role keeps the entry it starts on when that is renamed or moved.
 */

export type ItemKind = 'view' | 'form' | 'dashboard' | 'page' | 'report' | 'flow' | 'url';

/** What an entry opens: something named by its id, or an address. */
export interface Target { kind: ItemKind; target?: string; url?: string }

export interface NavItem extends Target {
  label: string;
  /** Who sees it; everybody without. */
  roles?: string[];
  badge?: string;
}

export interface Navigation {
  groups: { label: string; items: NavItem[] }[];
  /** The first page of a role, as `<group>/<entry>`. */
  landing?: { role: string; item: string }[];
  /** The app's name and icon; what else is stored here stays as it is. */
  settings?: Record<string, unknown>;
}

/** Where a role starts: an entry, by its id on the canvas. */
export interface Start { role: string; item: string }

/** A part of the menu on the canvas. */
export interface AppNode extends Record<string, unknown> {
  id: string;
  type: 'app' | 'group' | 'item';
  props: Record<string, unknown>;
  children?: AppNode[];
}

export interface AppDoc { root: AppNode }

/** The most entries a menu may have (`MAX_ITEMS`). */
export const MOST_ENTRIES = 500;

export function groupNode(label: string, items: AppNode[] = []): AppNode {
  return { id: newId(), type: 'group', props: { label }, children: items };
}

export function itemNode(label: string, opens: Target): AppNode {
  return { id: newId(), type: 'item', props: { label, ...opens } };
}

/** Text a part holds, without blanks around it. */
export function textOf(node: AppNode, key: string): string {
  const value = node.props[key];
  return typeof value === 'string' ? value.trim() : '';
}

export function rolesOf(node: AppNode): string[] {
  const roles = node.props['roles'];
  return Array.isArray(roles) ? roles.map(String) : [];
}

export function startsOf(doc: AppDoc): Start[] {
  return (doc.root.props['starts'] as Start[] | undefined) ?? [];
}

/** Every entry, with its group and where both are. */
export function entriesOf(doc: AppDoc): { group: AppNode; item: AppNode; path: string }[] {
  return (doc.root.children ?? []).flatMap((group, g) => (group.children ?? []).map((item, i) => ({ group, item, path: `/root/children/${g}/children/${i}` })));
}

/** Groups stand in the menu, entries in a group. */
export function fits(child: Record<string, unknown>, parent: Record<string, unknown>): boolean {
  return child['type'] === 'group' ? parent['type'] === 'app' : child['type'] === 'item' && parent['type'] === 'group';
}

/** The menu for the canvas. `name` is what the app is called when its settings do not say. */
export function toDesign(menu: Navigation, name: string): AppDoc {
  const ids = new Map<string, string>();
  const children = menu.groups.map(group => groupNode(group.label, group.items.map(({ label, kind, target, url, roles, badge }) => {
    const node = itemNode(label, { kind, ...(target ? { target } : {}), ...(url ? { url } : {}) });
    if (roles?.length) node.props['roles'] = [...roles];
    if (badge) node.props['badge'] = badge;
    ids.set(`${group.label}/${label}`, node.id);
    return node;
  })));
  const starts = (menu.landing ?? []).flatMap(({ role, item }): Start[] => {
    const id = ids.get(item);
    return id ? [{ role, item: id }] : [];
  });
  return { root: { id: 'app', type: 'app', props: { name: String(menu.settings?.['name'] ?? name), icon: String(menu.settings?.['icon'] ?? ''), starts }, children } };
}

/** The menu to store; `kept` are the settings it had. */
export function fromDesign(doc: AppDoc, kept: Navigation['settings'] = {}): Navigation {
  const places = new Map(entriesOf(doc).map(({ group, item }) => [item.id, `${textOf(group, 'label')}/${textOf(item, 'label')}`] as const));
  const landing = startsOf(doc).flatMap(({ role, item }) => {
    const place = places.get(item);
    return place ? [{ role, item: place }] : [];
  });
  const [name, icon] = [textOf(doc.root, 'name'), textOf(doc.root, 'icon')];
  return {
    groups: (doc.root.children ?? []).map(group => ({
      label: textOf(group, 'label'),
      items: (group.children ?? []).map((item): NavItem => {
        const [target, url, badge, roles] = [textOf(item, 'target'), textOf(item, 'url'), textOf(item, 'badge'), rolesOf(item)];
        return {
          label: textOf(item, 'label'), kind: item.props['kind'] as ItemKind, ...(target ? { target } : {}), ...(url ? { url } : {}),
          ...(roles.length ? { roles } : {}), ...(badge ? { badge } : {}),
        };
      }),
    })),
    ...(landing.length ? { landing } : {}),
    settings: { ...kept, ...(name ? { name } : {}), ...(icon ? { icon } : {}) },
  };
}

/** What somebody with `role` sees; `null` is an administrator, who sees everything. The server decides the same way (`menu_for`). */
export function seenBy(doc: AppDoc, role: string | null): { group: AppNode; items: AppNode[] }[] {
  return (doc.root.children ?? [])
    .map(group => ({ group, items: (group.children ?? []).filter(item => role === null || !rolesOf(item).length || rolesOf(item).includes(role)) }))
    .filter(({ items }) => items.length);
}

/** One thing to put right: an error keeps the app from being saved. */
export interface AppCheck {
  key: 'noName' | 'empty' | 'tooMany' | 'noLabel' | 'duplicate' | 'nothing' | 'badAddress' | 'gone' | 'waiting' | 'emptyGroup';
  level: 'error' | 'warning';
  /** What it is about; none is the app itself. */
  path?: string;
  name: string;
}

/** What an entry opens, as far as it is known. */
export type Found = 'there' | 'waiting' | 'gone' | 'unknown';

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function checkApp(doc: AppDoc, find: (item: AppNode) => Found): AppCheck[] {
  const checks: AppCheck[] = [];
  const say = (key: AppCheck['key'], level: AppCheck['level'], path?: string, name = ''): void => { checks.push({ key, level, path, name }); };
  const groups = doc.root.children ?? [];
  const entries = entriesOf(doc);
  if (!textOf(doc.root, 'name')) say('noName', 'error');
  if (!entries.length) say('empty', 'warning');
  if (entries.length > MOST_ENTRIES) say('tooMany', 'error');
  groups.forEach((group, g) => {
    const name = textOf(group, 'label');
    if (!name) say('noLabel', 'error', `/root/children/${g}`);
    else if (!group.children?.length && entries.length) say('emptyGroup', 'warning', `/root/children/${g}`, name);
  });
  const places = new Set<string>();
  for (const { group, item, path } of entries) {
    const name = textOf(item, 'label');
    const place = `${textOf(group, 'label')}/${name}`;
    if (!name) say('noLabel', 'error', path);
    else if (places.has(place)) say('duplicate', 'error', path, name);
    places.add(place);
    if (item.props['kind'] === 'url') {
      if (!/^(https?:\/\/|\/)/.test(textOf(item, 'url'))) say(textOf(item, 'url') ? 'badAddress' : 'nothing', 'error', path, name);
    } else if (!ID.test(textOf(item, 'target'))) say('nothing', 'error', path, name);
    const found = find(item);
    if (found === 'gone' || found === 'waiting') say(found, 'warning', path, name);
  }
  return checks;
}

/** The commands that turn the stored menu into this one. */
export function commandsOf(menu: Navigation, before: Partial<Navigation>): ({ op: 'set'; path: string; value: unknown } | { op: 'remove'; path: string })[] {
  return [
    { op: 'set', path: '/groups', value: menu.groups },
    ...(menu.landing ? [{ op: 'set' as const, path: '/landing', value: menu.landing }] : before.landing ? [{ op: 'remove' as const, path: '/landing' }] : []),
    { op: 'set', path: '/settings', value: menu.settings },
  ];
}
