import { ARABIC_SIDEBAR_LABELS } from '@attome/xrm/core/admin/data';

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
