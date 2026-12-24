import type { EntitySchema, FieldSchema } from '@attome/xrm';
import { targetOf } from '@attome/xrm/core/entity/data';
import type { RightCondition } from '@attome/xrm/core/entity/list';

import { type FieldRight, PORTAL_PERSON, type StoredCondition, type StoredRight, type TypeRight, canBeOpened, fixedOf, toStored } from './portals.service';

export const ACTIONS = ['see', 'add', 'change', 'remove'] as const;
export type Action = typeof ACTIONS[number];
/** What the server calls each of them. */
const STORED = { see: 'can_read', add: 'can_create', change: 'can_update', remove: 'can_delete' } as const;

/** A way from a record to whoever is signed in: its contact is their contact. */
export interface Link { field: string; ref: string }
/** The person themself, for a field that holds a person of the portal. */
const THEMSELF = '@portal_user.id';

/** What a role may do with the records of one type, while it is being changed. */
export interface Draft {
  can: readonly Action[];
  /** Only records that lead to whoever is signed in, by all of `links`; otherwise the same ones for everybody. */
  theirs: boolean;
  links: readonly Link[];
  fixed: readonly RightCondition[];
  fields: readonly FieldRight[];
  find: readonly string[];
  /** The field that keeps who added a record. */
  keeper: string | null;
}

export function sameLink(one: Link, other: Link): boolean { return one.field === other.field && one.ref === other.ref; }
export function leadsToThemself(link: Link): boolean { return link.ref === THEMSELF; }
export function may(right: TypeRight): Action[] { return ACTIONS.filter(action => right[STORED[action]]); }
/** Whether a field holds a file: it is handed over whole, so nothing can be looked for in it. */
export function isFile({ field_type }: FieldSchema): boolean { return field_type === 'file' || field_type === 'image'; }
/** Whether somebody could fill a field in: not what is worked out, nor who somebody is. */
export function isWritable(field: FieldSchema): boolean { return field.field_type !== 'formula' && field.field_type !== 'rollup' && targetOf(field) !== PORTAL_PERSON; }
/** Whether a portal may show a field at all: never one that names somebody of the staff. */
export function isShowable(field: FieldSchema): boolean {
  const target = field.field_type === 'lookup' ? targetOf(field) : null;
  return !target || target === PORTAL_PERSON || canBeOpened(target);
}

/** Every way from a record of a type to the person who is signed in. */
export function linksOf(type: string, schema: EntitySchema, person: EntitySchema): Link[] {
  const held = (all: EntitySchema) => all.fields.filter(field => field.field_type === 'lookup').map(field => ({ name: field.name, target: targetOf(field) }));
  const theirs = held(person).filter(({ target }) => target === PORTAL_PERSON || (!!target && canBeOpened(target)));
  return [
    ...held(schema).filter(({ target }) => target === PORTAL_PERSON).map(({ name }) => ({ field: name, ref: THEMSELF })),
    ...theirs.filter(({ target }) => target === type).map(({ name }) => ({ field: 'id', ref: `@portal_user.${name}` })),
    ...held(schema).flatMap(({ name, target }) => theirs.filter(one => one.target === target && target !== PORTAL_PERSON).map(one => ({ field: name, ref: `@portal_user.${one.name}` }))),
  ];
}

/** What a stored right looks like to whoever changes it. */
export function draftOf(right: StoredRight, keeper: string | null): Draft {
  const links = right.conditions.flatMap(({ field, value_ref }) => (value_ref ? [{ field, ref: value_ref }] : []));
  return { can: may(right), theirs: links.length > 0, links, fixed: fixedOf(right.conditions), fields: right.fields, find: right.lookup_fields, keeper };
}

/** What is stored of it: nothing that the choice of records rules out. */
export function rightOf(draft: Draft, allowed: readonly Action[]): TypeRight {
  const can = (action: Action) => draft.can.includes(action) && allowed.includes(action);
  const writes = can('add') || can('change');
  const linked: StoredCondition[] = draft.theirs ? draft.links.map(({ field, ref }) => ({ field, operator: 'eq', value_ref: ref })) : [];
  return {
    can_read: can('see'), can_create: can('add'), can_update: can('change'), can_delete: can('remove'),
    conditions: [...linked, ...draft.fixed.map(toStored)],
    fields: draft.fields.map(one => ({ ...one, can_write: one.can_write && writes, can_filter: one.can_filter && one.can_read })),
    lookup_fields: [...draft.find],
  };
}
