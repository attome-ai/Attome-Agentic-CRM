import { Injectable, inject } from '@angular/core';
import { LangService } from '@attome/base';

import type { SetEntityAccessItem, UpsertEntityAccessGrantBody } from '../security-admin.service';

/** How far each right on one record type reaches, as the server keeps it for a role; a permission set has no words about a person's own records. */
export type Levels = Omit<UpsertEntityAccessGrantBody, 'role_id' | 'entity'>;
type LevelKey = Extract<keyof Levels, `${string}_access_level`>;
type OwnKey = 'read' | 'write' | 'delete';
type BelowKey = Extract<keyof SetEntityAccessItem, `${string}_bu_children`>;

/** What can be done with the records of a type, in the order it is shown. */
export const OPERATIONS = ['see', 'add', 'change', 'remove', 'hand', 'share', 'export', 'many'] as const;
export type Operation = (typeof OPERATIONS)[number];

interface Rule {
  /** The permission it needs: `account.read`. */
  readonly right: string;
  readonly level?: LevelKey;
  /** It can also reach the records a person owns. */
  readonly own?: OwnKey;
  /** Whether the organizations below a person's own count. */
  readonly below?: BelowKey;
  /** Without a level of its own it reaches as far as changing. */
  readonly follows?: true;
  /** It is not allowed until it is given a level. */
  readonly given?: true;
  /** Its lowest level refuses it. */
  readonly barred?: true;
}

export const RULES: Record<Operation, Rule> = {
  see: { right: 'read', level: 'read_access_level', own: 'read', below: 'read_bu_children' },
  add: { right: 'create' },
  change: { right: 'update', level: 'write_access_level', own: 'write', below: 'write_bu_children' },
  remove: { right: 'delete', level: 'delete_access_level', own: 'delete', below: 'delete_bu_children' },
  hand: { right: 'update', level: 'assign_access_level', below: 'assign_bu_children', follows: true, barred: true },
  share: { right: 'share', level: 'share_access_level', below: 'share_bu_children', follows: true, barred: true },
  export: { right: 'read', level: 'export_access_level', given: true, barred: true },
  many: { right: 'bulk', level: 'bulk_access_level', given: true, barred: true },
};

/** Every record: what a right reaches until it is narrowed. */
export const ALL = 3;
/** The records of a person's organizations. */
export const UNIT = 2;

/** What a role with no levels of its own on a record type reaches. */
export function openLevels(): Levels {
  return {
    read_access_level: ALL, write_access_level: ALL, delete_access_level: ALL,
    create_access_level: null, assign_access_level: null, share_access_level: null, export_access_level: 0, bulk_access_level: 0,
    read_owner_visible: false, write_owner_visible: false, delete_owner_visible: false,
    read_owner_subtree: false, write_owner_subtree: false, delete_owner_subtree: false,
    read_bu_children: true, write_bu_children: true, delete_bu_children: true, assign_bu_children: true, share_bu_children: true,
  };
}

/** The person's own records as well: no, their own, or theirs and those of everybody under them. */
export type Own = 'no' | 'own' | 'under';

export function ownOf(levels: Levels, key: OwnKey): Own {
  return levels[`${key}_owner_subtree`] ? 'under' : levels[`${key}_owner_visible`] ? 'own' : 'no';
}

export function withOwn(levels: Levels, key: OwnKey, own: Own): Levels {
  return { ...levels, [`${key}_owner_visible`]: own !== 'no', [`${key}_owner_subtree`]: own === 'under' };
}

/** What a role or a permission set allows, as the rights table shows it. */
export interface Rights {
  /** What it allows, by the code of the permission; the id is what takes it away again. */
  readonly granted: ReadonlyMap<string, Granted>;
  /** The levels it sets, by record type. */
  readonly levels: ReadonlyMap<string, Levels>;
  /** Exporting reaches as far as seeing, and changing many as far as changing: roles from before both had levels. */
  readonly follows: boolean;
}

export interface Granted { readonly id: string; readonly conditions: number }

export const NO_RIGHTS: Rights = { granted: new Map(), levels: new Map(), follows: false };

/** How far one right reaches: `level` is null when it is not allowed, `some` says that conditions narrow it. */
export interface Reach { readonly level: number | null; readonly own: Own; readonly like: 'see' | 'change' | 'yes' | null; readonly some?: boolean }

const NOT: Reach = { level: null, own: 'no', like: null };

export function reachOf(rights: Rights, type: string, operation: Operation): Reach {
  const rule = RULES[operation];
  const grant = rights.granted.get(`${type}.${rule.right}`);
  if (!grant) return NOT;
  const reach = levelReach(rights.levels.get(type) ?? null, operation, rights.follows);
  return rule.own && grant.conditions && reach.level !== null ? { ...reach, some: true } : reach;
}

/** The reach of an operation that is allowed. */
export function levelReach(levels: Levels | null, operation: Operation, follows: boolean): Reach {
  const rule = RULES[operation];
  const own = rule.own && levels ? ownOf(levels, rule.own) : 'no';
  if (!rule.level) return { level: ALL, own, like: 'yes' };
  const level = levels?.[rule.level] ?? null;
  if (rule.given && follows && !level) {
    const like = operation === 'export' ? 'see' : 'change';
    return { level: levelReach(levels, like, false).level, own, like };
  }
  if (rule.follows && level === null) return { level: levels?.write_access_level ?? ALL, own, like: 'change' };
  return level === 0 && rule.barred || rule.given && !level ? NOT : { level: level ?? ALL, own, like: null };
}

/** Rights in words: "All", "Team, own", "as Change". */
@Injectable({ providedIn: 'root' })
export class RightsWords {
  private readonly lang = inject(LangService);

  say(key: string, params?: Record<string, unknown>): string { return this.lang.translate(`rights.${key}`, params); }

  of({ level, own, like }: Reach): string {
    if (level === null) return this.say('no');
    if (like) return this.say(`like.${like}`);
    if (own === 'no' || level === ALL) return this.say(`level.${level}`);
    return level ? `${this.say(`level.${level}`)}, ${this.say(`own.${own}`)}` : this.say(`onlyOwn.${own}`);
  }
}
